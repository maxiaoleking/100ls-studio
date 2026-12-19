import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { getCourse, getLesson, getLevels, getReviewQueue, reportSentenceProgress } from "../api";
import { fetchReferenceBlob } from "../api/client";
import type { LessonBrief, Level } from "../types";
import {
  buildQueue,
  clearStoredQueue,
  formatMinutes,
  queueDurationMs,
  readStoredQueue,
  storeQueue,
  type QueueItem,
  type QueueLessonSource,
} from "../utils/commuteQueue";
import { formatBytes, offlineTotals, takeReferenceBlob } from "../utils/offlineLibrary";
import { usePersistentState } from "../hooks/usePersistentState";
import EmptyState from "../components/EmptyState";

const TARGETS = [15, 30, 45, 60];
const GAPS = [0.5, 1, 2];

/** 队列取句范围：没碰过的 / 学过但没过关的 / 整课重听。 */
type Scope = "unlearned" | "unpassed" | "all";
const SCOPE_LABEL: Record<Scope, string> = {
  unlearned: "没学过的",
  unpassed: "没过关的",
  all: "整课重听",
};

export default function Commute() {
  const [levels, setLevels] = useState<Level[] | null>(null);
  const [courseId, setCourseId] = usePersistentState<number | null>("ls100.commute.course", null);
  const [lessons, setLessons] = useState<LessonBrief[]>([]);
  const [picked, setPicked] = useState<number[]>([]);
  const [scope, setScope] = usePersistentState<Scope>("ls100.commute.scope", "unlearned");
  const [withReviews, setWithReviews] = usePersistentState<boolean>("ls100.commute.reviews", true);
  const [targetMin, setTargetMin] = usePersistentState<number>("ls100.commute.target", 30);
  const [gapSec, setGapSec] = usePersistentState<number>("ls100.commute.gap", 1);
  const [blind, setBlind] = usePersistentState<boolean>("ls100.commute.blind", false);

  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [from, setFrom] = useState<"offline" | "online" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const idxRef = useRef(0);
  const queueRef = useRef<QueueItem[]>([]);
  const offline = offlineTotals();

  useEffect(() => {
    idxRef.current = idx;
  }, [idx]);
  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  useEffect(() => {
    getLevels()
      .then((list) => {
        setLevels(list);
        if (courseId == null) {
          const first = list.flatMap((l) => l.courses).find((c) => c.lesson_count > 0);
          if (first) setCourseId(first.id);
        }
      })
      .catch((e) => setError(e instanceof Error ? e.message : "课程加载失败"));
    const stored = readStoredQueue();
    if (stored) {
      setQueue(stored.items);
      setIdx(Math.min(stored.index, stored.items.length - 1));
    }
    return () => {
      stopGap();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []);

  // 换课程就重拉课时列表，默认勾「在学」的课时，没有则取第一课
  useEffect(() => {
    if (courseId == null) {
      setLessons([]);
      setPicked([]);
      return;
    }
    let alive = true;
    getCourse(courseId)
      .then((detail) => {
        if (!alive) return;
        setLessons(detail.lessons);
        const learning = detail.lessons.filter((l) => l.state === "learning").map((l) => l.id);
        setPicked(learning.length ? learning.slice(0, 3) : detail.lessons.slice(0, 1).map((l) => l.id));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [courseId]);

  const courses = (levels ?? []).flatMap((l) => l.courses.map((c) => ({ ...c, level_name: l.name })));

  function stopGap() {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  async function loadInto(i: number, autoplay = true) {
    const list = queueRef.current;
    const item = list[i];
    const el = audioRef.current;
    if (!el) return;
    if (!item) {
      setPlaying(false); // 队列放完，停在最后一句
      return;
    }
    setIdx(i);
    storeQueue(list, i);
    try {
      const cached = await takeReferenceBlob(item.sentenceId);
      const blob = cached ?? (await fetchReferenceBlob(item.sentenceId));
      setFrom(cached ? "offline" : "online");
      const url = URL.createObjectURL(blob);
      el.src = url;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      if (autoplay) {
        await el.play();
        setPlaying(true);
      }
    } catch (e) {
      setPlaying(false);
      setError(
        e instanceof Error && e.message.includes("离线")
          ? "这一句还不在离线库里，先回到课时页点「离线本课」"
          : e instanceof Error
            ? e.message
            : "音频加载失败"
      );
    }
  }

  function onEnded() {
    const item = queueRef.current[idxRef.current];
    const el = audioRef.current;
    if (item) {
      const playedMs = el && Number.isFinite(el.duration) ? el.duration * 1000 : item.durationMs;
      void reportSentenceProgress({
        sentence_id: item.sentenceId,
        ...(item.lessonId ? { lesson_id: item.lessonId } : {}),
        activity: "listening",
        duration_ms: Math.round(playedMs),
      }).catch(() => undefined);
    }
    stopGap();
    timerRef.current = window.setTimeout(() => void loadInto(idxRef.current + 1), gapSec * 1000);
  }

  async function togglePlay() {
    const el = audioRef.current;
    if (!el) return;
    stopGap();
    if (playing) {
      el.pause();
      setPlaying(false);
      return;
    }
    if (el.src) {
      await el.play().catch(() => undefined);
      setPlaying(true);
      return;
    }
    await loadInto(idx);
  }

  async function rebuild() {
    if (!picked.length) {
      setError("先勾至少一个课时");
      return;
    }
    setBusy(true);
    setError(null);
    stopGap();
    audioRef.current?.pause();
    setPlaying(false);
    try {
      const sources: QueueLessonSource[] = [];
      for (const lessonId of picked) {
        const detail = await getLesson(lessonId);
        const progress = new Map(detail.sentence_progress.map((p) => [p.sentence_id, p]));
        sources.push({
          lessonId: detail.id,
          sentences: detail.sentences.filter((s) => {
            const p = progress.get(s.id);
            if (scope === "all" || !p) return true;
            return scope === "unlearned" ? p.listen_count === 0 && p.shadow_count === 0 : !p.passed;
          }),
        });
      }
      const reviews = withReviews
        ? (await getReviewQueue())
            .filter((i) => i.item_type === "sentence")
            .map((i) => ({ sentenceId: i.item_id, text: i.preview }))
        : [];
      const next = buildQueue({ reviews, lessons: sources, targetMs: targetMin * 60_000 });
      setQueue(next);
      queueRef.current = next;
      setIdx(0);
      idxRef.current = 0;
      setFrom(null);
      storeQueue(next, 0);
      if (!next.length) setError("这个范围下没有可播的句子，换个范围或改「整课重听」");
    } catch (e) {
      setError(e instanceof Error ? e.message : "队列生成失败");
    } finally {
      setBusy(false);
    }
  }

  const current = queue[idx];
  const remaining = queueDurationMs(queue.slice(idx));
  const reviewCount = queue.filter((q) => q.origin === "review").length;

  return (
    <div className="mx-auto max-w-2xl">
      <audio ref={audioRef} onEnded={onEnded} onPause={() => setPlaying(false)} onPlay={() => setPlaying(true)} />

      <header className="mb-6">
        <h1 className="text-2xl font-bold text-ink-hi">通勤连播</h1>
        <p className="mt-1 text-sm text-ink-2">
          到期复习句与没学过的句子混排连播，纯音频。提前在课时页「离线本课」，断网也能一路听完。
        </p>
      </header>

      {error && (
        <div className="card mb-4 border-rose-500/30 bg-rose-500/5 p-4 text-sm text-rose-200">{error}</div>
      )}

      <section className="card mb-4 p-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className="label">课程</span>
            <select
              className="input"
              value={courseId ?? ""}
              onChange={(e) => setCourseId(e.target.value ? Number(e.target.value) : null)}
            >
              <option value="">选择课程…</option>
              {courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.level_name} · {c.title}（{c.lesson_count} 课）
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="label">取句范围</span>
            <select className="input" value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
              {(Object.keys(SCOPE_LABEL) as Scope[]).map((s) => (
                <option key={s} value={s}>
                  {SCOPE_LABEL[s]}
                </option>
              ))}
            </select>
          </label>
        </div>

        {lessons.length > 0 && (
          <div className="mt-4">
            <span className="label">课时（可多选）</span>
            <div className="flex flex-wrap gap-2">
              {lessons.map((l) => {
                const on = picked.includes(l.id);
                return (
                  <button
                    key={l.id}
                    onClick={() => setPicked((prev) => (on ? prev.filter((x) => x !== l.id) : [...prev, l.id]))}
                    className={`chip border ${
                      on ? "border-glow/60 bg-glow/15 text-glow-soft" : "border-ink-1/15 bg-ink-1/5 text-ink-2"
                    }`}
                  >
                    {l.title} · {l.sentence_count} 句
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <div>
            <span className="label">目标时长</span>
            <div className="flex gap-1">
              {TARGETS.map((m) => (
                <button
                  key={m}
                  onClick={() => setTargetMin(m)}
                  className={`chip ${m === targetMin ? "bg-mint text-white" : "bg-ink-1/5 text-ink-2"}`}
                >
                  {m}分
                </button>
              ))}
            </div>
          </div>
          <button
            onClick={() => setWithReviews(!withReviews)}
            className={`chip mt-5 border ${
              withReviews ? "border-amber2/60 text-amber2" : "border-ink-1/15 text-ink-2"
            }`}
          >
            {withReviews ? "含复习句 ON" : "含复习句 OFF"}
          </button>
          <button className="btn-primary mt-5 ml-auto" onClick={() => void rebuild()} disabled={busy}>
            {busy ? "生成中…" : "重排队列"}
          </button>
        </div>
      </section>

      {queue.length === 0 ? (
        <EmptyState
          icon="🚈"
          title="队列还是空的"
          hint={
            <>
              选好课程与课时，点「重排队列」。想断网听，先去
              <Link to="/path" className="mx-1 text-glow-soft underline">
                学习路径
              </Link>
              的课时页点「离线本课」（当前离线库：{offline.lessons} 课 · {offline.sentences} 句 ·{" "}
              {formatBytes(offline.bytes)}）。
            </>
          }
        />
      ) : (
        <section className="card p-5">
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
            <span className="chip bg-ink-1/5 text-ink-2">
              {idx + 1} / {queue.length} 句
            </span>
            <span className="chip bg-ink-1/5 text-ink-2">剩余 {formatMinutes(remaining)}</span>
            {reviewCount > 0 && <span className="chip bg-ink-1/5 text-ink-2">复习 {reviewCount} 句</span>}
            {from && (
              <span className={`chip ${from === "offline" ? "bg-mint/15 text-mint" : "bg-glow/15 text-glow-soft"}`}>
                {from === "offline" ? "离线音频" : "在线取音"}
              </span>
            )}
            <button
              onClick={() => setBlind(!blind)}
              className={`chip ml-auto border ${blind ? "border-amber2/60 text-amber2" : "border-ink-1/15 text-ink-2"}`}
            >
              {blind ? "盲听 ON" : "盲听 OFF"}
            </button>
          </div>

          <p className="min-h-[3.5rem] text-lg font-semibold leading-relaxed text-ink-hi">
            {blind ? "••••••••••••••••••••••••" : current?.textEn}
          </p>
          {!blind && current?.textZh && <p className="mt-1 text-sm text-ink-2">{current.textZh}</p>}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button className="btn-ghost" onClick={() => void loadInto(Math.max(0, idx - 1))}>
              ⏮ 上一句
            </button>
            <button className="btn-primary" onClick={() => void togglePlay()}>
              {playing ? "⏸ 暂停" : "▶ 连播"}
            </button>
            <button className="btn-ghost" onClick={() => void loadInto(idx + 1)}>
              跳过 ⏭
            </button>
            <div className="ml-auto flex items-center gap-1">
              <span className="text-xs text-ink-2">停</span>
              {GAPS.map((g) => (
                <button
                  key={g}
                  onClick={() => setGapSec(g)}
                  className={`chip ${g === gapSec ? "bg-mint text-white" : "bg-ink-1/5 text-ink-2"}`}
                >
                  {g}s
                </button>
              ))}
            </div>
          </div>

          <div className="mt-4 max-h-56 overflow-y-auto text-sm">
            {queue.slice(idx, idx + 30).map((item, offset) => (
              <button
                key={`${item.sentenceId}-${offset}`}
                onClick={() => void loadInto(idx + offset)}
                className="flex w-full items-start gap-2 border-b border-ink-1/10 py-2 text-left last:border-0 hover:bg-ink-1/5"
              >
                <span className="w-8 shrink-0 text-xs text-ink-2">{idx + offset + 1}</span>
                <span className={`shrink-0 chip ${item.origin === "review" ? "bg-amber2/15 text-amber2" : "bg-ink-1/5 text-ink-2"}`}>
                  {item.origin === "review" ? "复习" : "新课"}
                </span>
                <span className={`truncate ${offset === 0 ? "text-ink-hi" : "text-ink-2"}`}>
                  {blind ? "••••••••••••••••" : item.textEn}
                </span>
              </button>
            ))}
          </div>

          <button
            className="btn-ghost mt-4 text-xs"
            onClick={() => {
              stopGap();
              audioRef.current?.pause();
              setQueue([]);
              setIdx(0);
              queueRef.current = [];
              setFrom(null);
              clearStoredQueue();
            }}
          >
            清空队列
          </button>
        </section>
      )}
    </div>
  );
}
