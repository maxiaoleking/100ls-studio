import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import Skeleton from "../components/Skeleton";
import EmptyState from "../components/EmptyState";
import ProgressRing from "../components/ProgressRing";
import CoverThumb from "../components/CoverThumb";
import { getNorthStar, getSummary } from "../api";
import type { NorthStar, Summary } from "../types";
import { useCountUp } from "../hooks/useCountUp";
import { fmtSeconds } from "../utils/format";
import { markInstallHintSeen, promptInstall, reloadWithUpdate, shouldShowInstallHint, usePwa } from "../utils/pwa";
import { formatBytes, offlineTotals, type OfflineTotals } from "../utils/offlineLibrary";

export default function Dashboard() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [ns, setNs] = useState<NorthStar | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState<OfflineTotals>({ lessons: 0, sentences: 0, bytes: 0 });
  const [hintDismissed, setHintDismissed] = useState(false);
  const pwa = usePwa();

  useEffect(() => {
    let alive = true;
    Promise.all([getSummary(), getNorthStar()])
      .then(([s, n]) => {
        if (!alive) return;
        setSummary(s);
        setNs(n);
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : "加载失败"));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    setOffline(offlineTotals());
  }, []);

  const streakShown = useCountUp(ns?.streak_days ?? summary?.streak_days ?? 0);
  const weeklyMasteredShown = useCountUp(ns?.weekly_mastered ?? 0);

  if (error) return <div className="p-8 text-center text-sm text-rose-400">{error}</div>;
  if (!summary || !ns) return <div className="p-8"><Skeleton rows={4} /></div>;

  const weeklyPct = Math.min(100, Math.round((ns.weekly_mastered / Math.max(ns.weekly_target, 1)) * 100));
  const sixMonthPct = Math.min(100, Math.round((ns.total_mastered / Math.max(ns.six_month_target, 1)) * 100));
  const g = ns.guardrails;
  const m = ns.daily_mission;
  const srsTotal = g.srs_done_today + g.srs_due_today;
  const firstPending = m.sentences.find((s) => !s.has_output) ?? m.sentences[0];
  const missionIdsParam = m.sentences.map((s) => s.id).join(",");
  const missionLink = m.lesson_id
    ? firstPending
      ? `/lesson/${m.lesson_id}?t=${Math.floor(firstPending.start_ms / 1000)}&sentence=${firstPending.id}${missionIdsParam ? `&mission=${missionIdsParam}` : ""}`
      : `/lesson/${m.lesson_id}`
    : "/path";

  const isFresh = summary.sentences_studied === 0 && summary.lessons_completed === 0;

  return (
    <div className="mx-auto max-w-6xl space-y-3.5">
      {/* PWA 更新/安装提示 */}
      {pwa.updateReady && (
        <div className="card flex flex-wrap items-center justify-between gap-2 border-mint/30 bg-mint/10 px-4 py-2 text-xs">
          <span className="text-ink-hi">发现新版本前端资源，刷新即可生效。</span>
          <button type="button" className="btn-primary !px-3 !py-1 text-xs" onClick={reloadWithUpdate}>
            立即刷新
          </button>
        </div>
      )}
      {!hintDismissed && shouldShowInstallHint(summary.learning_days) && (
        <div className="card flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs text-ink-2">
          <span>添加到 Mac / iPad 主屏幕，像原生 App 一样全屏接力学习。</span>
          <div className="flex items-center gap-2">
            {pwa.installable && (
              <button type="button" className="btn-primary !px-3 !py-1 text-xs" onClick={promptInstall}>
                安装应用
              </button>
            )}
            <button
              type="button"
              className="btn-ghost !px-2.5 !py-1 text-xs"
              onClick={() => {
                markInstallHintSeen();
                setHintDismissed(true);
              }}
            >
              知道了
            </button>
          </div>
        </div>
      )}

      {/* Row 1: Bento Hero（北极星主卡 + 6个月环/打卡 + 继续课程内联卡） */}
      <section className="grid grid-cols-1 gap-3.5 lg:grid-cols-12">
        <div className="card hero-mesh relative overflow-hidden p-4 md:p-5 lg:col-span-8">
          <div className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full bg-primary-soft blur-3xl" />
          <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-ink-2">
                <span className="chip bg-glow/15 text-glow-soft">北极星 · {ns.week_start.slice(5)}~{ns.week_end.slice(5)}</span>
                <span>听懂 → 输出 → FSRS 复习</span>
              </div>
              <div className="mt-2 flex items-baseline gap-2">
                <span className="font-display text-4xl font-black tracking-tight text-grad tabular-nums md:text-5xl">
                  {weeklyMasteredShown}
                </span>
                <span className="text-sm font-bold text-ink-2">/ {ns.weekly_target} 句本周闭环</span>
              </div>
              <div className="mt-2.5 h-2 w-full max-w-sm overflow-hidden rounded-full bg-ink-1/10">
                <div
                  className="bar-grad h-full rounded-full bg-gradient-to-r from-glow to-mint transition-all duration-500"
                  style={{ width: `${weeklyPct}%` }}
                />
              </div>
              <p className="mt-2 text-[11px] text-ink-2">
                {ns.weekly_output_only > 0 ? (
                  <>
                    本周另有 <span className="font-bold text-mint">{ns.weekly_output_only}</span> 句已输出，明日 FSRS 复习 1 次即可计入闭环。
                  </>
                ) : (
                  <>每天 5 句（开口跟读 / 静音打字），6 个月稳步 A2 → B1。</>
                )}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-5">
              <ProgressRing
                size={84}
                stroke={7}
                value={ns.total_mastered}
                total={ns.six_month_target}
                label="6个月目标"
                center={
                  <span className="text-center leading-tight">
                    <span className="block text-sm font-black text-ink-hi tabular-nums">{ns.total_mastered}</span>
                    <span className="block text-[9px] text-ink-2">/ {ns.six_month_target}</span>
                    <span className="block text-[9px] font-bold text-mint">{sixMonthPct}%</span>
                  </span>
                }
              />
              <div className="text-center">
                <div className="text-3xl font-black text-amber2 tabular-nums">{streakShown}</div>
                <div className="mt-0.5 text-[11px] text-ink-2">连续天数</div>
                <div className="mt-0.5 text-[10px] text-ink-2">今日 {Math.round(summary.today_seconds / 60)}m</div>
              </div>
            </div>
          </div>
        </div>

        {/* 右侧合并「继续上次学习」，不再重复占底部一整行 */}
        <div className="card flex flex-col justify-between p-4 lg:col-span-4">
          {summary.current_lesson_id ? (
            <>
              <div className="flex items-start gap-3">
                <CoverThumb
                  lessonId={summary.current_lesson_id}
                  label={summary.current_lesson}
                  className="h-16 w-28 shrink-0 rounded-xl"
                />
                <div className="min-w-0 flex-1">
                  <div className="text-[10px] uppercase tracking-wider text-ink-2">当前课程</div>
                  <div className="mt-0.5 truncate text-xs font-bold text-ink-hi">{summary.current_lesson}</div>
                  <div className="mt-1 text-[10px] text-ink-2">
                    累计听力 {fmtSeconds(summary.seconds_listening)}
                    {offline.lessons > 0 ? ` · 离线 ${formatBytes(offline.bytes)}` : ""}
                  </div>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <Link to={missionLink} className="btn-primary flex-1 !py-1.5 text-center text-xs">
                  ▶ 开始今日 5 句
                </Link>
                <Link to={`/lesson/${summary.current_lesson_id}`} className="btn-ghost !px-3 !py-1.5 text-xs">
                  完整播放
                </Link>
              </div>
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
              <div className="text-xs text-ink-2">尚未选择课程</div>
              <Link to="/path" className="btn-primary !px-4 !py-1.5 text-xs">
                去课程库选课
              </Link>
            </div>
          )}
        </div>
      </section>

      {/* Row 2: 紧凑 3 列护栏指标 */}
      <section className="grid grid-cols-3 gap-3">
        <Link to={missionLink} className="card flex items-center justify-between gap-2 px-4 py-3 transition hover:border-glow/40">
          <div className="min-w-0">
            <div className="truncate text-[11px] text-ink-2">本周开口跟读</div>
            <div className="mt-0.5 font-mono">
              <span className="text-xl font-black text-ink-hi tabular-nums">{g.speaking_sentences_week}</span>
              <span className="ml-1 text-[11px] text-ink-2">/ {g.speaking_target_week} 句</span>
            </div>
          </div>
          <span className="chip shrink-0 bg-glow/10 text-[10px] text-glow-soft">
            {Math.round(Math.min(1, g.speaking_sentences_week / Math.max(g.speaking_target_week, 1)) * 100)}%
          </span>
        </Link>

        <Link to="/review" className="card flex items-center justify-between gap-2 px-4 py-3 transition hover:border-mint/40">
          <div className="min-w-0">
            <div className="truncate text-[11px] text-ink-2">今日 FSRS 复习</div>
            <div className="mt-0.5 font-mono">
              <span className="text-xl font-black text-ink-hi tabular-nums">{Math.round(g.srs_clear_rate * 100)}%</span>
              <span className="ml-1 text-[11px] text-ink-2">({g.srs_done_today}/{srsTotal})</span>
            </div>
          </div>
          <span className={`chip shrink-0 text-[10px] ${g.srs_due_today > 0 ? "bg-amber2/15 text-amber2" : "bg-mint/15 text-mint"}`}>
            {g.srs_due_today > 0 ? `待 ${g.srs_due_today}` : "已清零"}
          </span>
        </Link>

        <Link to="/knowledge" className="card flex items-center justify-between gap-2 px-4 py-3 transition hover:border-glow/40">
          <div className="min-w-0">
            <div className="truncate text-[11px] text-ink-2">本周生词沉淀</div>
            <div className="mt-0.5 font-mono">
              <span className="text-xl font-black text-ink-hi tabular-nums">{g.vocab_week_count}</span>
              <span className="ml-1 text-[11px] text-ink-2">/ {g.vocab_target_week} 词</span>
            </div>
          </div>
          <span className="chip shrink-0 bg-mint/10 text-[10px] text-mint">自动复习</span>
        </Link>
      </section>

      {isFresh && (
        <EmptyState
          compact
          icon="🎬"
          title="选一课，开启你的第一组 5 句闭环"
          hint="挑一节难度合适的课程，从最短的 5 句开始：听懂 → 跟读或打字 → 自动进入明日 FSRS 复习。"
          actionLabel="去选课"
          to="/path"
        />
      )}

      {/* Row 3: 紧凑「今日 5 句闭环任务」— iPad 横屏一屏尽收 */}
      <section className="card p-4">
        <div className="mb-2.5 flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-baseline gap-2.5">
            <h2 className="shrink-0 text-sm font-bold text-ink-hi">今日 5 句闭环任务</h2>
            <span className="truncate text-[11px] text-ink-2">
              {m.course_title ? `${m.course_title} · ${m.lesson_title}` : "请先在课程库选择一节课程"}
            </span>
          </div>
          <span className="chip shrink-0 bg-mint/15 text-[11px] font-bold text-mint">
            今日已输出 {m.done_today} / {m.target}
          </span>
        </div>

        {m.sentences.length > 0 ? (
          <div className="divide-y divide-ink-1/10 rounded-xl border border-ink-1/10 bg-night-900/30">
            {m.sentences.map((s, idx) => (
              <div key={s.id} className="flex items-center justify-between gap-3 px-3.5 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <span className="shrink-0 font-mono text-[11px] text-ink-2">#{idx + 1}</span>
                    <p className="truncate text-[13px] font-medium text-ink-hi">{s.text_en}</p>
                    {s.text_zh && (
                      <span className="hidden truncate text-[11px] text-ink-2 xl:inline">{s.text_zh}</span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    className={`chip text-[10px] ${
                      s.mastered
                        ? "bg-mint/15 text-mint"
                        : s.has_output
                          ? "bg-glow/15 text-glow-soft"
                          : "bg-ink-1/5 text-ink-2"
                    }`}
                  >
                    {s.mastered ? "已闭环" : s.has_output ? "待复习" : "待练"}
                  </span>
                  {m.lesson_id && (
                    <>
                      <Link
                        to={`/lesson/${m.lesson_id}/train/${s.id}`}
                        className="btn-ghost !px-2.5 !py-1 text-[11px]"
                      >
                        跟读
                      </Link>
                      <Link
                        to={`/lesson/${m.lesson_id}/dictation/${s.id}`}
                        className="btn-ghost !px-2.5 !py-1 text-[11px]"
                      >
                        静音练
                      </Link>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-xs text-ink-2">暂无待练句子，去课程库挑选一节新课吧。</p>
        )}
      </section>
    </div>
  );
}
