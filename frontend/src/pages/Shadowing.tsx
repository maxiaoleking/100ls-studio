import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Skeleton from "../components/Skeleton";
import { Link, useParams } from "react-router-dom";
import { getLesson, getRecordings, reportSentenceProgress, uploadRecording } from "../api";
import { fetchRecordingBlobUrl } from "../api/client";
import type { LessonDetail, Recording } from "../types";
import { pickAudioMedia, pickVideoMedia, playUrl, sentenceIndexAt } from "../utils/media";
import { fmtMs, timeAgo } from "../utils/format";
import { useRecorder } from "../hooks/useRecorder";
import { BOOST_DB, useMediaVolumeBoost } from "../hooks/useMediaVolumeBoost";
import Waveform from "../components/Waveform";
import LiveWaveform from "../components/LiveWaveform";
import { motionReduced } from "../utils/motion";
import PacedTrainer from "../components/PacedTrainer";
import WordCard from "../components/WordCard";
import WordText from "../components/WordText";
import { toast } from "../components/Toast";

type Mode = "video" | "audio";
type TrainerMode = "paced" | "sync";
type Phase =
  | "idle"
  | "listening" // original playing, waiting for delay to elapse
  | "shadowing" // original playing + recording
  | "buffering" // original done, finishing recording
  | "playback" // AB playback: original segment → my recording
  | "done";

const DELAYS = [0.5, 1, 1.5, 2, 3];
const END_BUFFER_MS = 400;
const BOOST_KEY = "ls100.syncBoost";

