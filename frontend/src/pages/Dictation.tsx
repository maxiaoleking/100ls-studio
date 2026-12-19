import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Skeleton from "../components/Skeleton";
import { Link, useParams } from "react-router-dom";
import {
  addReviewItem,
  createVocabulary,
  getLesson,
  lookupDictionary,
  reportSentenceProgress,
} from "../api";
import { ApiError } from "../api/client";
import type { LessonDetail, Sentence } from "../types";
import { pickAnyMediaUrl } from "../utils/media";
import { mistakeWords, scoreDictation } from "../utils/dictationScore";
import type { DictationResult } from "../utils/dictationScore";
import { fmtMs } from "../utils/format";
import WordCard from "../components/WordCard";
import EarthwormTrainer from "../components/EarthwormTrainer";
import WordText, { type MarkedWord } from "../components/WordText";
import ScoreBadge from "../components/ScoreBadge";
import { TONE, type Tone } from "../utils/tone";
import { toast } from "../components/Toast";

type Phase = "listen" | "write" | "result";
type Mode = "earthworm" | "classic";

const RATES = [1, 0.75, 0.5];
// 升级计划 2.4：绿=写对，黄=只差一个字母，红=错词，灰虚线下划线=漏词
/** 图例顺序固定，配色与文字都从 utils/tone 出（5.3：页面不再各自写一套 class）。 */
const TONE_ORDER: Tone[] = ["ok", "near", "wrong", "missing"];
const COLLECT_LIMIT = 15;
// 升级计划 5.2 听写页②：听一遍亮一颗，重听几次一眼可见
const LISTEN_DOTS = 5;

