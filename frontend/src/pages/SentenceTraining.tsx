import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "../components/Toast";
import ShortcutHelp, { ShortcutHint, type Shortcut } from "../components/ShortcutHelp";
import { useHotkeys } from "../hooks/useHotkeys";
import Skeleton from "../components/Skeleton";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  addReviewItem,
  getLesson,
  getRecordings,
  reportSentenceProgress,
  uploadRecording,
} from "../api";
import { fetchRecordingBlobUrl } from "../api/client";
import type { LessonDetail, Recording, Sentence } from "../types";
import { pickAnyMediaUrl } from "../utils/media";
import { fmtMs, timeAgo } from "../utils/format";
import { useRecorder } from "../hooks/useRecorder";
import Waveform from "../components/Waveform";
import WordCard from "../components/WordCard";

type ABState = "idle" | "original" | "mine";

const TRAIN_SHORTCUTS: Shortcut[] = [
  { keys: ["空格"], what: "再听一遍原音" },
  { keys: ["Enter"], what: "开始跟读；录音中则停止并保存" },
  { keys: ["R"], what: "重录这一句" },
  { keys: ["←", "→"], what: "上一句 / 下一句" },
  { keys: ["?"], what: "打开/关闭这张表" },
];

export default function SentenceTraining() {
  const { id, sentenceId } = useParams<{ id: string; sentenceId: string }>();
  const navigate = useNavigate();
  const lessonId = Number(id);
  const targetId = Number(sentenceId);

  const [lesson, setLesson] = useState<LessonDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loop, setLoop] = useState(false);
  const [playState, setPlayState] = useState<"idle" | "playing" | "slow">("idle");
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [lastRecordingUrl, setLastRecordingUrl] = useState<string | null>(null);
  const [lastRecordingDur, setLastRecordingDur] = useState(0);
  const [waveSrc, setWaveSrc] = useState<string | null>(null);
  const [waveLabel, setWaveLabel] = useState<string>("最近一次录音");
  const [recProgress, setRecProgress] = useState(0);
  const [abState, setAbState] = useState<ABState>("idle");
  const [addedToReview, setAddedToReview] = useState(false);
  const [uploading, setUploading] = useState(false);

  // quick-add to vocabulary (word selection)
  const [selWord, setSelWord] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [cardWord, setCardWord] = useState<string | null>(null);

  const mediaRef = useRef<HTMLAudioElement>(null);
  const recAudioRef = useRef<HTMLAudioElement>(null);
  const repeatLeftRef = useRef(0);
  const abRef = useRef<ABState>("idle");
  const recorder = useRecorder();

  useEffect(() => {
    Promise.all([getLesson(lessonId), getRecordings(targetId, 20)])
      .then(([l, recs]) => {
        setLesson(l);
        setRecordings(recs);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"));
  }, [lessonId, targetId]);

  const sentence: Sentence | undefined = useMemo(
    () => lesson?.sentences.find((s) => s.id === targetId),
    [lesson, targetId]
  );
  const sentences = lesson?.sentences ?? [];
  const idx = sentence ? sentences.findIndex((s) => s.id === sentence.id) : -1;
  const mediaUrl = lesson ? pickAnyMediaUrl(lesson) : null;

  const stopAll = useCallback(() => {
    mediaRef.current?.pause();
    recAudioRef.current?.pause();
  }, []);

  /** Play the sentence window once (or `times` times back-to-back). */
  const playSegment = useCallback(
    (opts: { rate?: number; times?: number; tag?: "playing" | "slow" } = {}) => {
      const el = mediaRef.current;
      if (!el || !sentence) return;
      stopAll();
      abRef.current = "idle";
      setAbState("idle");
      repeatLeftRef.current = (opts.times ?? 1) - 1;
      el.playbackRate = opts.rate ?? 1;
      setPlayState(opts.tag ?? "playing");
      el.currentTime = Math.max(0, sentence.start_ms / 1000 - 0.02);
      el.play().catch(() => setPlayState("idle"));
    },
    [sentence, stopAll]
  );

  // watch playback: stop at sentence end, handle repeat & loop
  useEffect(() => {
    const el = mediaRef.current;
    if (!el || !sentence || playState === "idle") return;
    const timer = window.setInterval(() => {
      const t = el.currentTime * 1000;
      if (t >= sentence.end_ms - 30) {
        if (loop) {
          el.currentTime = sentence.start_ms / 1000 - 0.02;
          el.play().catch(() => undefined);
        } else if (repeatLeftRef.current > 0) {
          repeatLeftRef.current -= 1;
          el.currentTime = sentence.start_ms / 1000 - 0.02;
          el.play().catch(() => undefined);
        } else {
          el.pause();
          el.playbackRate = 1;
          setPlayState("idle");
        }
      }
    }, 60);
    return () => window.clearInterval(timer);
  }, [sentence, loop, playState]);

  const report = useCallback(
    (activity: "repeat" | "shadowing" | "listening") => {
      if (!sentence) return;
      reportSentenceProgress({
        sentence_id: sentence.id,
        lesson_id: lessonId,
        activity,
        duration_ms: sentence.end_ms - sentence.start_ms,
      }).catch(() => undefined);
    },
    [sentence, lessonId]
  );

  async function onStopRecording() {
    const result = await recorder.stop();
    if (!result || !sentence) return;
    setLastRecordingUrl(result.url);
    setLastRecordingDur(result.durationMs);
    setWaveSrc(result.url);
    setWaveLabel("最近一次录音");
    setRecProgress(0);
    setUploading(true);
    try {
      const rec = await uploadRecording({
        blob: result.blob,
        sentence_id: sentence.id,
        lesson_id: lessonId,
        activity: "repeat",
        duration_ms: result.durationMs,
      });
      setRecordings((prev) => [rec, ...prev].slice(0, 20));
      report("repeat");
      toast("录音已保存 ✓", { kind: "success" });
    } catch (e) {
      toast(e instanceof Error ? e.message : "上传失败", { kind: "error" });
    } finally {
      setUploading(false);
    }
  }

  /** AB compare: original segment → my recording, optionally looped. */
  function playAB() {
    const el = mediaRef.current;
    const recEl = recAudioRef.current;
    if (!el || !recEl || !sentence || !lastRecordingUrl) return;
    stopAll();
    abRef.current = "original";
    setAbState("original");
    recEl.src = lastRecordingUrl;
    setWaveSrc(lastRecordingUrl);
    setWaveLabel("最近一次录音");
    el.playbackRate = 1;
    el.currentTime = Math.max(0, sentence.start_ms / 1000 - 0.02);
    el.play().catch(() => setAbState("idle"));
  }

  // AB sequencer
  useEffect(() => {
    const el = mediaRef.current;
    const recEl = recAudioRef.current;
    if (!el || !recEl || !sentence) return;

    const onTime = () => {
      if (abRef.current !== "original") return;
      if (el.currentTime * 1000 >= sentence.end_ms - 30) {
        el.pause();
        abRef.current = "mine";
        setAbState("mine");
        recEl.currentTime = 0;
        recEl.play().catch(() => {
          abRef.current = "idle";
          setAbState("idle");
        });
      }
    };
    const onRecEnd = () => {
      if (abRef.current !== "mine") return;
      if (loop) {
        playAB();
      } else {
        abRef.current = "idle";
        setAbState("idle");
      }
    };
    el.addEventListener("timeupdate", onTime);
    recEl.addEventListener("ended", onRecEnd);
    return () => {
      el.removeEventListener("timeupdate", onTime);
      recEl.removeEventListener("ended", onRecEnd);
    };
  }, [sentence, loop, playAB]);

  // drive waveform playhead from the recording audio element
  useEffect(() => {
    const recEl = recAudioRef.current;
    if (!recEl) return;
    const onProg = () => {
      const dur = recEl.duration;
      setRecProgress(dur && isFinite(dur) ? recEl.currentTime / dur : 0);
    };
    const onPlay = () => setRecProgress(0);
    recEl.addEventListener("timeupdate", onProg);
    recEl.addEventListener("play", onPlay);
    return () => {
      recEl.removeEventListener("timeupdate", onProg);
      recEl.removeEventListener("play", onPlay);
    };
  }, []);

  function seekRecording(fraction: number) {
    const recEl = recAudioRef.current;
    if (!recEl || !recEl.duration || !isFinite(recEl.duration)) return;
    recEl.currentTime = fraction * recEl.duration;
    recEl.play().catch(() => undefined);
  }

  async function playHistory(rec: Recording) {
    stopAll();
    abRef.current = "idle";
    setAbState("idle");
    try {
      const url = await fetchRecordingBlobUrl(rec.id);
      setWaveSrc(url);
      setWaveLabel(`历史录音 · ${timeAgo(rec.created_at)}`);
      setRecProgress(0);
      const recEl = recAudioRef.current;
      if (recEl) {
        recEl.src = url;
        recEl.play().catch(() => undefined);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : "录音加载失败", { kind: "error" });
    }
  }

  async function onAddReview() {
    if (!sentence) return;
    try {
      await addReviewItem("sentence", sentence.id);
      setAddedToReview(true);
      toast("已加入复习队列 ✓", { kind: "success" });
    } catch (e) {
      toast(e instanceof Error ? e.message : "加入复习失败", { kind: "error" });
    }
  }

  /** Capture a word/phrase selection inside the big subtitle. */
  function onSelectSentence() {
    const sel = window.getSelection()?.toString().trim() ?? "";
    // keep selections that look like a word or short phrase, and stay within one sentence
    if (sel && sel.length <= 60 && !sel.includes("\n")) {
      setSelWord(sel);
    } else {
      setSelWord(null);
    }
  }

  /** Enter/R 都指向「开口录一句」，录音中再按就是停止并保存（升级计划 5.6）。 */
  async function toggleRecord() {
    if (recorder.recording) {
      await onStopRecording();
      return;
    }
    stopAll();
    await recorder.start();
    report("shadowing");
  }

  function gotoSentence(delta: number) {
    const target = sentences[idx + delta];
    if (target) navigate(`/lesson/${lessonId}/train/${target.id}`);
  }

  useHotkeys(
    {
      " ": () => {
        playSegment();
        report("listening");
      },
      Enter: () => void toggleRecord(),
      r: () => void toggleRecord(),
      R: () => void toggleRecord(),
      ArrowLeft: () => gotoSentence(-1),
      ArrowRight: () => gotoSentence(1),
      "?": () => setHelpOpen(true),
    },
    !error && !!lesson && !!sentence
  );

  if (error)
    return (
      <div className="grid min-h-screen place-items-center text-sm text-rose-400">{error}</div>
    );
  if (!lesson || !sentence)
    return (
      <div className="grid min-h-screen place-items-center p-8"><Skeleton rows={4} className="w-full max-w-md" /></div>
    );

  const neighbors = {
    prev: idx > 0 ? sentences[idx - 1] : null,
    next: idx >= 0 && idx < sentences.length - 1 ? sentences[idx + 1] : null,
  };

  return (
    <div className="mx-auto flex min-h-screen max-w-3xl flex-col px-4 py-6">
      <audio ref={mediaRef} src={mediaUrl ?? undefined} preload="auto" />
      <audio ref={recAudioRef} preload="auto" />

      {/* header */}
      <div className="flex items-center justify-between gap-3">
        <Link
          to={`/lesson/${lessonId}`}
          className="rounded-lg border border-ink-1/15 px-2.5 py-1 text-xs text-ink-2 transition hover:text-ink-hi"
        >
          ← 返回课程
        </Link>
        <div className="flex gap-2">
          <ShortcutHint onClick={() => setHelpOpen(true)} />
          {neighbors.prev && (
            <Link
              to={`/lesson/${lessonId}/train/${neighbors.prev.id}`}
              className="btn-ghost !px-2.5 !py-1 text-xs"
            >
              上一句
            </Link>
          )}
          {neighbors.next && (
            <Link
              to={`/lesson/${lessonId}/train/${neighbors.next.id}`}
              className="btn-ghost !px-2.5 !py-1 text-xs"
            >
              下一句
            </Link>
          )}
        </div>
      </div>

      <p className="mt-6 text-center text-[11px] uppercase tracking-widest text-ink-2">
        第 {idx + 1} / {sentences.length} 句 · {fmtMs(sentence.start_ms)} – {fmtMs(sentence.end_ms)}
      </p>

      {/* big subtitle */}
      <div className="card mt-3 p-8 text-center">
        <p
          className="cursor-text select-text text-2xl font-bold leading-relaxed text-ink-hi md:text-3xl"
          onMouseUp={onSelectSentence}
          title={navigator.userAgent.includes("Mobile") ? undefined : "选中任意单词可加入生词本"}
        >
          {sentence.text_en}
        </p>
        {sentence.text_zh && (
          <p className="mt-3 text-base text-ink-2">{sentence.text_zh}</p>
        )}
        {selWord && !cardWord && (
          <div className="mt-4 flex items-center justify-center gap-2">
            <button className="btn-mint !px-3 !py-1.5 text-xs" onClick={() => setCardWord(selWord)}>
              + 把「{selWord}」加入生词本
            </button>
            <button
              className="text-xs text-ink-2 hover:text-ink-1"
              onClick={() => {
                setSelWord(null);
                window.getSelection()?.removeAllRanges();
              }}
            >
              取消
            </button>
          </div>
        )}
      </div>

      {/* playback controls */}
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <button
          className="btn-primary"
          onClick={() => {
            playSegment();
            report("listening");
          }}
          disabled={playState !== "idle" && playState !== "slow"}
        >
          ▶ Play
        </button>
        <button
          className="btn-ghost"
          onClick={() => {
            playSegment({ times: 3 });
            report("repeat");
          }}
        >
          ⟳ Repeat ×3
        </button>
        <button className="btn-ghost" onClick={() => playSegment({ rate: 0.5, tag: "slow" })}>
          🐢 Slow 0.5x
        </button>
        <button
          className={`btn-ghost ${loop ? "!border-mint/50 !text-mint" : ""}`}
          onClick={() => setLoop((v) => !v)}
        >
          循环 {loop ? "ON" : "OFF"}
        </button>
        <button
          className={`btn-ghost ${lastRecordingUrl ? "" : "opacity-40"}`}
          disabled={!lastRecordingUrl}
          onClick={playAB}
        >
          AB 对比 {abState === "original" ? "· 原音" : abState === "mine" ? "· 我的" : ""}
        </button>
      </div>

      {/* recorder */}
      <div className="card mt-6 p-6">
        <div className="flex flex-col items-center gap-4">
          <p className="text-xs uppercase tracking-widest text-ink-2">跟读录音</p>

          {/* live level meter */}
          <div className="flex h-10 w-full max-w-xs items-center justify-center gap-1">
            {Array.from({ length: 20 }).map((_, i) => {
              const threshold = (i + 1) / 20;
              const on = recorder.recording && recorder.level > threshold * 0.8;
              return (
                <span
                  key={i}
                  className={`w-2 rounded-full transition-all duration-75 ${
                    on ? "bg-mint" : "bg-ink-1/10"
                  }`}
                  style={{ height: `${8 + i * 1.4}px` }}
                />
              );
            })}
          </div>

          {recorder.recording ? (
            <div className="flex gap-3">
              <button className="btn-danger" onClick={onStopRecording}>
                ■ 停止并保存
              </button>
              <button
                className="btn-ghost"
                onClick={() => {
                  recorder.cancel();
                }}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              className="btn-mint !px-8 !py-3 !text-base"
              disabled={uploading}
              onClick={async () => {
                stopAll();
                await recorder.start();
                report("shadowing");
              }}
            >
              {uploading ? "上传中…" : "🎙 开始录音"}
            </button>
          )}
          {recorder.error && <p className="text-xs text-rose-400">{recorder.error}</p>}

          {lastRecordingUrl && !recorder.recording && (
            <button className="btn-ghost !px-3 !py-1 text-xs" onClick={() => {
              stopAll();
              const el = recAudioRef.current;
              if (el) {
                el.src = lastRecordingUrl;
                el.play().catch(() => undefined);
              }
            }}>
              回放最近一次录音（{fmtMs(lastRecordingDur)}）
            </button>
          )}

          {waveSrc && !recorder.recording && (
            <div className="w-full">
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-ink-2">
                <span>{waveLabel}</span>
                <span className="text-ink-2">点击波形可跳转回放</span>
              </div>
              <Waveform src={waveSrc} progress={recProgress} onSeek={seekRecording} height={56} />
            </div>
          )}
        </div>
      </div>

      {/* review button */}
      <div className="mt-4 flex justify-center gap-2">
        <Link to={`/lesson/${lessonId}/dictation/${sentence.id}`} className="btn-ghost">
          🔤 听写这句
        </Link>
        <button
          className={addedToReview ? "btn-ghost !border-mint/40 !text-mint" : "btn-ghost"}
          onClick={onAddReview}
          disabled={addedToReview}
        >
          {addedToReview ? "✓ 已在复习队列" : "+ Add to Review"}
        </button>
      </div>

      {/* history */}
      <div className="mt-8">
        <h3 className="mb-2 text-xs font-bold uppercase tracking-widest text-ink-2">
          历史录音 · {recordings.length}
        </h3>
        {recordings.length === 0 ? (
          <p className="text-xs text-ink-2">还没有录音，点击上方按钮开始第一次跟读</p>
        ) : (
          <div className="space-y-1.5">
            {recordings.map((rec) => (
              <div
                key={rec.id}
                className="flex items-center justify-between rounded-xl border border-ink-1/10 bg-night-850/60 px-4 py-2.5"
              >
                <div className="text-xs">
                  <span className="font-mono text-ink-1">{fmtMs(rec.duration_ms)}</span>
                  <span className="ml-3 text-ink-2">{timeAgo(rec.created_at)}</span>
                  <span className="chip ml-3 bg-ink-1/5 text-ink-2">{rec.activity}</span>
                </div>
                <button
                  className="btn-ghost !px-3 !py-1 text-xs"
                  onClick={() => playHistory(rec)}
                >
                  ▶ 回放
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex-1" />
      <p className="mt-10 text-center text-[10px] text-ink-2">
        100LS · Listen 100 times, Speak 100 times
      </p>

      {/* selection-driven vocabulary card */}
      <ShortcutHelp
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        title="跟读快捷键"
        shortcuts={TRAIN_SHORTCUTS}
      />

      {cardWord && (
        <WordCard
          word={cardWord}
          sentence={sentence}
          lessonId={lessonId}
          onClose={() => {
            setCardWord(null);
            setSelWord(null);
            window.getSelection()?.removeAllRanges();
          }}
          onSaved={(msg) => toast(msg, { kind: "success" })}
        />
      )}
    </div>
  );
}
