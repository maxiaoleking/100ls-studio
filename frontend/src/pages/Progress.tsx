import { useEffect, useState } from "react";
import Skeleton from "../components/Skeleton";
import type { ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getAbilities, getBadges, getDaily, getDictationByLesson, getSummary } from "../api";
import type { Abilities, Ability, Badges, DailyStat, DictationLesson, Summary } from "../types";
import BadgeWall from "../components/BadgeWall";
import EmptyState from "../components/EmptyState";
import ShareCard from "../components/ShareCard";
import { growthCard, type CardSpec } from "../utils/shareCard";
import { fmtDate, fmtSeconds } from "../utils/format";
import { weekCompare, weekCompareText } from "../utils/weekCompare";

/** 图表三条色带的定义；今日页三分条跳过来时 ?metric= 用的就是这里的 key。 */
const SERIES = [
  { key: "listening", field: "seconds_listening", label: "Listening", color: "bg-glow" },
  { key: "speaking", field: "seconds_speaking", label: "Speaking", color: "bg-mint" },
  { key: "shadowing", field: "seconds_shadowing", label: "Shadowing", color: "bg-amber2" },
] as const;

type SeriesKey = (typeof SERIES)[number]["key"];

function seriesValue(d: DailyStat, key: SeriesKey): number {
  return key === "listening"
    ? d.seconds_listening
    : key === "speaking"
      ? d.seconds_speaking
      : d.seconds_shadowing;
}

function totalValue(d: DailyStat): number {
  return d.seconds_listening + d.seconds_speaking + d.seconds_shadowing;
}

function StatCard({ label, value, sub, accent }: { label: string; value: string | number; sub?: ReactNode; accent?: string }) {
  return (
    <div className="card p-4">
      <p className="text-[11px] uppercase tracking-widest text-ink-2">{label}</p>
      <p className={`mt-1 text-2xl font-black ${accent ?? "text-ink-hi"}`}>{value}</p>
      {sub && <p className="mt-0.5 text-[11px] text-ink-2">{sub}</p>}
    </div>
  );
}

function accuracyColor(pct: number): string {
  if (pct >= 90) return "bg-mint";
  if (pct >= 70) return "bg-glow";
  return "bg-rose-500";
}

/** 一个能力维度条。没有数据点时给引导，不显示 0 分（升级计划 2.6）。 */
function AbilityBar({ dim }: { dim: Ability }) {
  const score = dim.score ?? 0;
  const shown = Math.round(score);
  const empty = dim.score === null;
  const target = dim.key === "vocabulary" ? "/knowledge" : "/path";
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-bold text-ink-1">{dim.label}</span>
        <span className={`text-sm font-black tabular-nums ${empty ? "text-ink-2" : "text-ink-hi"}`}>
          {empty ? "暂无数据" : shown}
        </span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-ink-1/5">
        {!empty && (
          <div
            className={`h-full rounded-full ${accuracyColor(shown)}`}
            style={{ width: `${Math.max(Math.min(shown, 100), 3)}%` }}
          />
        )}
      </div>
      <p className="mt-1 text-[11px] leading-snug text-ink-2">
        {empty ? dim.hint : dim.detail}
        {empty && (
          <Link to={target} className="ml-1 text-glow-soft hover:underline">
            去练 →
          </Link>
        )}
      </p>
    </div>
  );
}

