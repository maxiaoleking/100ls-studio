import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { finishOnboarding, getLevels, getOnboardingStart } from "../api";
import { fetchSentenceReference } from "../api/client";
import ScoreBadge from "../components/ScoreBadge";
import { useRecorder } from "../hooks/useRecorder";
import { scoreAttempt, type ScoreResult } from "../utils/speechScore";
import type { LearningGoal, Level, OnboardingStart } from "../types";
import { useAuthStore } from "../store/auth";

const GOALS: { key: LearningGoal; icon: string; label: string; desc: string }[] = [
  { key: "daily_conversation", icon: "💬", label: "日常口语", desc: "能张口就说基础对话" },
  { key: "media_shadowing", icon: "🎬", label: "影视跟读", desc: "看懂生肉片段并跟读" },
  { key: "exam", icon: "📝", label: "考试 / 听力", desc: "听力语速与辨音先行" },
];

const STEP_LABEL = ["选目标", "跟读采样", "开始第一课"];

interface RefAudio {
  url: string;
  buf: AudioBuffer;
}

export default function Onboarding() {
  const patchUser = useAuthStore((s) => s.patchUser);
  const skipOnboarding = useAuthStore((s) => s.skipOnboarding);
  const [step, setStep] = useState(0);
  const [goal, setGoal] = useState<LearningGoal | null>(null);
  const [start, setStart] = useState<OnboardingStart | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [idx, setIdx] = useState(0);
  const [scores, setScores] = useState<number[]>([]);
  const [phase, setPhase] = useState<"idle" | "recording">("idle");
  const [status, setStatus] = useState("");
  const [result, setResult] = useState<ScoreResult | null>(null);

  const [levels, setLevels] = useState<Level[]>([]);
  const [pickedLevel, setPickedLevel] = useState<number | null>(null);
  const [finished, setFinished] = useState<{ lesson_id: number } | null>(null);

  const audioRef = useRef<HTMLAudioElement>(null);
  const refsRef = useRef<Map<number, RefAudio>>(new Map());
  const ctxRef = useRef<AudioContext | null>(null);
  const recorder = useRecorder();
  const navigate = useNavigate();

  useEffect(() => {
    getLevels()
      .then((ls) => setLevels(ls.filter((l) => l.courses.some((c) => c.sentence_count > 0))))
      .catch(() => setLevels([]));
  }, []);

  useEffect(() => () => refsRef.current.forEach((r) => URL.revokeObjectURL(r.url)), []);

  function ctx(): AudioContext {
    if (!ctxRef.current) ctxRef.current = new AudioContext();
    return ctxRef.current;
  }

  const sample: OnboardingStart["samples"][number] | undefined = start?.samples[idx];

  const loadRef = useCallback(async (sentenceId: number): Promise<RefAudio> => {
    const hit = refsRef.current.get(sentenceId);
    if (hit) return hit;
    const { url, blob } = await fetchSentenceReference(sentenceId);
    const buf = await ctx().decodeAudioData(await blob.arrayBuffer());
    const entry = { url, buf };
    refsRef.current.set(sentenceId, entry);
    return entry;
  }, []);

  async function chooseGoal(next: LearningGoal) {
    setGoal(next);
    setLoadError(null);
    setBusy(true);
    try {
      const data = await getOnboardingStart(next);
      setStart(data);
      setPickedLevel(data.level_id);
      setIdx(0);
      setScores([]);
      setResult(null);
      setStep(1);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "无法读取采样句子");
    } finally {
      setBusy(false);
    }
  }

  async function playReference() {
    if (!sample) return;
    setStatus("先听一遍原音…");
    try {
      const ref = await loadRef(sample.sentence_id);
      const el = audioRef.current;
      if (!el) return;
      el.src = ref.url;
      el.volume = 1;
      await el.play();
      setStatus("");
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "原音加载失败");
    }
  }

  async function startTry() {
    if (!sample) return;
    setResult(null);
    try {
      await loadRef(sample.sentence_id);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "原音加载失败");
      return;
    }
    const ok = await recorder.start();
    if (!ok) {
      setStatus(recorder.error ?? "无法访问麦克风");
      return;
    }
    setPhase("recording");
    setStatus("🎙 照着原文读一遍，读完点停止");
  }

  async function stopTry() {
    if (!sample) return;
    const rec = await recorder.stop();
    setPhase("idle");
    setStatus("");
    if (!rec) {
      setStatus("没有录到声音，再试一次");
      return;
    }
    const ref = refsRef.current.get(sample.sentence_id);
    if (!ref) return;
    setBusy(true);
    try {
      const userBuf = await ctx().decodeAudioData(await rec.blob.arrayBuffer());
      const scored = await scoreAttempt(ref.buf, userBuf);
      setResult(scored);
      setScores((prev) => [...prev, scored.score]);
    } catch (e) {
      setStatus(e instanceof Error ? e.message : "评分失败");
    } finally {
      setBusy(false);
    }
  }

  function nextSample() {
    setResult(null);
    setIdx((i) => i + 1);
  }

  async function finish(avgScore: number | null) {
    if (!goal) return;
    setBusy(true);
    try {
      const out = await finishOnboarding({ goal, avg_score: avgScore, level_id: pickedLevel });
      patchUser({ goal: out.goal, onboarded_at: new Date().toISOString() });
      setFinished({ lesson_id: out.lesson_id });
      setStep(2);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  function skip() {
    skipOnboarding();
    navigate("/", { replace: true });
  }

  const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
  const doneSampling = !sample;

  return (
    <div className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-5 py-10">
      <header className="mb-6 text-center">
        <p className="text-xs uppercase tracking-widest text-ink-2">100LS · 三步开始</p>
        <div className="mt-3 flex items-center justify-center gap-2 text-[11px]">
          {STEP_LABEL.map((label, i) => (
            <span
              key={label}
              className={`rounded-full px-2.5 py-1 ${
                i === step
                  ? "bg-glow/20 text-glow-soft"
                  : i < step
                    ? "bg-mint/15 text-mint"
                    : "bg-ink-1/5 text-ink-2"
              }`}
            >
              {i + 1}. {label}
            </span>
          ))}
        </div>
      </header>

      {loadError && (
        <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          {loadError}
        </div>
      )}

      {step === 0 && (
        <section className="space-y-3">
          <h1 className="text-xl font-bold text-ink-hi">你想先练成什么？</h1>
          <p className="text-sm text-ink-2">目标决定推荐的起始 Level，之后随时可改。</p>
          {GOALS.map((g) => (
            <button
              key={g.key}
              disabled={busy}
              onClick={() => chooseGoal(g.key)}
              className={`card flex w-full items-center gap-4 p-4 text-left transition hover:border-glow/40 ${
                goal === g.key ? "border-glow/50" : ""
              }`}
            >
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-ink-1/5 text-xl">
                {g.icon}
              </span>
              <span className="min-w-0">
                <span className="block font-bold text-ink-hi">{g.label}</span>
                <span className="block text-xs text-ink-2">{g.desc}</span>
              </span>
            </button>
          ))}
          {busy && <p className="text-center text-xs text-ink-2">准备采样句子…</p>}
          <button className="block w-full text-center text-xs text-ink-2 hover:text-ink-2" onClick={skip}>
            稍后再说，先自己逛逛 →
          </button>
        </section>
      )}

      {step === 1 && start && (
        <section className="space-y-4">
          <div>
            <h1 className="text-xl font-bold text-ink-hi">跟读 3 句，给你定个起点</h1>
            <p className="mt-1 text-sm text-ink-2">
              先在 {start.level_name} 的第一课「{start.lesson_title}」里挑了 {start.samples.length} 句短台词。
              评分在本机完成，不会上传音频之外的东西。
            </p>
          </div>

          <audio ref={audioRef} className="hidden" />

          {sample && (
            <div className="card space-y-4 p-5">
              <p className="text-xs text-ink-2">
                第 {idx + 1} / {start.samples.length} 句
              </p>
              <p className="text-lg leading-relaxed text-ink-hi">{sample.text_en}</p>
              <div className="flex flex-wrap gap-2">
                <button className="btn-ghost" onClick={playReference} disabled={phase === "recording"}>
                  ▶ 听原音
                </button>
                {phase === "recording" ? (
                  <button className="btn-mint" onClick={stopTry} disabled={busy}>
                    ■ 停止并评分
                  </button>
                ) : (
                  <button className="btn-primary" onClick={startTry} disabled={busy}>
                    🎙 开始跟读
                  </button>
                )}
                <button className="btn-ghost" onClick={nextSample}>
                  跳过这句
                </button>
              </div>
              {recorder.recording && (
                <div className="h-1.5 overflow-hidden rounded-full bg-ink-1/10">
                  <div className="h-full bg-mint transition-all" style={{ width: `${recorder.level * 100}%` }} />
                </div>
              )}
              {result && (
                <div className="rounded-xl bg-ink-1/5 px-4 py-3">
                  <ScoreBadge score={result.score} size="lg" />
                  <p className="mt-1 text-xs text-ink-2">
                    完整度 {Math.round(result.coverage * 100)}% · 节奏 {Math.round(result.timing * 100)}% ·
                    语速 {result.rateRatio.toFixed(2)}×
                  </p>
                  <button className="btn-primary mt-3 w-full" onClick={nextSample}>
                    下一句 →
                  </button>
                </div>
              )}
              {status && <p className="text-xs text-amber2">{status}</p>}
            </div>
          )}

          {doneSampling && (
            <div className="card space-y-3 p-5 text-center">
              <p className="text-lg font-bold text-ink-hi">
                {scores.length ? `采样完成，均分 ${Math.round(avg ?? 0)} 分` : "已跳过采样"}
              </p>
              <p className="text-sm text-ink-2">
                {scores.length
                  ? "均分 ≥85 会上调一档，<55 会下调一档，只影响推荐。"
                  : "没有分数时按目标直接推荐起始 Level。"}
              </p>
              {levels.length > 1 && (
                <label className="block text-left">
                  <span className="label">起始 Level（可手动改）</span>
                  <select
                    className="input"
                    value={pickedLevel ?? ""}
                    onChange={(e) => setPickedLevel(Number(e.target.value))}
                  >
                    {levels.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.name} · {l.description}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button className="btn-primary w-full" disabled={busy} onClick={() => finish(avg)}>
                {busy ? "保存中…" : "确定，带我去第一课 →"}
              </button>
            </div>
          )}
        </section>
      )}

      {step === 2 && finished && (
        <section className="card space-y-4 p-6 text-center">
          <div className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-mint/10 text-3xl">🎉</div>
          <h1 className="text-xl font-bold text-ink-hi">起点已就位</h1>
          <p className="text-sm text-ink-2">
            今天先把这一课的四步走完：盲听 → 精听 → 跟读 → 听写。
          </p>
          <button
            className="btn-primary w-full"
            onClick={() => navigate(`/lesson/${finished.lesson_id}`, { replace: true })}
          >
            进入第一课 →
          </button>
          <Link to="/" className="block text-xs text-ink-2 hover:text-ink-1">
            先到今日页看看
          </Link>
        </section>
      )}
    </div>
  );
}
