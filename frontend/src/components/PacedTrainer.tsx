import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { fetchSentenceReference } from "../api/client";
import { getBadges, getSummary, getToday, skipSentence, submitShadowingScore, uploadRecording } from "../api";
import type { LessonDetail, Summary } from "../types";
import { useRecorder } from "../hooks/useRecorder";
import ShareCard from "./ShareCard";
import StatusDot, { type SentenceState } from "./StatusDot";
import Waveform from "./Waveform";
import LiveWaveform from "./LiveWaveform";
import WordCard from "./WordCard";
import ScoreBadge from "./ScoreBadge";
import WordText from "./WordText";
import ShortcutHelp, { ShortcutHint, type Shortcut } from "./ShortcutHelp";
import { useHotkeys } from "../hooks/useHotkeys";
import { toast } from "./Toast";
import { shadowCard, type CardSpec } from "../utils/shareCard";
import { scoreAttempt, wordSpans, type ScoreIssue, type ScoreResult } from "../utils/speechScore";

type Phase = "idle" | "ref" | "pause" | "record" | "scoring" | "result";

const SPEEDS = [0.6, 0.8, 1.0];
const PAUSES = [1, 2, 3];
const GROUP_SIZE = 10; // every N passed sentences settles a star round

const TRAINER_SHORTCUTS: Shortcut[] = [
  { keys: ["空格"], what: "听原音；录音中则结束录音" },
  { keys: ["Enter"], what: "开始跟读（原音播完自动开口）" },
  { keys: ["R"], what: "重听并重录这一句" },
  { keys: ["←", "→"], what: "上一句 / 下一句" },
  { keys: ["?"], what: "打开/关闭这张表" },
];

const ISSUE_STYLE: Record<ScoreIssue["kind"], { chip: string; word: string; label: string }> = {
  rush: { chip: "bg-amber-500/15 text-amber-300", word: "text-amber-300 underline decoration-amber-400/60", label: "偏快" },
  lag: { chip: "bg-sky-500/15 text-sky-300", word: "text-sky-300 underline decoration-sky-400/60", label: "偏慢" },
  pause: { chip: "bg-violet-500/15 text-violet-300", word: "text-violet-300 underline decoration-violet-400/60", label: "停顿" },
  missing: { chip: "bg-rose-500/15 text-rose-300", word: "text-rose-300 underline decoration-rose-400/60", label: "漏读" },
  pron: { chip: "bg-orange-500/15 text-orange-300", word: "text-orange-300 underline decoration-orange-400/60", label: "发音" },
};

interface RefCache {
  url: string;
  blob: Blob;
  buf: AudioBuffer;
}

function starsFor(avg: number): number {
  return avg >= 90 ? 3 : avg >= 70 ? 2 : 1;
}