export default function Dictation() {
  const { id, sentenceId } = useParams<{ id: string; sentenceId?: string }>();
  const lessonId = Number(id);

  const [lesson, setLesson] = useState<LessonDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<number | null>(sentenceId ? Number(sentenceId) : null);
  const [phase, setPhase] = useState<Phase>("listen");
  const [mode, setMode] = useState<Mode>("earthworm");
  const [answer, setAnswer] = useState("");
  const [rate, setRate] = useState(1);
  const [replays, setReplays] = useState(0);
  const [showZh, setShowZh] = useState(true);
  const [startedAt, setStartedAt] = useState(0);
  const [cardWord, setCardWord] = useState<string | null>(null);
  const [collecting, setCollecting] = useState(false);

  const audioRef = useRef<HTMLAudioElement>(null);
  const stopAtRef = useRef<number | null>(null);

  useEffect(() => {
    getLesson(lessonId)
      .then((data) => {
        setLesson(data);
        setCursor((prev) => {
          if (prev != null && data.sentences.some((s) => s.id === prev)) return prev;
          return data.sentences[0]?.id ?? null;
        });
      })
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"));
  }, [lessonId]);

  const sentences = lesson?.sentences ?? [];
  const idx = cursor != null ? sentences.findIndex((s) => s.id === cursor) : -1;
  const sentence: Sentence | undefined = idx >= 0 ? sentences[idx] : undefined;
  const mediaUrl = lesson ? pickAnyMediaUrl(lesson) : null;

  // stop the segment player at the sentence end. The <audio> element only mounts
  // once the lesson has loaded, so this effect has to re-run when its src appears.
  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    const onTime = () => {
      if (stopAtRef.current != null && el.currentTime * 1000 >= stopAtRef.current - 30) {
        el.pause();
        stopAtRef.current = null;
      }
    };
    el.addEventListener("timeupdate", onTime);
    return () => el.removeEventListener("timeupdate", onTime);
  }, [mediaUrl]);

  const play = useCallback(
    (nextRate?: number) => {
      const el = audioRef.current;
      if (!el || !sentence) return;
      const r = nextRate ?? rate;
      el.playbackRate = r;
      stopAtRef.current = sentence.end_ms;
      el.currentTime = Math.max(0, sentence.start_ms / 1000 - 0.02);
      el.play().catch(() => {
        stopAtRef.current = null;
      });
      setReplays((n) => n + 1);
    },
    [sentence, rate]
  );

  function goto(next: Sentence | null | undefined) {
    if (!next) return;
    setCursor(next.id);
    setPhase("listen");
    setAnswer("");
    setReplays(0);
  }

  function startWriting() {
    setStartedAt(Date.now());
    setPhase("write");
  }

  async function submit() {
    if (!sentence) return;
    if (!answer.trim()) {
      toast("先把听到的内容写下来再对照", { kind: "warn" });
      return;
    }
    const graded = scoreDictation(answer, sentence.text_en);
    setPhase("result");
    const spentMs = Date.now() - startedAt;
    reportSentenceProgress({
      sentence_id: sentence.id,
      lesson_id: lessonId,
      activity: "dictation",
      duration_ms: spentMs,
      score: graded.score / 100,
    }).catch(() => undefined);
    // 后端会把有错的句子塞进复习队列，并按分数从严评级（升级计划 2.4）
    if (graded.total > graded.matched) toast("这句已排进复习队列", { kind: "info" });
  }

  /** 一键把错词收进生词本：查离线词典补释义，再逐词入册并排队复习。 */
  async function collectMistakes() {
    if (!sentence || mistakes.length === 0) return;
    setCollecting(true);
    const picked = mistakes.slice(0, COLLECT_LIMIT);
    let added = 0;
    let skipped = 0;
    for (const word of picked) {
      try {
        const hit = await lookupDictionary(word).catch(() => null);
        const v = await createVocabulary({
          word,
          phonetic: hit?.phonetic ?? "",
          meaning_zh: hit?.meaning_zh ?? "",
          example: sentence.text_en,
          lesson_id: lessonId,
          sentence_id: sentence.id,
          timestamp_sec: Math.round(sentence.start_ms / 1000),
        });
        await addReviewItem("vocabulary", v.id).catch(() => undefined);
        added += 1;
      } catch (e) {
        if (!(e instanceof ApiError) || e.status !== 409) skipped += 1;
      }
    }
    setCollecting(false);
    const already = picked.length - added - skipped;
    toast(
      added
        ? `已收 ${added} 个错词进生词本${already > 0 ? ` · ${already} 个已在册` : ""} ✓`
        : "这些词都已经在生词本里了"
    );
  }

  async function addToReview() {
    if (!sentence) return;
    try {
      await addReviewItem("sentence", sentence.id);
      toast("已加入复习队列 ✓", { kind: "success" });
    } catch (e) {
      toast(e instanceof Error ? e.message : "加入复习失败", { kind: "error" });
    }
  }

  const result: DictationResult | null = useMemo(() => {
    if (!sentence || phase !== "result") return null;
    return scoreDictation(answer, sentence.text_en);
  }, [sentence, phase, answer]);

  const mistakes = useMemo(() => (result ? mistakeWords(result) : []), [result]);

  if (error) return <div className="grid min-h-screen place-items-center text-sm text-rose-400">{error}</div>;
  if (!lesson) return <div className="grid min-h-screen place-items-center p-8"><Skeleton rows={4} className="w-full max-w-md" /></div>;

  if (!sentence)
    return (
      <div className="grid min-h-screen place-items-center gap-3 text-center">
        <p className="text-sm text-ink-2">这节课还没有可听写的句子</p>
        <Link to={`/lesson/${lessonId}`} className="btn-ghost">返回课程</Link>
      </div>
    );

  const prev = idx > 0 ? sentences[idx - 1] : null;
  const next = idx < sentences.length - 1 ? sentences[idx + 1] : null;
  const scorePct = result ? Math.round(result.score) : 0;

  return (
    <div className="mx-auto flex min-h-screen max-w-3xl flex-col px-4 py-6">
      <audio ref={audioRef} src={mediaUrl ?? undefined} preload="auto" />

      <div className="flex items-center justify-between gap-3">
        <Link
          to={`/lesson/${lessonId}`}
          className="rounded-lg border border-ink-1/15 px-2.5 py-1 text-xs text-ink-2 transition hover:text-ink-hi"
        >
          ← 返回课程
        </Link>
        <div className="flex gap-2">
          {prev && (
            <button className="btn-ghost !px-2.5 !py-1 text-xs" onClick={() => goto(prev)}>
              上一句
            </button>
          )}
          {next && (
            <button className="btn-ghost !px-2.5 !py-1 text-xs" onClick={() => goto(next)}>
              下一句
            </button>
          )}
        </div>
      </div>

      <div aria-hidden="true" className="flex-1" />

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[11px] uppercase tracking-widest text-ink-2">
          静音练习 · 第 {idx + 1} / {sentences.length} 句 · {fmtMs(sentence.start_ms)} – {fmtMs(sentence.end_ms)}
        </p>
        <div className="flex overflow-hidden rounded-lg border border-ink-1/15">
          <button
            type="button"
            className={`px-3 py-1 text-xs font-medium transition ${
              mode === "earthworm" ? "bg-primary-fill text-white" : "text-ink-2 hover:bg-ink-1/5"
            }`}
            onClick={() => setMode("earthworm")}
          >
            逐词拼打
          </button>
          <button
            type="button"
            className={`px-3 py-1 text-xs font-medium transition ${
              mode === "classic" ? "bg-primary-fill text-white" : "text-ink-2 hover:bg-ink-1/5"
            }`}
            onClick={() => setMode("classic")}
          >
            整句听写
          </button>
        </div>
      </div>

      <div className="card mt-3 p-6">
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button className="btn-primary" onClick={() => play()}>
            ▶ 听原音
          </button>
          {RATES.map((r) => (
            <button
              key={r}
              className={`btn-ghost !px-3 !py-1.5 text-xs ${rate === r ? "!border-mint/50 !text-mint" : ""}`}
              onClick={() => {
                setRate(r);
                play(r);
              }}
            >
              {r}x
            </button>
          ))}
          {/* 已听遍数点阵（听 3 遍亮 3 颗），超过 5 遍只亮满格并标出次数 */}
          <span
            className="flex items-center gap-2 text-[11px] text-ink-2"
            role="img"
            aria-label={`已听 ${replays} 遍`}
            title={`已听 ${replays} 遍`}
          >
            <span className="flex items-center gap-1" aria-hidden="true">
              {Array.from({ length: LISTEN_DOTS }).map((_, i) => (
                <span
                  key={i}
                  className={`h-2 w-2 rounded-full transition-colors ${
                    i < Math.min(replays, LISTEN_DOTS) ? "bg-mint" : "bg-ink-1/10"
                  }`}
                />
              ))}
            </span>
            <span className="font-mono">已听 {replays} 遍</span>
          </span>
        </div>

        {sentence.text_zh && showZh && phase !== "result" && (
          <p className="mt-4 text-center text-sm text-ink-2">提示：{sentence.text_zh}</p>
        )}

        {phase !== "result" && (
          <div className="mt-2 flex justify-center">
            <label className="flex cursor-pointer items-center gap-2 text-[11px] text-ink-2">
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-mint"
                checked={showZh}
                onChange={(e) => setShowZh(e.target.checked)}
              />
              显示中文提示
            </label>
          </div>
        )}
      </div>

      {mode === "earthworm" && (
        <EarthwormTrainer
          sentenceText={sentence.text_en}
          onPlay={() => play()}
          onComplete={(scorePct) => {
            reportSentenceProgress({
              sentence_id: sentence.id,
              lesson_id: lessonId,
              activity: "dictation",
              duration_ms: Math.max(1000, Date.now() - (startedAt || Date.now())),
              score: scorePct / 100,
            }).catch(() => undefined);
            toast(`已记录得分 ${scorePct} 并同步到进度 ✓`, { kind: "success" });
          }}
          onNext={next ? () => goto(next) : undefined}
        />
      )}

      {mode === "classic" && phase === "listen" && (
        <div className="mt-5 flex justify-center">
          <button className="btn-mint !px-8 !py-3 !text-base" onClick={startWriting}>
            ✎ 开始默写
          </button>
        </div>
      )}

      {mode === "classic" && phase !== "listen" && (
        <div className="card mt-5 p-5">
          <label className="label" htmlFor="dictation-input">
            把你听到的写下来
          </label>
          <textarea
            id="dictation-input"
            className="input min-h-[92px] resize-y font-serif text-lg leading-relaxed"
            value={answer}
            autoFocus={phase === "write"}
            readOnly={phase === "result"}
            placeholder="Type what you hear…"
            onChange={(e) => setAnswer(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && phase === "write") submit();
            }}
          />

          {phase === "write" && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <button className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => play()}>
                ↺ 再听一遍
              </button>
              <div className="flex gap-2">
                <button
                  className="btn-ghost"
                  onClick={() => {
                    setAnswer("");
                    startWriting();
                  }}
                >
                  重写
                </button>
                <button className="btn-primary" onClick={submit}>
                  对照答案
                </button>
              </div>
            </div>
          )}

          {result && (
            <div className="mt-4 border-t border-ink-1/10 pt-4">
              <div className="flex items-center justify-between">
                <ScoreBadge score={scorePct} size="lg" />
                <div className="text-right text-[11px] text-ink-2">
                  <div>
                    正确率 <span className="font-semibold text-ink-1">{result.accuracy}%</span> · 共{" "}
                    {result.total} 词 · 写对 {result.matched} · 小错 {result.near} · 错词{" "}
                    {result.wrong} · 漏写 {result.missing} · 多写 {result.extra}
                  </div>
                  <div>
                    {result.firstErrorIndex < result.total
                      ? `第一个问题在第 ${result.firstErrorIndex + 1} 词`
                      : "全部写对"}
                  </div>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-ink-2">
                {TONE_ORDER.map((t) => (
                  <span key={t} className="flex items-center gap-1">
                    <span className={`rounded px-1 ${TONE[t].word}`}>Aa</span>
                    {TONE[t].label}
                  </span>
                ))}
              </div>

              <p className="mt-3 text-xs uppercase tracking-widest text-ink-2">正确答案</p>
              <WordText
                className="mt-1 text-lg font-semibold text-ink-hi [&_button]:mx-0.5 [&_button]:px-1"
                words={result.words.map((w): MarkedWord => ({
                  text: w.raw,
                  tone: w.status,
                  label:
                    w.status === "ok"
                      ? "写对 · 点击查看生词卡"
                      : `${TONE[w.status].label}${w.typed ? ` · 你写了「${w.typed}」` : ""} · 点击加入生词本`,
                }))}
                onWord={(_, w) => setCardWord(w.text)}
              />

              <p className="mt-4 text-xs uppercase tracking-widest text-ink-2">你的答案</p>
              <div>
                {result.attempt.length === 0 ? (
                  <span className="italic text-ink-2">（空）</span>
                ) : (
                  <WordText
                    className="mt-1 text-base text-ink-1 [&>span]:mx-0.5 [&>span]:px-1"
                    words={result.attempt.map((t) => ({
                      text: t.raw,
                      className: t.extra ? "bg-danger/20 text-rose-300 line-through" : "",
                      label: t.extra ? "多写" : undefined,
                    }))}
                  />
                )}
              </div>

              {result.hints.length > 0 && (
                <div className="mt-4 rounded-xl border border-ink-1/10 bg-night-900/50 px-3 py-2">
                  <p className="text-[10px] uppercase tracking-widest text-ink-2">
                    不扣分，但下次注意
                  </p>
                  <ul className="mt-1 space-y-0.5 text-xs text-ink-2">
                    {result.hints.map((h) => (
                      <li key={h}>· {h}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="mt-4 flex flex-wrap gap-2">
                <button className="btn-ghost !px-3 !py-1.5 text-xs" onClick={() => play()}>
                  ↺ 再听一遍
                </button>
                <button
                  className="btn-ghost !px-3 !py-1.5 text-xs"
                  onClick={() => {
                    setStartedAt(Date.now());
                    setPhase("write");
                  }}
                >
                  ✎ 照着订正一遍
                </button>
                {mistakes.length > 0 && (
                  <button
                    className="btn-ghost !px-3 !py-1.5 text-xs !border-mint/40 !text-mint"
                    disabled={collecting}
                    onClick={collectMistakes}
                  >
                    {collecting
                      ? "收集中…"
                      : `⌗ 收 ${Math.min(mistakes.length, COLLECT_LIMIT)} 个错词进生词本`}
                  </button>
                )}
                <button className="btn-ghost !px-3 !py-1.5 text-xs" onClick={addToReview}>
                  + 加入复习
                </button>
                {next && (
                  <button className="btn-primary !px-3 !py-1.5 text-xs" onClick={() => goto(next)}>
                    下一句 →
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="flex-1" />
      <p className="mt-6 text-center text-[10px] text-ink-2">
        100LS · 听写是把「听懂」变成「写对」的那一步
      </p>

      {cardWord && (
        <WordCard
          word={cardWord}
          sentence={sentence ?? null}
          lessonId={lessonId}
          onClose={() => setCardWord(null)}
          onSaved={(msg) => toast(msg, { kind: "success" })}
        />
      )}
    </div>
  );
}
