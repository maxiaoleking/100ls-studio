import { useCallback, useEffect, useState } from "react";
import Skeleton from "../components/Skeleton";
import { getLeague } from "../api";
import type { League as LeagueData, LeagueMember, LeagueWeek } from "../types";
import EmptyState from "../components/EmptyState";
import {
  promotionLines,
  resultTone,
  tierAt,
  tierStyle,
  weekProgress,
  weekRange,
  xpGap,
} from "../utils/league";

const TONE: Record<"up" | "down" | "flat", { chip: string; text: string; mark: string; word: string }> = {
  up: { chip: "bg-mint/15", text: "text-mint", mark: "↑", word: "升段" },
  down: { chip: "bg-rose-500/15", text: "text-rose-300", mark: "↓", word: "降段" },
  flat: { chip: "bg-ink-1/5", text: "text-ink-2", mark: "→", word: "持平" },
};

function TierBadge({ index, tiers }: { index: number; tiers: LeagueData["tiers"] }) {
  const tier = tierAt(tiers, index);
  const style = tierStyle(tier?.key ?? "");
  return (
    <span
      className={`chip ${style.chip}`}
      aria-label={`段位 ${tier?.label ?? "未知"}`}
    >
      <span aria-hidden>{tier?.icon ?? "🥉"}</span> {tier?.label ?? "未定段"}
    </span>
  );
}

function MemberRow({ m, tiers }: { m: LeagueMember; tiers: LeagueData["tiers"] }) {
  return (
    <li
      className={`flex items-center gap-3 rounded-xl px-3 py-2 text-sm ${
        m.is_me ? "bg-glow/10 shadow-[inset_0_0_0_1px_rgba(83,58,253,0.25)]" : "bg-ink-1/5"
      }`}
    >
      <span className="w-6 shrink-0 text-center font-mono text-xs text-ink-2">{m.rank}</span>
      <TierBadge index={m.tier} tiers={tiers} />
      <span className={`min-w-0 flex-1 truncate ${m.is_me ? "font-bold text-ink-hi" : "text-ink-1"}`}>
        {m.name}
        {m.is_me && <span className="ml-1.5 text-[10px] text-glow-soft">（你）</span>}
      </span>
      <span className="w-16 text-right font-mono tabular-nums text-ink-1">{m.xp} XP</span>
      <span className="w-14 shrink-0 text-right text-[11px] text-ink-2">{m.passes} 句过关</span>
    </li>
  );
}

function HistoryRow({ row, tiers }: { row: LeagueWeek; tiers: LeagueData["tiers"] }) {
  const tone = TONE[resultTone(row)];
  return (
    <li className="flex items-center gap-3 rounded-xl bg-night-850/60 px-3 py-2 text-xs">
      <span className={`grid h-6 w-6 shrink-0 place-items-center rounded-lg ${tone.chip}`} aria-hidden>
        {tone.mark}
      </span>
      <span className="w-20 shrink-0 font-mono text-ink-1">{weekRange(row.week_start)}</span>
      <span className="min-w-0 flex-1 truncate text-ink-2" title={row.change_note}>
        {row.change_note}
      </span>
      <span className="shrink-0 font-mono tabular-nums text-ink-2">
        {row.xp} XP · {row.passes} 句
        {row.rank != null && ` · 第 ${row.rank}/${row.group_size}`}
      </span>
      <span className="shrink-0">
        <TierBadge index={row.tier_end} tiers={tiers} />
      </span>
    </li>
  );
}