export default function PacedTrainer({ lesson }: { lesson: LessonDetail }) {
  const sentences = lesson.sentences;
  const [idx, setIdx] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  const [speed, setSpeed] = useState(0.8);
  const [pauseSec, setPauseSec] = useState(2);
  const [phase, setPhase] = useState<Phase>("idle");
  const [countdown, setCountdown] = useState(0);
  const [status, setStatus] = useState("");
  const [result, setResult] = useState<ScoreResult | null>(null);
  const [userUrl, setUserUrl] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [threshold, setThreshold] = useState(70);
  const [xpGain, setXpGain] = useState<number | null>(null);
  const [passedNow, setPassedNow] = useState<Set<number>>(() => new Set());
  const [skipped, setSkipped] = useState<Set<number>>(() => new Set());
  const [celebrate, setCelebrate] = useState<{ group: number; stars: number; avg: number } | null>(null);
  const [cardWord, setCardWord] = useState<string | null>(null);
  const [card, setCard] = useState<CardSpec | null>(null);

  const audioRef = useRef<HTMLAudioElement>(null);
  const recAudioRef = useRef<HTMLAudioElement>(null);
  const recorder = useRecorder();
  const cacheRef = useRef<Map<number, RefCache>>(new Map());
  const ctxRef = useRef<AudioContext | null>(null);
  const phaseRef = useRef<Phase>("idle");
  const timersRef = useRef<number[]>([]);
  const speedRef = useRef(0.8);
  const xpTotalRef = useRef<number | null>(null);
  const passLogRef = useRef<number[]>([]);
  const summaryRef = useRef<Summary | null | undefined>(undefined);

  const sentence = sentences[idx] ?? sentences[0];
  const refDurationMs = sentence ? sentence.end_ms - sentence.start_ms : 0;

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    setIdx((i) => Math.min(i, Math.max(0, sentences.length - 1)));
  }, [sentences.length]);

  useEffect(() => {
    getToday()
      .then((t) => {
        setThreshold(t.pass_threshold);
        xpTotalRef.current = t.xp_total;
      })
      .catch(() => undefined);
  }, []);

  const bestScores = useMemo(() => {
    const m = new Map<number, number>();
    lesson.sentence_progress.forEach((p) => {
      if (p.shadow_score != null) m.set(p.sentence_id, p.shadow_score);
    });
    return m;
  }, [lesson]);

  const practicedIds = useMemo(
    () => new Set(lesson.sentence_progress.map((p) => p.sentence_id)),
    [lesson]
  );

  const passedIds = useMemo(() => {
    const s = new Set(passedNow);
    lesson.sentence_progress.forEach((p) => {
      if (p.passed) s.add(p.sentence_id);
    });
    return s;
  }, [lesson, passedNow]);

  const statusOf = (id: number): SentenceState => {
    if (passedIds.has(id)) return "passed";
    if (skipped.has(id) || practicedIds.has(id)) return "touched";
    return "new";
  };

  function later(fn: () => void, ms: number) {
    timersRef.current.push(window.setTimeout(fn, ms));
  }
  function clearTimers() {
    timersRef.current.forEach((t) => window.clearTimeout(t));
    timersRef.current = [];
  }
  useEffect(() => clearTimers, []);

  function audioCtx(): AudioContext {
    if (!ctxRef.current) ctxRef.current = new AudioContext();
    return ctxRef.current;
  }

  function chooseSpeed(s: number) {
    speedRef.current = s;
    setSpeed(s);
  }

  const loadRef = useCallback(async (id: number): Promise<RefCache> => {
    const hit = cacheRef.current.get(id);
    if (hit) return hit;
    const { url, blob } = await fetchSentenceReference(id);
    const buf = await audioCtx().decodeAudioData(await blob.arrayBuffer());
    const entry = { url, blob, buf };
    cacheRef.current.set(id, entry);
    return entry;
  }, []);

  function stopAll() {
    clearTimers();
    audioRef.current?.pause();
    if (recorder.recording) recorder.cancel();
    setPhase("idle");
    setStatus("");
  }

  async function beginRecord(ref: RefCache) {
    const ok = await recorder.start();
    if (!ok) {
      setPhase("idle");
      setStatus(recorder.error ?? "无法访问麦克风");
      return;
    }
    setPhase("record");
    setStatus("🎙 轮到你：照着原文读一遍");
    // hard cap so a forgotten mic never records forever
    const cap = (refDurationMs / 1000 / speedRef.current) * 1000 + refDurationMs + 2500;
    later(() => {
      if (phaseRef.current === "record") finishRecord(ref);
    }, cap);
  }

  function notePass(total: number) {
    passLogRef.current.push(total);
    const n = passLogRef.current.length;
    if (n % GROUP_SIZE !== 0) return;
    const group = passLogRef.current.slice(-GROUP_SIZE);
    const avg = group.reduce((a, b) => a + b, 0) / group.length;
    setCelebrate({ group: Math.floor(n / GROUP_SIZE), stars: starsFor(avg), avg: Math.round(avg) });
  }

  async function finishRecord(ref: RefCache) {
    if (phaseRef.current !== "record") return;
    const sid = sentence.id;
    setPhase("scoring");
    setStatus("评分中…");
    const rec = await recorder.stop();
    if (!rec) {
      setPhase("idle");
      setStatus("没有录到声音，请检查麦克风权限后重试");
      return;
    }
    setUserUrl(rec.url);
    setXpGain(null);
    try {
      const userBuf = await audioCtx().decodeAudioData(await rec.blob.arrayBuffer());
      const res = await scoreAttempt(ref.buf, userBuf);
      setResult(res);
      setPhase("result");
      setStatus("");
      setUploading(true);
      try {
        const uploaded = await uploadRecording({
          blob: rec.blob,
          sentence_id: sid,
          lesson_id: lesson.id,
          activity: "shadowing",
          duration_ms: rec.durationMs,
        });
        const stored = await submitShadowingScore({
          sentence_id: sid,
          lesson_id: lesson.id,
          recording_id: uploaded?.id,
          total: Math.round(res.score),
          coverage: res.coverage,
          timing: res.timing,
          pause: res.pause,
          pron: res.pron,
          rate_ratio: res.rateRatio,
          ref_duration_ms: Math.round(res.refDurationMs),
          user_duration_ms: Math.round(res.userDurationMs),
          issues: res.issues,
        });
        if (stored.passed) {
          const fresh = !passedIds.has(sid);
          setPassedNow((prev) => new Set(prev).add(sid));
          if (fresh) {
            notePass(stored.total);
            const t = await getToday();
            if (xpTotalRef.current != null) setXpGain(t.xp_total - xpTotalRef.current);
            xpTotalRef.current = t.xp_total;
            // GET 本身就是服务端同步：这次过关点亮的徽章当场弹出来
            getBadges()
              .then((b) => {
                if (b.newly_unlocked.length === 0) return;
                toast(`🏅 点亮徽章 · ${b.newly_unlocked.map((x) => `${x.icon} ${x.label}`).join("、")}`, {
                  kind: "success",
                });
              })
              .catch(() => undefined);
          }
        }
      } catch {
        setStatus("分数上传失败（本地评分仍可用）");
      } finally {
        setUploading(false);
      }
    } catch {
      setPhase("idle");
      setStatus("评分失败，请重试");
    }
  }

  async function playRef() {
    if (!sentence) return;
    clearTimers();
    setResult(null);
    setUserUrl(null);
    setXpGain(null);
    setStatus("加载原音…");
    try {
      const ref = await loadRef(sentence.id);
      const el = audioRef.current;
      if (!el) return;
      el.src = ref.url;
      el.playbackRate = speedRef.current;
      setPhase("ref");
      setStatus(`听原音（${speedRef.current}x）…`);
      await el.play();
    } catch {
      setPhase("idle");
      setStatus("原音加载失败");
    }
  }

  function onRefEnded() {
    if (phaseRef.current !== "ref") return;
    setPhase("pause");
    setCountdown(pauseSec);
    setStatus("停顿：准备开口");
    const started = Date.now();
    const tick = window.setInterval(() => {
      const left = pauseSec - (Date.now() - started) / 1000;
      if (left <= 0) {
        window.clearInterval(tick);
        setCountdown(0);
        loadRef(sentence.id).then(beginRecord).catch(() => {
          setPhase("idle");
          setStatus("原音加载失败");
        });
      } else {
        setCountdown(Math.ceil(left));
      }
    }, 120);
    timersRef.current.push(tick);
  }

  function goto(i: number) {
    stopAll();
    setResult(null);
    setUserUrl(null);
    setXpGain(null);
    setIdx(Math.max(0, Math.min(sentences.length - 1, i)));
  }

  function nextSentence() {
    goto(idx + 1);
  }

  async function skipCurrent() {
    if (!sentence) return;
    const sid = sentence.id;
    setSkipped((prev) => new Set(prev).add(sid));
    try {
      await skipSentence(sid, lesson.id);
    } catch {
      setStatus("跳过记录失败，稍后可重试");
    }
    nextSentence();
  }

  /** 空格/Enter/R 都落到「播原音」这条主流程上；录音中空格等于收工（升级计划 5.6）。 */
  function primaryAction() {
    if (!sentence) return;
    if (phase === "record") {
      const ref = cacheRef.current.get(sentence.id);
      if (ref) void finishRecord(ref);
      return;
    }
    if (busy) {
      stopAll();
      return;
    }
    void playRef();
  }

  useHotkeys(
    {
      " ": primaryAction,
      Enter: primaryAction,
      r: primaryAction,
      R: primaryAction,
      ArrowLeft: () => goto(idx - 1),
      ArrowRight: () => goto(idx + 1),
      "?": () => setHelpOpen(true),
    },
    sentences.length > 0
  );

  // 成绩卡需要「天数」这类全局指标，点分享时才拉一次 summary 并缓存（升级计划 4.3）
  async function openCard(make: (summary: Summary | null) => CardSpec) {
    if (summaryRef.current === undefined) {
      summaryRef.current = await getSummary().catch(() => null);
    }
    setCard(make(summaryRef.current));
  }

  function shareCurrentSentence() {
    if (!result) return;
    openCard((summary) =>
      shadowCard({
        score,
        threshold,
        lessonTitle: lesson.title,
        sentenceText: sentence.text_en,
        // 历史最佳只报服务端已有的数，别把本次失败分当最佳
        bestScore: bestScores.get(sentence.id) ?? null,
        dims: { coverage: result.coverage, timing: result.timing, pause: result.pause, pron: result.pron },
        rateRatio: result.rateRatio,
        passedCount: sentences.filter((s) => passedIds.has(s.id)).length,
        sentenceCount: sentences.length,
        summary,
      })
    );
  }

  function shareGroup(c: { group: number; stars: number; avg: number }) {
    openCard((summary) =>
      shadowCard({
        score: c.avg,
        threshold,
        lessonTitle: lesson.title,
        group: { index: c.group, size: GROUP_SIZE },
        summary,
      })
    );
  }

  if (sentences.length === 0)
    return <div className="card p-6 text-sm text-ink-2">本课没有句子</div>;

  const words = wordSpans(sentence.text_en, refDurationMs);
  const wordIssue = (start: number, end: number): ScoreIssue | null => {
    if (!result) return null;
    let worst: ScoreIssue | null = null;
    for (const it of result.issues) {
      if (it.endMs > start && it.startMs < end) {
        if (!worst || it.kind === "missing" || (worst.kind !== "missing" && it.kind === "pron")) worst = it;
      }
    }
    return worst;
  };

  const busy = phase === "ref" || phase === "pause" || phase === "record" || phase === "scoring";
  const cleared = passedIds.has(sentence.id) || skipped.has(sentence.id);
  const score = result ? Math.round(result.score) : 0;
  const passedThis = result != null && score >= threshold;
  const passedCount = sentences.filter((s) => passedIds.has(s.id)).length;

  return (
    <div className="space-y-4">
      <audio ref={audioRef} onEnded={onRefEnded} preload="auto" />
      <audio ref={recAudioRef} preload="auto" />

      {/* lesson pass progress */}
      <div className="card p-4">
        <div className="flex items-center justify-between text-xs">
          <span className="label !mb-0 flex items-center gap-2">
            本课过关
            <ShortcutHint onClick={() => setHelpOpen(true)} />
          </span>
          <span className="font-mono text-ink-2">
            {passedCount}/{sentences.length} 句 · ≥{threshold} 分过关
          </span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink-1/5">
          <div
            className="h-full rounded-full bg-mint transition-all"
            style={{ width: `${(passedCount / sentences.length) * 100}%` }}
          />
        </div>
        {/* sentence map: jump anywhere, colour shows state */}
        <div className="mt-3 flex flex-wrap gap-1.5">
          {sentences.map((s, i) => (
            <button
              key={s.id}
              disabled={busy}
              onClick={() => goto(i)}
              title={`#${i + 1} ${s.text_en}`}
              className={`flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] transition ${
                i === idx ? "bg-glow/25 text-ink-hi" : "text-ink-2 hover:bg-ink-1/5"
              }`}
            >
              <StatusDot state={statusOf(s.id)} />
              {i + 1}
            </button>
          ))}
        </div>
      </div>

      {/* pacing config */}
      <div className="card grid gap-4 p-4 md:grid-cols-2">
        <div className="flex items-center gap-2">
          <span className="label !mb-0 shrink-0">原音速度</span>
          <div className="flex overflow-hidden rounded-lg border border-ink-1/15">
            {SPEEDS.map((s) => (
              <button
                key={s}
                disabled={busy}
                className={`px-2.5 py-1 text-xs transition ${
                  speed === s ? "bg-primary-fill text-white" : "text-ink-2 hover:bg-ink-1/5"
                }`}
                onClick={() => chooseSpeed(s)}
              >
                {s}x
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="label !mb-0 shrink-0">停顿</span>
          <div className="flex overflow-hidden rounded-lg border border-ink-1/15">
            {PAUSES.map((p) => (
              <button
                key={p}
                disabled={busy}
                className={`px-2.5 py-1 text-xs transition ${
                  pauseSec === p ? "bg-primary-fill text-white" : "text-ink-2 hover:bg-ink-1/5"
                }`}
                onClick={() => setPauseSec(p)}
              >
                {p}s
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* the sentence, word-highlighted after scoring */}
      <div className="card min-h-28 p-6 text-center">
        <p className="text-xs text-ink-2">
          第 {idx + 1} / {sentences.length} 句
          {bestScores.get(sentence.id) != null && (
            <span className="ml-2 text-ink-2">历史最佳 {Math.round(bestScores.get(sentence.id)!)} 分</span>
          )}
        </p>
        <WordText
          className="mt-2 text-xl font-semibold md:text-2xl [&>button]:mx-0.5"
          words={words.map((w) => {
            const it = wordIssue(w.start, w.end);
            return {
              text: w.word,
              className: it ? ISSUE_STYLE[it.kind].word : "text-ink-hi",
              label: it ? `${ISSUE_STYLE[it.kind].label}：${it.text}` : "点击查看生词卡",
            };
          })}
          onWord={(_, w) => setCardWord(w.text.replace(/^[^A-Za-z]+|[^A-Za-z']+$/g, ""))}
        />
        {sentence.text_zh && <p className="mt-2 text-xs text-ink-2">{sentence.text_zh}</p>}
      </div>

      {/* phase banner + controls */}
      <div className="flex flex-col items-center gap-4">
        <div className="flex h-10 items-center justify-center text-sm">
          {phase === "ref" && <span className="text-glow-soft">{status}</span>}
          {phase === "pause" && (
            <span className="text-2xl font-black text-amber2">{countdown || "go"}</span>
          )}
          {phase === "record" && <span className="animate-pulse font-medium text-mint">{status}</span>}
          {phase === "scoring" && <span className="text-glow-soft">{status}</span>}
          {phase === "idle" && <span className="text-ink-2">{status || "听 → 停 → 读 → 评分"}</span>}
          {phase === "result" && <span className="text-ink-2">{status || "评分完成"}</span>}
        </div>

        {/* 录音时给一条真实电平轨迹，代替「不知道麦克风有没有在工作」的猜测（升级计划 5.2 跟读页③） */}
        {phase === "record" && <LiveWaveform level={recorder.level} running className="mx-auto max-w-md" />}

        <div className="flex flex-wrap justify-center gap-3">
          {!busy && phase !== "result" && (
            <button className="btn-primary !px-8 !py-3 !text-base" onClick={playRef}>
              ▶ 开始（听原音）
            </button>
          )}
          {phase === "record" && (
            <button className="btn-danger !px-6" onClick={() => finishRecord(cacheRef.current.get(sentence.id)!)}>
              ■ 读完了
            </button>
          )}
          {busy && phase !== "record" && (
            <button className="btn-danger !px-6" onClick={stopAll}>
              ■ 停止
            </button>
          )}
          {phase === "result" && cleared && (
            <>
              <button className="btn-ghost !px-5" onClick={playRef}>
                ⟳ 再练一遍
              </button>
              <button className="btn-mint !px-6" onClick={nextSentence}>
                下一句 →
              </button>
            </>
          )}
          {phase === "result" && !cleared && (
            <>
              <button className="btn-primary !px-5" onClick={playRef}>
                ⟳ 再听原音
              </button>
              <button
                className="btn-ghost !px-5"
                onClick={() => {
                  chooseSpeed(0.6);
                  playRef();
                }}
              >
                🐢 0.6x 慢速练
              </button>
              <button className="btn-ghost !px-5" onClick={skipCurrent}>
                ⏭ 跳过此句
              </button>
            </>
          )}
        </div>
        {phase === "result" && !cleared && (
          <p className="text-[11px] text-ink-2">过关（≥{threshold} 分）才能进入下一句，或选择跳过</p>
        )}
        {recorder.error && <p className="text-xs text-rose-400">{recorder.error}</p>}
      </div>

      {/* score panel */}
      {phase === "result" && result && (
        <div className="card space-y-4 p-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-baseline gap-3">
              <ScoreBadge score={score} size="lg" />
              <span
                className={`chip ${
                  passedThis ? "pass-nudge bg-mint/15 text-mint" : "bg-amber2/15 text-amber2"
                }`}
              >
                {passedThis ? (
                  <>
                    <svg
                      className="check-draw h-3.5 w-3.5 shrink-0"
                      viewBox="0 0 24 24"
                      fill="none"
                      aria-hidden="true"
                    >
                      <path
                        d="M4 13l5 5L20 6"
                        stroke="currentColor"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    过关
                  </>
                ) : (
                  `还差 ${threshold - score} 分`
                )}
              </span>
              {xpGain != null && xpGain > 0 && (
                <span className="chip bg-glow/20 text-glow-soft">+{xpGain} XP</span>
              )}
            </div>
            <div className="text-right text-[11px] text-ink-2">
              原文 {Math.round(result.refDurationMs / 100) / 10}s · 你 {Math.round(result.userDurationMs / 100) / 10}s ·
              语速比 {result.rateRatio.toFixed(2)}
              {uploading && " · 保存中…"}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {(
              [
                ["完整度", result.coverage],
                ["节奏", result.timing],
                ["连贯", result.pause],
                ["发音", result.pron],
              ] as [string, number][]
            ).map(([label, v]) => (
              <div key={label} className="rounded-xl bg-night-850/60 p-2.5">
                <div className="mb-1 flex justify-between text-[10px] text-ink-2">
                  <span>{label}</span>
                  <span>{Math.round(v * 100)}</span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-ink-1/5">
                  <div
                    className={`h-full rounded-full ${v > 0.75 ? "bg-mint" : v > 0.5 ? "bg-amber2" : "bg-rose-400"}`}
                    style={{ width: `${Math.round(v * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          {result.issues.length > 0 ? (
            <div className="space-y-1.5">
              <h4 className="text-[11px] font-bold uppercase tracking-widest text-ink-2">问题定位</h4>
              {result.issues.map((it, i) => (
                <div key={i} className="flex items-center gap-2 text-xs">
                  <span className={`chip ${ISSUE_STYLE[it.kind].chip}`}>{ISSUE_STYLE[it.kind].label}</span>
                  <span className="font-mono text-ink-2">
                    {(it.startMs / 1000).toFixed(1)}–{(it.endMs / 1000).toFixed(1)}s
                  </span>
                  <span className="text-ink-1">{it.text}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-mint">没发现明显问题，保持这个节奏。</p>
          )}

          {userUrl && (
            <div>
              <div className="mb-1 text-[11px] text-ink-2">我的录音</div>
              <Waveform src={userUrl} height={56} />
              <button
                className="btn-ghost mt-2 !px-3 !py-1 text-xs"
                onClick={() => {
                  const el = recAudioRef.current;
                  if (el) {
                    el.src = userUrl;
                    el.play().catch(() => undefined);
                  }
                }}
              >
                ▶ 回放我的录音
              </button>
            </div>
          )}

          <div className="flex items-center justify-between gap-3 border-t border-ink-1/10 pt-3">
            <p className="text-[11px] text-ink-2">分数来自本机离线比对</p>
            <button className="btn-ghost !px-3 !py-1 text-xs" onClick={shareCurrentSentence}>
              ⤴ 分享这一句
            </button>
          </div>
        </div>
      )}

      {/* every GROUP_SIZE passes settles a star round */}
      {celebrate && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/75 p-6"
          onClick={() => setCelebrate(null)}
        >
          <div className="card pop-in w-full max-w-sm space-y-3 p-6 text-center shadow-glow">
            <p className="text-xs uppercase tracking-widest text-ink-2">
              第 {celebrate.group} 组 · {GROUP_SIZE} 句过关
            </p>
            <div className="text-4xl tracking-widest">
              {[1, 2, 3].map((i) => (
                <span
                  key={i}
                  className={`star-pop ${i <= celebrate.stars ? "text-amber2" : "text-ink-hi/10"}`}
                  style={{ "--i": i - 1 } as CSSProperties}
                >
                  ★
                </span>
              ))}
            </div>
            <p className="text-sm text-ink-1">
              本组平均 <span className="font-bold text-ink-hi">{celebrate.avg}</span> 分
            </p>
            <div className="flex gap-2">
              <button
                className="btn-ghost flex-1 !py-2 text-sm"
                onClick={(e) => {
                  e.stopPropagation();
                  shareGroup(celebrate);
                }}
              >
                ⤴ 分享本组
              </button>
              <button className="btn-primary flex-1 !py-2 text-sm" onClick={() => setCelebrate(null)}>
                继续 →
              </button>
            </div>
          </div>
        </div>
      )}

      <ShortcutHelp
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        title="跟读快捷键"
        shortcuts={TRAINER_SHORTCUTS}
      />

      {card && <ShareCard spec={card} onClose={() => setCard(null)} />}

      {cardWord && sentence && (
        <WordCard
          word={cardWord}
          sentence={sentence}
          lessonId={lesson.id}
          onClose={() => setCardWord(null)}
          onSaved={(msg) => toast(msg, { kind: "success" })}
        />
      )}

    </div>
  );
}
