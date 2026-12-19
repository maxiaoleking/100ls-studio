import { useCallback, useEffect, useState } from "react";
import Skeleton from "../components/Skeleton";
import { useNavigate } from "react-router-dom";
import { doneReviewItem, getReviewForecast, getReviewQueue, getReviewUpcoming } from "../api";
import type { ReviewForecast, ReviewItem, ReviewQuality } from "../types";
import EmptyState from "../components/EmptyState";
import { timeAgo } from "../utils/format";

const TYPE_LABEL: Record<string, string> = {
  sentence: "句子",
  vocabulary: "词汇",
  phrase: "短语",
  pattern: "句型",
};

// FSRS 四档：手动评级覆盖跟读分数自动给出的评级
const QUALITIES: { q: ReviewQuality; label: string; cls: string }[] = [
  { q: "again", label: "忘了", cls: "btn-ghost !border-rose-500/40 !text-rose-300 hover:!bg-rose-500/10" },
  { q: "hard", label: "模糊", cls: "btn-ghost !border-amber-500/40 !text-amber-300 hover:!bg-amber-500/10" },
  { q: "good", label: "记得", cls: "btn-primary" },
  { q: "easy", label: "熟练", cls: "btn-mint" },
];

export default function Review() {
  const [queue, setQueue] = useState<ReviewItem[] | null>(null);
  const [ahead, setAhead] = useState<ReviewItem[] | null>(null);
  const [upcoming, setUpcoming] = useState<ReviewItem[]>([]);
  const [forecast, setForecast] = useState<ReviewForecast | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [doneCount, setDoneCount] = useState(0);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [spellingMode, setSpellingMode] = useState(false);
  const [spellingInputs, setSpellingInputs] = useState<Record<number, string>>({});
  const [spellingStatus, setSpellingStatus] = useState<Record<number, 'ok' | 'wrong' | undefined>>({});
  const navigate = useNavigate();

  const load = useCallback(() => {
    getReviewQueue()
      .then(setQueue)
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"));
    getReviewUpcoming(10)
      .then(setUpcoming)
      .catch(() => setUpcoming([]));
    getReviewForecast()
      .then(setForecast)
      .catch(() => setForecast(null));
  }, []);

  useEffect(load, [load]);

  async function done(item: ReviewItem, quality: ReviewQuality) {
    setBusyId(item.id);
    try {
      const next = await doneReviewItem(item.id, quality);
      setQueue((prev) => (prev ?? []).filter((x) => x.id !== item.id));
      setAhead((prev) => (prev ?? []).filter((x) => x.id !== item.id));
      setUpcoming((prev) => {
        const rest = prev.filter((x) => x.id !== item.id);
        return next.next_review_at ? [...rest, next] : rest;
      });
      setDoneCount((c) => c + 1);
      getReviewForecast()
        .then(setForecast)
        .catch(() => undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : "提交失败");
    } finally {
      setBusyId(null);
    }
  }

  if (error && !queue)
    return <div className="p-8 text-center text-sm text-rose-400">{error}</div>;
  if (!queue)
    return <div className="p-8"><Skeleton rows={5} /></div>;

  const items = ahead ?? queue;
  const aheadMode = ahead !== null;

  return (
    <div className="mx-auto max-w-2xl">
      <header className="mb-6 flex items-end justify-between">
        <div>
          <h1 className="text-2xl font-bold text-ink-hi">{aheadMode ? "提前复习" : "复习队列"}</h1>
          <p className="mt-1 text-sm text-ink-2">
            {aheadMode
              ? `这些卡片还没到期，趁手过一遍会拉长下次间隔 · 剩余 ${items.length} 项`
              : `FSRS 调度 · 今日待复习 ${forecast?.due_today ?? items.length} 项` +
                (forecast ? ` · 明日预计 ${forecast.due_tomorrow} 项` : "")}
            {doneCount > 0 && ` · 已完成 ${doneCount} 项`}
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            className={`btn-ghost !px-3 !py-1 text-xs ${spellingMode ? "!border-glow !text-glow-soft" : ""}`}
            onClick={() => setSpellingMode((v) => !v)}
          >
            {spellingMode ? "✓ 拼写跟写" : "拼写跟写"}
          </button>
          {aheadMode && (
            <button className="btn-ghost !px-3 !py-1 text-xs" onClick={() => setAhead(null)}>
              回到今日队列
            </button>
          )}
          {!aheadMode && doneCount > 0 && items.length > 0 && (
            <button className="btn-ghost !px-3 !py-1 text-xs" onClick={load}>
              刷新
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="mb-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {items.length === 0 ? (
        <EmptyState
          icon="✓"
          title={aheadMode ? "提前复习也清空了" : "今日无待复习"}
          hint={
            upcoming.length > 0
              ? "明天开始陆续到期，现在顺手过一遍能让下次间隔拉得更长。也可以去学新内容。"
              : "复习卡片来自你划词收藏的生词和学过句子。先去学一课，卡片会自动排进队列。"
          }
          actionLabel={upcoming.length > 0 ? `提前复习 ${upcoming.length} 项` : "去学新课"}
          onClick={upcoming.length > 0 ? () => setAhead(upcoming) : undefined}
          to={upcoming.length > 0 ? undefined : "/path"}
          secondary={
            upcoming.length > 0 ? (
              <button className="text-[11px] text-ink-2 underline-offset-2 hover:text-ink-1 hover:underline" onClick={() => navigate("/path")}>
                先去学新课 →
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <div key={item.id} className="card p-5">
              <div className="flex items-center gap-2 text-[11px] text-ink-2">
                <span className="chip bg-glow/15 text-glow-soft">
                  {TYPE_LABEL[item.item_type] ?? item.item_type}
                </span>
                <span>复习 {item.review_count} 次</span>
                {item.stability ? (
                  <span>· 稳定度 {Math.round(item.stability)} 天</span>
                ) : null}
                {item.lapses ? <span>· 忘过 {item.lapses} 次</span> : null}
                {item.next_review_at && (
                  <span>· {aheadMode ? "下次 " : ""}{timeAgo(item.next_review_at)}</span>
                )}
              </div>
              <p className="mt-3 text-lg leading-relaxed text-ink-hi">
                {item.preview || `（${TYPE_LABEL[item.item_type] ?? item.item_type} #${item.item_id}）`}
              </p>
              {spellingMode && item.item_type === "vocabulary" && item.preview && (() => {
                const targetWord = item.preview.split(/[\s·—–\-]/)[0].replace(/[^A-Za-z']/g, "").toLowerCase();
                if (!targetWord) return null;
                const val = spellingInputs[item.id] ?? "";
                const st = spellingStatus[item.id];
                return (
                  <div className="mt-3 flex items-center gap-2">
                    <input
                      type="text"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      value={val}
                      placeholder="输入单词拼写校验肌肉记忆…"
                      onChange={(e) => {
                        const nv = e.target.value;
                        setSpellingInputs((prev) => ({ ...prev, [item.id]: nv }));
                        if (st) setSpellingStatus((prev) => ({ ...prev, [item.id]: undefined }));
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          const ok = val.trim().toLowerCase() === targetWord;
                          setSpellingStatus((prev) => ({ ...prev, [item.id]: ok ? "ok" : "wrong" }));
                        }
                      }}
                      className={`input flex-1 font-mono text-sm ${
                        st === "ok" ? "!border-mint" : st === "wrong" ? "!border-rose-500" : ""
                      }`}
                    />
                    <button
                      type="button"
                      className="btn-ghost !px-3 !py-1.5 text-xs"
                      onClick={() => {
                        const ok = val.trim().toLowerCase() === targetWord;
                        setSpellingStatus((prev) => ({ ...prev, [item.id]: ok ? "ok" : "wrong" }));
                      }}
                    >
                      校验
                    </button>
                    {st === "ok" && <span className="text-xs font-bold text-mint">✓ 正确</span>}
                    {st === "wrong" && <span className="text-xs font-bold text-rose-400">再试试</span>}
                  </div>
                );
              })()}
              <div className="mt-4 flex gap-2">
                {QUALITIES.map(({ q, label, cls }) => (
                  <button
                    key={q}
                    className={`${cls} flex-1`}
                    disabled={busyId === item.id}
                    onClick={() => done(item, q)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