export default function League() {
  const [data, setData] = useState<LeagueData | null>(null);
  const [error, setError] = useState<string | null>(null);

  // GET 就是同步：进页面（和每次点刷新）都会先把已经过完的周结算掉
  const load = useCallback(() => {
    setError(null);
    getLeague()
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : "加载失败"));
  }, []);

  useEffect(load, [load]);

  if (error) return <div className="p-8 text-center text-sm text-rose-400">{error}</div>;
  if (!data) return <div className="p-8"><Skeleton rows={5} /></div>;

  const mine = tierAt(data.tiers, data.tier);
  const style = tierStyle(mine?.key ?? "");
  const gap = xpGap(data);
  const pct = weekProgress(data);
  const settled = data.newly_settled.filter((r) => r.promoted || r.demoted);
  const quiet = data.my_xp === 0 && data.history.length === 0;
  const thin = data.active_members < data.min_rank_group;

  return (
    <div className="mx-auto max-w-4xl space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-ink-hi">周联赛</h1>
          <p className="mt-1 text-sm text-ink-2">
            本周 {weekRange(data.week_start)} · 还剩 {data.days_left} 天 · 每周一（UTC）结算升降级
          </p>
        </div>
        <button className="btn-ghost !px-4 !py-2 text-sm" onClick={load}>
          ⟳ 刷新并结算
        </button>
      </header>

      {settled.length > 0 && (
        <div className="card space-y-1.5 border-mint/30 bg-mint/5 p-4">
          <p className="text-xs font-bold uppercase tracking-widest text-mint">刚刚结算</p>
          {settled.map((r) => (
            <p key={r.week_start} className="text-sm text-ink-1">
              {weekRange(r.week_start)} ·{" "}
              <span className={TONE[resultTone(r)].text}>{TONE[resultTone(r)].word}</span>{" "}
              {r.change_note}
            </p>
          ))}
        </div>
      )}

      {quiet && (
        <EmptyState
          icon="🏆"
          title="本周还没有 XP"
          hint="联赛只排两样东西：本周 XP 与过关句数，数字直接取自 XP 流水，没有额外口径。跟读过关一句就有 3 XP。"
          actionLabel="去跟读"
          to="/path"
        />
      )}

      {/* 当前段位 + 本周进度 */}
      <section className="card p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="text-3xl" aria-hidden>
              {mine?.icon ?? "🥉"}
            </span>
            <div>
              <p className={`text-xl font-black ${style.text}`}>{mine?.label ?? "未定段"}</p>
              <p className="text-[11px] text-ink-2">
                第 {data.my_rank} 名 · 本组 {data.group_size} 人 · 本周 {data.active_members} 人在练
                {thin && `（不足 ${data.min_rank_group} 人在练，拿第 1 也不升段）`}
              </p>
            </div>
          </div>
          <div className="text-right">
            <p className="text-2xl font-black tabular-nums text-ink-hi">
              {data.my_xp}
              <span className="ml-1 text-xs font-medium text-ink-2">本周 XP</span>
            </p>
            <p className="text-[11px] text-ink-2">
              过关 {data.my_passes} 句 · 积分来自 XP 流水
            </p>
          </div>
        </div>

        <div className="mt-4 h-2 overflow-hidden rounded-full bg-ink-1/5">
          <div
            className={`h-full rounded-full ${style.bar} transition-all`}
            style={{ width: `${Math.max(pct, mine?.promote_xp == null ? 100 : 2)}%` }}
          />
        </div>
        <p className="mt-1.5 text-[11px] text-ink-2">
          {gap == null
            ? `${pct}% · 已封顶`
            : `进阶线 ${mine?.promote_xp} XP · 已过 ${pct}%${gap > 0 ? ` · 还差 ${gap} XP` : ""}`}
        </p>
        <ul className="mt-3 space-y-1">
          {promotionLines(data).map((line) => (
            <li key={line} className="text-[11px] leading-snug text-ink-2">
              · {line}
            </li>
          ))}
          <li className="text-[11px] leading-snug text-ink-2">
            · 整周 XP 为 0（含兑换冻结卡扣成的负数）会降一段，最低回到青铜
          </li>
        </ul>
      </section>

      {/* 本周榜 */}
      <section className="card p-5">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-bold text-ink-hi">本组榜单</h2>
          <span className="text-[11px] text-ink-2">
            只同组可见 · 没练过的同伴也占一行 · 周一 00:00（UTC）定榜
          </span>
        </div>
        <ol className="space-y-1.5">
          {data.members.map((m) => (
            <MemberRow key={m.user_id} m={m} tiers={data.tiers} />
          ))}
        </ol>
      </section>

      {/* 段位阶梯 */}
      <section className="card p-5">
        <h2 className="mb-1 text-sm font-bold text-ink-hi">段位阶梯</h2>
        <p className="mb-4 text-[11px] text-ink-2">
          每格写的是「离开本段」所需的周 XP；本周不足 {data.min_rank_group} 人在练时只有 XP 线算数。
        </p>
        <div className="grid grid-cols-5 gap-2">
          {data.tiers.map((t) => {
            const s = tierStyle(t.key);
            const reached = t.index <= data.tier;
            const isCurrent = t.index === data.tier;
            return (
              <div
                key={t.key}
                className={`rounded-xl border p-2.5 text-center transition ${
                  isCurrent
                    ? "border-ink-1/25 bg-ink-1/10"
                    : reached
                      ? "border-ink-1/15 bg-ink-1/5"
                      : "border-ink-1/10 opacity-60"
                }`}
              >
                <p className="text-lg" aria-hidden>
                  {t.icon}
                </p>
                <p className={`text-xs font-bold ${reached ? s.text : "text-ink-2"}`}>{t.label}</p>
                <p className="mt-0.5 text-[10px] leading-tight text-ink-2">
                  {t.promote_xp == null ? "封顶" : `进阶线 ${t.promote_xp}`}
                </p>
              </div>
            );
          })}
        </div>
      </section>

      {/* 历史 */}
      <section className="card p-5">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-bold text-ink-hi">结算历史</h2>
          <span className="text-[11px] text-ink-2">一行 = 一个已结束的周</span>
        </div>
        {data.history.length === 0 ? (
          <p className="rounded-xl bg-night-850/60 px-3 py-4 text-center text-xs text-ink-2">
            还没有结算过的周。本周过完（下周一）就会留下第一行。
          </p>
        ) : (
          <ol className="space-y-1.5">
            {[...data.history].reverse().map((row) => (
              <HistoryRow key={row.week_start} row={row} tiers={data.tiers} />
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