export default function Progress() {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [daily, setDaily] = useState<DailyStat[]>([]);
  const [dictation, setDictation] = useState<DictationLesson[]>([]);
  const [abilities, setAbilities] = useState<Abilities | null>(null);
  const [badges, setBadges] = useState<Badges | null>(null);
  const [card, setCard] = useState<CardSpec | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 5.2 今日页三分条「听/说/跟读」跳过来时带 ?metric=，图表就只画那一条
  const [params, setParams] = useSearchParams();
  const focusKey = SERIES.find((s) => s.key === params.get("metric"))?.key ?? null;

  useEffect(() => {
    Promise.all([
      getSummary(),
      getDaily(30),
      getDictationByLesson().catch(() => [] as DictationLesson[]),
      getAbilities().catch(() => null),
      // GET 会顺带把新达成的徽章落库，进页面即同步（升级计划 4.2）
      getBadges().catch(() => null),
    ])
      .then(([s, d, dict, ab, bg]) => {
        setSummary(s);
        setDaily(d);
        setDictation(dict);
        setAbilities(ab);
        setBadges(bg);
      })
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"));
  }, []);

  if (error)
    return <div className="p-8 text-center text-sm text-rose-400">{error}</div>;
  if (!summary)
    return <div className="p-8"><Skeleton rows={5} /></div>;

  const goalSec = (summary.daily_goal_minutes || 0) * 60;
  const barValue = (d: DailyStat) => (focusKey ? seriesValue(d, focusKey) : totalValue(d));
  const maxSec = Math.max(
    60,
    goalSec,
    ...daily.map(barValue)
  );
  const todayIso = new Date().toISOString().slice(0, 10);
  const week = weekCompare(daily, todayIso);

  function toggleSeries(key: SeriesKey) {
    const next = new URLSearchParams(params);
    if (next.get("metric") === key) next.delete("metric");
    else next.set("metric", key);
    setParams(next, { replace: true });
  }

  const totalMinutes = Math.round(summary.total_seconds / 60);
  const weak = abilities?.weak_spots ?? [];
  const best = abilities?.most_improved ?? null;

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-ink-hi">成长记录</h1>
          <p className="mt-1 text-sm text-ink-2">
            {summary.current_level && <>当前 {summary.current_level} · </>}
            连续学习 {summary.streak_days} 天 · ❄️ 冻结卡 {summary.streak_freeze_count} 张
          </p>
        </div>
        <button
          className="btn-ghost !px-4 !py-2 text-sm"
          // 卡片数字全部取自这里的接口数据，不另算一套（升级计划 4.3）
          onClick={() => setCard(growthCard(summary, abilities, badges))}
        >
          ⤴ 生成成绩卡
        </button>
      </header>

      {/* 四维能力区（升级计划 2.6）：排在量指标之前 */}
      {abilities && (
        <section className="card p-5">
          <div className="mb-4 flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-bold text-ink-hi">四维能力</h2>
            <span className="text-[11px] text-ink-2">数据全部来自本机离线评分</span>
          </div>
          <div className="grid gap-x-6 gap-y-5 md:grid-cols-2">
            {abilities.dimensions.map((d) => (
              <AbilityBar key={d.key} dim={d} />
            ))}
          </div>
        </section>
      )}

      {abilities && (weak.length > 0 || best) && (
        <div className="grid gap-3 md:grid-cols-2">
          <section className="card p-5">
            <h2 className="text-sm font-bold text-ink-hi">近期弱项 Top3</h2>
            <p className="mt-1 text-[11px] text-ink-2">近 30 天跟读批改里出现最多的问题</p>
            {weak.length === 0 ? (
              <p className="mt-3 text-xs text-ink-2">还在攒样本 · 多跟读几句就会出现。</p>
            ) : (
              <ul className="mt-3 space-y-2">
                {weak.map((w, i) => (
                  <li key={w.kind}>
                    <Link
                      to={`/lesson/${w.lesson_id}/shadowing`}
                      className="group flex items-center gap-3"
                    >
                      <span className="w-4 text-[11px] text-ink-2">{i + 1}</span>
                      <span className="flex-1 text-left text-xs text-ink-1 group-hover:text-ink-hi">
                        {w.label}
                      </span>
                      <span className="text-xs tabular-nums text-ink-2">{w.count} 处</span>
                      <span className="text-[11px] text-glow-soft">去练 →</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card p-5">
            <h2 className="text-sm font-bold text-ink-hi">本周进步最大</h2>
            <p className="mt-1 text-[11px] text-ink-2">同一句本周第一次与最新一次的跟读分差</p>
            {!best ? (
              <p className="mt-3 text-xs text-ink-2">本周还没有一句重录到更高分 · 再试一次？</p>
            ) : (
              <Link
                to={`/lesson/${best.lesson_id}/train/${best.sentence_id}`}
                className="group mt-3 block"
              >
                <p className="text-sm leading-snug text-ink-1 group-hover:text-ink-hi">
                  “{best.text_en}”
                </p>
                <p className="mt-1.5 text-xs tabular-nums text-mint">
                  {best.first_score} → {best.last_score} 分
                  <span className="text-ink-2">
                    {" "}
                    · 本周 {best.attempts} 次 · 再练 →
                  </span>
                </p>
              </Link>
            )}
          </section>
        </div>
      )}

      {badges && <BadgeWall data={badges} />}

      {/* stat grid */}
      <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label="学习天数" value={summary.learning_days} sub={`连续 ${summary.streak_days} 天`} accent="text-amber2" />
        <StatCard label="今日" value={`${Math.round(summary.today_seconds / 60)} 分钟`} accent="text-glow-soft" />
        <StatCard
          label="每日目标"
          value={`${summary.daily_goal_minutes} 分钟`}
          sub={
            summary.daily_goal_minutes > 0
              ? `今日完成 ${Math.round(summary.today_goal_pct * 100)}%`
              : undefined
          }
          accent={summary.today_goal_pct >= 1 ? "text-mint" : undefined}
        />
        <StatCard
          label="课程进度"
          value={`${summary.lessons_completed}/${summary.lessons_total}`}
          sub={summary.lessons_total ? `${Math.round((summary.lessons_completed / summary.lessons_total) * 100)}% 完成` : undefined}
          accent="text-mint"
        />
        <StatCard
          label="跟读过关"
          value={summary.sentences_passed}
          sub={`学过 ${summary.sentences_studied} 句`}
          accent="text-mint"
        />
        <StatCard
          label="XP"
          value={summary.xp_total}
          sub={`今日 +${summary.xp_today} · 任务 ${summary.tasks_done}/3`}
          accent="text-glow-soft"
        />
        <StatCard label="Listening" value={fmtSeconds(summary.seconds_listening)} />
        <StatCard label="Speaking" value={fmtSeconds(summary.seconds_speaking)} />
        <StatCard label="Shadowing" value={`${summary.shadowing_sessions} 次`} sub={fmtSeconds(summary.seconds_shadowing)} />
        <StatCard
          label="听写"
          value={`${summary.dictation_sessions} 次`}
          sub={summary.dictation_sessions ? `平均 ${Math.round(summary.dictation_avg_score)} 分` : undefined}
          accent={summary.dictation_sessions && summary.dictation_avg_score >= 80 ? "text-mint" : undefined}
        />
        <StatCard label="录音总数" value={summary.recordings_count} />
        <StatCard label="已掌握句子" value={summary.sentences_mastered} sub={`学过 ${summary.sentences_studied} 句`} accent="text-mint" />
        <StatCard label="待复习" value={summary.reviews_due} accent={summary.reviews_due > 0 ? "text-amber2" : undefined} />
        <StatCard label="词汇量" value={summary.vocabulary_count} sub={<Link to="/knowledge" className="text-glow-soft hover:underline">生词本管理 →</Link>} />
        <StatCard label="当前课程" value={summary.current_lesson || "—"} sub={summary.current_level || undefined} />
        {/* 总时长降为二级指标（升级计划 2.6） */}
        <StatCard label="总时长" value={`${Math.round(totalMinutes / 60)}h ${totalMinutes % 60}m`} sub={fmtSeconds(summary.total_seconds)} />
      </section>

      {/* 30-day chart */}
      <section className="card p-5">
        <div className="mb-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <h2 className="text-sm font-bold text-ink-hi">最近 30 天学习时长</h2>
          <div
            className="flex gap-2 text-[11px] text-ink-2"
            role="group"
            aria-label="按维度筛选图表"
          >
            {SERIES.map((s) => {
              const on = focusKey === s.key;
              return (
                <button
                  key={s.key}
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggleSeries(s.key)}
                  title={on ? "再看一次就恢复三条" : `只看 ${s.label}`}
                  className={`flex items-center gap-1.5 rounded-tag px-2 py-1 transition hover:bg-ink-1/5 ${
                    on ? "bg-ink-1/10 text-ink-hi" : "text-ink-2"
                  }`}
                >
                  <span className={`h-2 w-2 rounded-sm ${s.color}`} />
                  {s.label}
                </button>
              );
            })}
          </div>
        </div>
        <p className="mb-4 text-[11px] tabular-nums text-ink-2">
          周对比 · {weekCompareText(week)}
          {week.hasLastWeek && (
            <>
              {" "}
              · 本周练了 {week.thisDays} 天 / 上周 {week.lastDays} 天
            </>
          )}
        </p>

        {daily.length === 0 ? (
          <EmptyState
            icon="📈"
            title="还没有学习记录"
            hint="完成第一课后，这里会出现每天的 Listening / Speaking / Shadowing 三条色带。"
            actionLabel="去选一课开始"
            to="/path"
          >
            <div className="mt-6 flex h-24 w-full items-end gap-1 opacity-40" aria-hidden>
              {[38, 62, 45, 80, 55, 70, 48, 66].map((h, i) => (
                <div key={i} className="flex flex-1 flex-col justify-end overflow-hidden rounded-t">
                  <div className="bg-amber2" style={{ height: `${h * 0.25}%` }} />
                  <div className="bg-mint" style={{ height: `${h * 0.3}%` }} />
                  <div className="bg-glow" style={{ height: `${h * 0.45}%` }} />
                </div>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-ink-2">示例图形 · 你的数据会从第一天开始累积</p>
          </EmptyState>
        ) : (
          <div className="relative flex h-44 items-end gap-1">
            {goalSec > 0 && !focusKey && (
              <div
                className="pointer-events-none absolute left-0 right-0 z-10 border-t border-dashed border-mint/50"
                style={{ bottom: `${(goalSec / maxSec) * 100}%` }}
              >
                <span className="absolute -top-4 right-0 rounded bg-mint/15 px-1.5 py-0.5 text-[9px] text-mint">
                  目标 {summary.daily_goal_minutes}m
                </span>
              </div>
            )}
            {daily.map((d) => {
              const value = barValue(d);
              const total = totalValue(d);
              const h = (value / maxSec) * 100;
              const focusSeries = SERIES.find((s) => s.key === focusKey);
              /* 一处分级：native title 给键盘/触屏兜底，悬浮层给同一段文字（别两边各写一套） */
              const tipLines = [
                fmtDate(d.day),
                ...(focusSeries
                  ? [`${focusSeries.label} ${fmtSeconds(value)}`]
                  : SERIES.map((s) => `${s.label} ${fmtSeconds(seriesValue(d, s.key))}`)),
                `合计 ${fmtSeconds(total)}`,
                ...(d.sentences_studied ? [`学过 ${d.sentences_studied} 句`] : []),
                ...(d.recordings_count ? [`录音 ${d.recordings_count} 条`] : []),
              ];
              return (
                <div
                  key={d.day}
                  className="group relative flex flex-1 flex-col justify-end"
                  style={{ height: "100%" }}
                  title={tipLines.join(" · ")}
                >
                  <div
                    className="flex w-full flex-col-reverse overflow-hidden rounded-t transition-all group-hover:brightness-125"
                    style={{ height: `${Math.max(h, value > 0 ? 2 : 0)}%` }}
                  >
                    {focusSeries ? (
                      <div className={focusSeries.color} style={{ height: "100%" }} />
                    ) : (
                      SERIES.map((s) => {
                        const v = seriesValue(d, s.key);
                        return v > 0 ? (
                          <div key={s.key} className={s.color} style={{ height: `${(v / (total || 1)) * 100}%` }} />
                        ) : null;
                      })
                    )}
                  </div>
                  {/* 数值 tooltip：颜色之外把每项秒数写成字，触屏长按/键盘聚焦也能读 */}
                  <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden max-w-[14rem] -translate-x-1/2 whitespace-pre-line rounded-lg border border-ink-1/15 bg-night-800 px-2 py-1 text-[10px] leading-relaxed text-ink-1 shadow-card group-hover:block group-focus-visible:block">
                    {tipLines.join("\n")}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {daily.length > 0 && (
          <div className="mt-2 flex justify-between text-[10px] text-ink-2">
            <span>{fmtDate(daily[0].day)}</span>
            <span>{fmtDate(daily[daily.length - 1].day)}</span>
          </div>
        )}
      </section>

      {/* 听写正确率（升级计划 2.4） */}
      {dictation.length > 0 && (
        <section className="card p-5">
          <h2 className="text-sm font-bold text-ink-hi">听写正确率（按课）</h2>
          <p className="mt-1 text-[11px] text-ink-2">
            每句取最好的一次批改分 · 覆盖 {dictation.length} 课
          </p>
          <ul className="mt-3 space-y-2">
            {dictation.map((d) => (
              <li key={d.lesson_id}>
                <Link to={`/lesson/${d.lesson_id}`} className="group flex items-center gap-3">
                  <span className="w-36 shrink-0 truncate text-left text-xs text-ink-1 group-hover:text-ink-hi md:w-48">
                    {d.lesson_title}
                  </span>
                  <span className="h-2 flex-1 overflow-hidden rounded-full bg-ink-1/5">
                    <span
                      className={`block h-full rounded-full ${accuracyColor(d.accuracy)}`}
                      style={{ width: `${Math.max(d.accuracy, 2)}%` }}
                    />
                  </span>
                  <span className="w-24 shrink-0 text-right text-xs tabular-nums text-ink-2">
                    {d.accuracy}%
                    <span className="text-ink-2">
                      {" "}
                      · {d.sentences_practiced}/{d.sentences_total} 句
                    </span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {card && <ShareCard spec={card} onClose={() => setCard(null)} />}
    </div>
  );
}