export default function Shadowing() {
  const { id } = useParams<{ id: string }>();
  const lessonId = Number(id);

  const [lesson, setLesson] = useState<LessonDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("audio");
  const [trainer, setTrainer] = useState<TrainerMode>("paced");
  const [startIdx, setStartIdx] = useState(0);
  const [endIdx, setEndIdx] = useState(0);
  const [delaySec, setDelaySec] = useState(1);
  // 点词查词（P0 悬停查词）：点一个词就弹词典卡，句上下文随卡片一起存
  const [cardWord, setCardWord] = useState<{
    word: string;
    sentence: { id: number; text_en: string; start_ms: number };
  } | null>(null);

  function openWord(raw: string, s: { id: number; text_en: string; start_ms: number }) {
    const word = raw.replace(/^[^A-Za-z']+|[^A-Za-z']+$/g, "");
    if (word) setCardWord({ word, sentence: s });
  }
  const [customDelay, setCustomDelay] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [timeMs, setTimeMs] = useState(0);
  const [status, setStatus] = useState<string>("");
  const [resultUrl, setResultUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [playbackSide, setPlaybackSide] = useState<"original" | "mine" | null>(null);
  const [waveSrc, setWaveSrc] = useState<string | null>(null);
  const [recProgress, setRecProgress] = useState(0);
  const [history, setHistory] = useState<Recording[]>([]);
  // Movies mix dialogue ~10 LU under a close-mic recording; the sync tab plays the raw
  // track, so the original is gained up in the browser (off = native output).
  const [boost, setBoost] = useState(() => localStorage.getItem(BOOST_KEY) !== "0");
  const [boostNote, setBoostNote] = useState("");

  const mediaRef = useRef<HTMLVideoElement>(null);
  const recAudioRef = useRef<HTMLAudioElement>(null);
  const wallRef = useRef<HTMLDivElement>(null);
  const recorder = useRecorder();
  const volumeBoost = useMediaVolumeBoost(mediaRef);
  const phaseRef = useRef<Phase>("idle");
  const delayTimerRef = useRef(0);
  const recordStartRef = useRef(0);
  const lastRecordingRef = useRef<{ blob: Blob; durationMs: number; url: string } | null>(null);

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    getLesson(lessonId)
      .then((data) => {
        setLesson(data);
        setEndIdx(Math.max(0, data.sentences.length - 1));
        const v = pickVideoMedia(data);
        if (!v) setMode("audio");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"));
  }, [lessonId]);

  // load recording history for the current range's start sentence
  const startSentenceId = lesson?.sentences[startIdx]?.id;
  useEffect(() => {
    if (!startSentenceId) {
      setHistory([]);
      return;
    }
    getRecordings(startSentenceId, 12).then(setHistory).catch(() => setHistory([]));
  }, [startSentenceId]);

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
    mediaRef.current?.pause();
    try {
      const url = await fetchRecordingBlobUrl(rec.id);
      setWaveSrc(url);
      setRecProgress(0);
      const recEl = recAudioRef.current;
      if (recEl) {
        recEl.src = url;
        recEl.play().catch(() => undefined);
      }
    } catch {
      setStatus("历史录音加载失败");
    }
  }

  const sentences = lesson?.sentences ?? [];
  const videoMedia = lesson ? pickVideoMedia(lesson) : undefined;
  const audioMedia = lesson ? pickAudioMedia(lesson) : undefined;
  const src =
    mode === "video"
      ? (videoMedia ? playUrl(videoMedia) : audioMedia ? playUrl(audioMedia) : "")
      : (audioMedia ? playUrl(audioMedia) : videoMedia ? playUrl(videoMedia) : "");

  const rangeStartMs = sentences[startIdx]?.start_ms ?? 0;
  const rangeEndMs = sentences[endIdx]?.end_ms ?? 0;

  const activeIdx = useMemo(() => {
    if (sentences.length === 0) return -1;
    const exact = sentenceIndexAt(sentences, timeMs);
    if (exact >= 0) return exact;
    for (let i = 0; i < sentences.length; i++) {
      if (timeMs < sentences[i].start_ms) return i;
    }
    return sentences.length - 1;
  }, [sentences, timeMs]);

  const setPhaseBoth = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  }, []);

  // 原音走到哪一句，句表就把那句带回中间（升级计划 5.2 跟读页④）
  useEffect(() => {
    if (phase !== "listening" && phase !== "shadowing" && phase !== "buffering" && phase !== "playback")
      return;
    const el = wallRef.current;
    if (!el || activeIdx < startIdx || activeIdx > endIdx) return;
    const line = el.querySelector<HTMLElement>(`[data-line="${activeIdx - startIdx}"]`);
    if (!line) return;
    const top = line.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    el.scrollTo({
      top: Math.max(0, top - (el.clientHeight - line.offsetHeight) / 2),
      behavior: motionReduced() ? "auto" : "smooth",
    });
  }, [activeIdx, startIdx, endIdx, phase]);

  const stopEverything = useCallback(() => {
    window.clearTimeout(delayTimerRef.current);
    mediaRef.current?.pause();
    if (recorder.recording) recorder.cancel();
    setPhaseBoth("idle");
    setStatus("");
  }, [recorder, setPhaseBoth]);

  // position poller for range end detection + subtitle
  useEffect(() => {
    if (phase !== "listening" && phase !== "shadowing") return;
    const timer = window.setInterval(async () => {
      const el = mediaRef.current;
      if (!el) return;
      const t = el.currentTime * 1000;
      setTimeMs(t);
      if (t >= rangeEndMs - 30) {
        // original finished → small buffer then stop recording
        el.pause();
        if (phaseRef.current === "shadowing") {
          setPhaseBoth("buffering");
          setStatus("收尾中…");
          window.setTimeout(async () => {
            const result = await recorder.stop();
            if (result) {
              lastRecordingRef.current = result;
              setResultUrl(result.url);
              setWaveSrc(result.url);
              setRecProgress(0);
              setPhaseBoth("playback");
              setStatus("");
              // upload + report
              setUploading(true);
              try {
                await uploadRecording({
                  blob: result.blob,
                  sentence_id: sentences[startIdx]?.id,
                  lesson_id: lessonId,
                  activity: "shadowing",
                  duration_ms: result.durationMs,
                });
                // report shadowing for each sentence in range
                for (let i = startIdx; i <= endIdx && i < sentences.length; i++) {
                  await reportSentenceProgress({
                    sentence_id: sentences[i].id,
                    lesson_id: lessonId,
                    activity: "shadowing",
                    duration_ms: sentences[i].end_ms - sentences[i].start_ms,
                  });
                }
                if (sentences[startIdx]) {
                  getRecordings(sentences[startIdx].id, 12).then(setHistory).catch(() => undefined);
                }
              } catch {
                setStatus("录音上传失败（本地仍可回放）");
              } finally {
                setUploading(false);
              }
            } else {
              setPhaseBoth("done");
              setStatus("没有录到声音，请检查麦克风权限后重试");
            }
          }, END_BUFFER_MS);
        } else {
          // original ended before delay elapsed → abort recording start
          window.clearTimeout(delayTimerRef.current);
          setPhaseBoth("done");
          setStatus("句段太短，未能开始录音，试试加大 delay 或选更长范围");
        }
      }
    }, 80);
    return () => window.clearInterval(timer);
  }, [phase, rangeEndMs, recorder, startIdx, endIdx, sentences, lessonId, setPhaseBoth]);

  async function startRun() {
    const el = mediaRef.current;
    if (!el || sentences.length === 0) return;
    stopEverything();
    setResultUrl(null);
    lastRecordingRef.current = null;

    const delay = customDelay.trim() ? Math.max(0, Number(customDelay)) : delaySec;
    const warning = await volumeBoost.ensure(boost);
    if (warning) {
      setBoost(false);
      setBoostNote(warning);
    }
    el.currentTime = Math.max(0, rangeStartMs / 1000 - 0.02);
    setTimeMs(rangeStartMs);
    setPhaseBoth("listening");
    setStatus(`原音播放中… ${delay}s 后开始跟读`);
    try {
      await el.play();
    } catch {
      setPhaseBoth("idle");
      setStatus("播放失败，请先点击页面任意处激活音频");
      return;
    }
    delayTimerRef.current = window.setTimeout(async () => {
      if (phaseRef.current !== "listening") return;
      const ok = await recorder.start();
      if (ok) {
        recordStartRef.current = Date.now();
        setPhaseBoth("shadowing");
        setStatus("🎙 跟读中… 落后原音半句开口");
      } else if (phaseRef.current === "listening") {
        el.pause();
        setPhaseBoth("idle");
        setStatus(recorder.error ?? "无法访问麦克风");
      }
    }, delay * 1000);
  }

  async function toggleBoost() {
    const next = !boost;
    const warning = await volumeBoost.ensure(next);
    localStorage.setItem(BOOST_KEY, warning ? "0" : next ? "1" : "0");
    setBoost(warning ? false : next);
    setBoostNote(warning ?? "");
  }

  /** Playback: original segment first, then my recording. */
  const playReview = useCallback(() => {
    const el = mediaRef.current;
    const recEl = recAudioRef.current;
    if (!el || !recEl || !resultUrl) return;
    setPlaybackSide("original");
    el.currentTime = Math.max(0, rangeStartMs / 1000 - 0.02);
    el.play().catch(() => undefined);

    const onTime = () => {
      if (el.currentTime * 1000 >= rangeEndMs - 30) {
        el.removeEventListener("timeupdate", onTime);
        el.pause();
        setPlaybackSide("mine");
        recEl.src = resultUrl;
        recEl.play()
          .then(() => undefined)
          .catch(() => setPlaybackSide(null));
      }
    };
    el.addEventListener("timeupdate", onTime);
    recEl.onended = () => {
      setPlaybackSide(null);
      setPhaseBoth("done");
    };
  }, [resultUrl, rangeStartMs, rangeEndMs, setPhaseBoth]);

  useEffect(() => {
    if (phase === "playback" && resultUrl) playReview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, resultUrl]);

  function nextRange() {
    stopEverything();
    setResultUrl(null);
    const len = endIdx - startIdx + 1;
    if (startIdx === endIdx) {
      const n = Math.min(sentences.length - 1, endIdx + 1);
      setStartIdx(n);
      setEndIdx(n);
    } else {
      const ns = Math.min(sentences.length - 1, endIdx + 1);
      const ne = Math.min(sentences.length - 1, ns + len - 1);
      setStartIdx(ns);
      setEndIdx(ne);
    }
  }

  if (error)
    return <div className="grid min-h-screen place-items-center text-sm text-rose-400">{error}</div>;
  if (!lesson)
    return <div className="grid min-h-screen place-items-center p-8"><Skeleton rows={4} className="w-full max-w-md" /></div>;

  const busy = phase === "listening" || phase === "shadowing" || phase === "buffering";

  if (trainer === "paced")
    return (
      <div className="tab-fade mx-auto flex min-h-screen max-w-4xl flex-col px-4 py-6">
        <div className="mb-4 flex items-center justify-between gap-3">
          <Link
            to={`/lesson/${lessonId}`}
            className="rounded-lg border border-ink-1/15 px-2.5 py-1 text-xs text-ink-2 transition hover:text-ink-hi"
          >
            ← 返回课程
          </Link>
          <h1 className="truncate text-sm font-bold text-ink-hi">影子跟读 · {lesson.title}</h1>
          <div className="flex overflow-hidden rounded-lg border border-ink-1/15">
            <button className="bg-primary-fill px-3 py-1 text-xs text-ink-hi">🎯 跟读训练</button>
            <button
              className="px-3 py-1 text-xs text-ink-2 transition hover:bg-ink-1/5"
              onClick={() => setTrainer("sync")}
            >
              🎧 同步跟读
            </button>
          </div>
        </div>
        <PacedTrainer lesson={lesson} />
      </div>
    );

  return (
    <div className="tab-fade mx-auto flex min-h-screen max-w-4xl flex-col px-4 py-6">
      <video
        ref={mediaRef}
        src={src}
        preload="auto"
        playsInline
        className={
          mode === "video"
            ? "w-full rounded-2xl bg-black object-contain shadow-card"
            : "hidden"
        }
      />
      <audio ref={recAudioRef} preload="auto" />

      {/* header */}
      <div className="mb-4 flex items-center justify-between gap-3">
        <Link
          to={`/lesson/${lessonId}`}
          className="rounded-lg border border-ink-1/15 px-2.5 py-1 text-xs text-ink-2 transition hover:text-ink-hi"
        >
          ← 返回课程
        </Link>
        <h1 className="truncate text-sm font-bold text-ink-hi">影子跟读 · {lesson.title}</h1>
        <div className="flex items-center gap-2">
          <button
            className={`rounded-lg border px-3 py-1 text-xs transition ${
              boost
                ? "border-mint/40 bg-mint/15 text-mint"
                : "border-ink-1/15 text-ink-2 hover:bg-ink-1/5"
            }`}
            title="增强后外放更容易串进麦克风，戴耳机跟读评分更准"
            onClick={() => void toggleBoost()}
          >
            {boost ? `🔊 原音 +${BOOST_DB}dB` : "🔉 原声"}
          </button>
          <div className="flex overflow-hidden rounded-lg border border-ink-1/15">
            {(["audio", "video"] as Mode[]).map((m) => (
              <button
                key={m}
                disabled={busy}
                className={`px-3 py-1 text-xs transition ${
                  mode === m ? "bg-primary-fill text-white" : "text-ink-2 hover:bg-ink-1/5"
                }`}
                onClick={() => setMode(m)}
              >
                {m === "audio" ? "🎧 音频" : "🎬 视频"}
              </button>
            ))}
          </div>
          <div className="flex overflow-hidden rounded-lg border border-ink-1/15">
            <button
              className="px-3 py-1 text-xs text-ink-2 transition hover:bg-ink-1/5"
              onClick={() => setTrainer("paced")}
            >
              🎯 跟读训练
            </button>
            <button className="bg-primary-fill px-3 py-1 text-xs text-ink-hi">🎧 同步跟读</button>
          </div>
        </div>
      </div>

      {/* audio-mode visual: live trace once the mic is open, decoration only before that */}
      {mode === "audio" && !recorder.recording && (
        <div className="card mb-4 p-8">
          <div className="flex h-20 items-end justify-center gap-1.5">
            {Array.from({ length: 32 }).map((_, i) => (
              <span
                key={i}
                className={`w-1.5 rounded-full ${
                  phase === "shadowing" ? "bg-mint" : "bg-glow/50"
                } ${busy ? "wave-bar" : ""}`}
                style={{
                  height: `${14 + ((i * 53) % 60)}px`,
                  animationDelay: `${(i % 10) * 0.09}s`,
                  animationDuration: `${0.7 + (i % 6) * 0.14}s`,
                }}
              />
            ))}
          </div>
        </div>
      )}

      {/* 逐句高亮 + 自动滚动，替代整段文本墙（升级计划 5.2 跟读页④） */}
      <div className="card mb-4 p-4">
        <div className="mb-2 flex items-center justify-between text-[11px] text-ink-2">
          <span>
            跟读段落 · #{startIdx + 1}–#{endIdx + 1}
          </span>
          <span className={busy ? "text-glow-soft" : ""}>
            {busy || phase === "playback" ? "当前句高亮，随原音滚动" : "选好句段后点下方开始"}
          </span>
        </div>
        <div
          ref={wallRef}
          data-active={busy || phase === "playback" ? activeIdx - startIdx : -1}
          className="max-h-44 space-y-1 overflow-y-auto pr-1"
        >
          {sentences.length === 0 && (
            <p className="py-4 text-center text-sm text-ink-2">本课没有句子，请选择其他课程</p>
          )}
          {sentences.slice(startIdx, endIdx + 1).map((s, k) => {
            const on = (busy || phase === "playback") && startIdx + k === activeIdx;
            return (
              <div
                key={s.id}
                data-line={k}
                className={`rounded-lg px-3 py-2 text-base leading-snug transition-colors md:text-lg ${
                  on ? "bg-glow/15 font-semibold text-ink-hi" : "text-ink-2"
                }`}
              >
                <WordText
                  words={s.text_en.split(/\s+/).filter(Boolean).map((t) => ({ text: t }))}
                  onWord={(_i, w) => openWord(w.text, s)}
                  className="!leading-snug"
                />
                {s.text_zh && (
                  <span className="mt-0.5 block text-xs font-normal text-ink-2">{s.text_zh}</span>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* range + delay config */}
      <div className="card mb-4 grid gap-4 p-4 md:grid-cols-2">
        <div className="flex items-center gap-3">
          <span className="label !mb-0 shrink-0">句段</span>
          <select
            className="input !py-1.5 text-xs"
            value={startIdx}
            disabled={busy}
            onChange={(e) => {
              const v = Number(e.target.value);
              setStartIdx(v);
              if (endIdx < v) setEndIdx(v);
            }}
          >
            {sentences.map((s, i) => (
              <option key={s.id} value={i}>
                #{i + 1} {s.text_en.slice(0, 24)}…
              </option>
            ))}
          </select>
          <span className="text-ink-2">→</span>
          <select
            className="input !py-1.5 text-xs"
            value={endIdx}
            disabled={busy}
            onChange={(e) => {
              const v = Number(e.target.value);
              setEndIdx(v);
              if (startIdx > v) setStartIdx(v);
            }}
          >
            {sentences.map((s, i) => (
              <option key={s.id} value={i}>
                #{i + 1} {s.text_en.slice(0, 24)}…
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-center gap-3">
          <span className="label !mb-0 shrink-0">Delay</span>
          <div className="flex overflow-hidden rounded-lg border border-ink-1/15">
            {DELAYS.map((d) => (
              <button
                key={d}
                disabled={busy}
                className={`px-2.5 py-1 text-xs transition ${
                  delaySec === d && !customDelay.trim()
                    ? "bg-primary-fill text-white"
                    : "text-ink-2 hover:bg-ink-1/5"
                }`}
                onClick={() => {
                  setDelaySec(d);
                  setCustomDelay("");
                }}
              >
                {d}s
              </button>
            ))}
          </div>
          <input
            className="input !w-20 !py-1.5 text-xs"
            placeholder="自定义"
            inputMode="decimal"
            disabled={busy}
            value={customDelay}
            onChange={(e) => setCustomDelay(e.target.value.replace(/[^\d.]/g, ""))}
          />
          <span className="text-[10px] text-ink-2">秒</span>
        </div>
      </div>

      {/* status + controls */}
      <div className="flex flex-col items-center gap-4">
        <div className="h-5 text-sm">
          {phase === "listening" && <span className="text-glow-soft">{status}</span>}
          {phase === "shadowing" && <span className="animate-pulse font-medium text-mint">{status}</span>}
          {phase === "buffering" && <span className="text-amber2">{status}</span>}
          {phase === "playback" && (
            <span className="text-glow-soft">
              回放中：{playbackSide === "original" ? "原音" : playbackSide === "mine" ? "我的录音" : "…"}
              {uploading && " · 上传中…"}
            </span>
          )}
          {phase === "done" && <span className="text-ink-2">{status || "本轮完成"}</span>}
          {phase === "idle" && <span className="text-ink-2">准备好了吗？原音先响，delay 后开口跟读</span>}
        </div>
        {boostNote && <p className="-mt-2 text-xs text-amber2">{boostNote}</p>}

        {/* 麦克风一开就给实时电平轨迹，音频/视频两种模式都能看到（升级计划 5.2 跟读页③） */}
        {recorder.recording && <LiveWaveform level={recorder.level} running className="max-w-md" />}

        <div className="flex flex-wrap justify-center gap-3">
          {!busy ? (
            <button
              className="btn-primary !px-8 !py-3 !text-base"
              onClick={startRun}
              disabled={sentences.length === 0}
            >
              {phase === "done" || phase === "playback" ? "⟳ Repeat 再来一轮" : "▶ 开始 Shadowing"}
            </button>
          ) : (
            <button className="btn-danger !px-6" onClick={stopEverything}>
              ■ 停止
            </button>
          )}
          {phase === "done" && (
            <button className="btn-mint !px-6" onClick={nextRange}>
              Next 下一段 →
            </button>
          )}
        </div>

        {recorder.error && <p className="text-xs text-rose-400">{recorder.error}</p>}
      </div>

      {/* waveform of the latest / selected recording */}
      {waveSrc && !busy && (
        <div className="card mt-6 p-4">
          <div className="mb-2 flex items-center justify-between text-[11px] text-ink-2">
            <span>我的录音波形</span>
            <span className="text-ink-2">点击波形可跳转回放</span>
          </div>
          <Waveform src={waveSrc} progress={recProgress} onSeek={seekRecording} height={64} />
        </div>
      )}

      {/* recording history for this sentence range */}
      {history.length > 0 && (
        <div className="mt-6">
          <h3 className="mb-2 text-xs font-bold uppercase tracking-widest text-ink-2">
            本句段历史录音 · {history.length}
          </h3>
          <div className="space-y-1.5">
            {history.map((rec) => (
              <div
                key={rec.id}
                className="flex items-center justify-between rounded-xl border border-ink-1/10 bg-night-850/60 px-4 py-2.5"
              >
                <div className="text-xs">
                  <span className="font-mono text-ink-1">{fmtMs(rec.duration_ms)}</span>
                  <span className="ml-3 text-ink-2">{timeAgo(rec.created_at)}</span>
                  <span className="chip ml-3 bg-ink-1/5 text-ink-2">{rec.activity}</span>
                </div>
                <button className="btn-ghost !px-3 !py-1 text-xs" onClick={() => playHistory(rec)}>
                  ▶ 回放
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex-1" />
      <p className="mt-8 text-center text-[10px] text-ink-2">
        范围 {fmtMs(rangeStartMs)} – {fmtMs(rangeEndMs)} · 句子 #{startIdx + 1}–#{endIdx + 1}
      </p>

      {cardWord && (
        <WordCard
          word={cardWord.word}
          sentence={cardWord.sentence}
          lessonId={lessonId}
          onClose={() => setCardWord(null)}
          onSaved={(msg) => toast(msg, { kind: "success" })}
        />
      )}
    </div>
  );
}
