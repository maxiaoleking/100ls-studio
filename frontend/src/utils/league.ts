// 联赛的展示换算（升级计划 4.1）。判定规则在后端 services/league.py，这里只负责"把已经算好的
// 数说人话"，全是纯函数，所以可以脱离浏览器跑断言。
import type { League, LeagueTier, LeagueWeek } from "../types";

/** 段位配色只用现有色板类，不新增裸 hex（Phase 5 会统一收成 design token）。 */
export const TIER_STYLE: Record<string, { chip: string; bar: string; text: string }> = {
  bronze: { chip: "bg-orange-500/15 text-orange-300", bar: "bg-orange-400", text: "text-orange-300" },
  silver: { chip: "bg-slate-400/15 text-slate-200", bar: "bg-slate-300", text: "text-slate-200" },
  gold: { chip: "bg-amber2/15 text-amber2", bar: "bg-amber2", text: "text-amber2" },
  platinum: { chip: "bg-sky-500/15 text-sky-300", bar: "bg-sky-400", text: "text-sky-300" },
  diamond: { chip: "bg-glow/20 text-glow-soft", bar: "bg-glow", text: "text-glow-soft" },
};

const FALLBACK = TIER_STYLE.bronze;

export function tierStyle(key: string): { chip: string; bar: string; text: string } {
  return TIER_STYLE[key] ?? FALLBACK;
}

export function tierAt(tiers: LeagueTier[], index: number): LeagueTier | null {
  if (tiers.length === 0) return null;
  return tiers[Math.max(0, Math.min(index, tiers.length - 1))];
}

/** 本周升到下一段还差多少 XP；已是顶级返回 null。 */
export function xpGap(league: League): number | null {
  const line = tierAt(league.tiers, league.tier)?.promote_xp;
  if (line == null) return null;
  return Math.max(0, line - league.my_xp);
}

/** 进度条百分比：封顶 100，顶级段位置 100。 */
export function weekProgress(league: League): number {
  const line = tierAt(league.tiers, league.tier)?.promote_xp;
  if (line == null || line <= 0) return 100;
  return Math.min(100, Math.round((league.my_xp / line) * 100));
}

/**
 * 升段的两条路，逐条说清楚"还差什么"。
 * 名次那条看的是**本周真正在练的组员数**（active_members），不是组的大小：组里躺着七个
 * 没练的人不算对手。人数不够时必须明说"拿第 1 也不升"，否则用户会以为自己在领先。
 */
export function promotionLines(league: League): string[] {
  const mine = tierAt(league.tiers, league.tier);
  const next = tierAt(league.tiers, league.tier + 1);
  if (!mine || !next || mine.promote_xp == null) {
    return [`已是最高段位 ${mine?.label ?? ""}，本周成绩继续照记`];
  }
  const gap = Math.max(0, mine.promote_xp - league.my_xp);
  const lines = [
    gap === 0
      ? `XP 已达 ${mine.promote_xp} 进阶线 · 周结算时升 ${next.label}`
      : `本周 XP 攒到 ${mine.promote_xp}（现在 ${league.my_xp}，还差 ${gap}）直接升 ${next.label}`,
  ];
  if (league.active_members >= league.min_rank_group) {
    lines.push(
      league.my_rank === 1
        ? `或守住第 1（本组 ${league.group_size} 人里本周 ${league.active_members} 人在练）`
        : `或在本组拿第 1（${league.group_size} 人 · 本周 ${league.active_members} 人在练 · 你现在第 ${league.my_rank}）`
    );
  } else {
    lines.push(
      `本组 ${league.group_size} 人里本周只有 ${league.active_members} 人在练，不足 ${league.min_rank_group} 人 · 拿第 1 也不升段，只认 XP`
    );
  }
  return lines;
}

/** 一周的展示区间："10/5 - 10/11"（周一到周日，都由起始周一推出来）。 */
export function weekRange(start: string): string {
  const label = (iso: string) => {
    const parts = iso.split("-");
    if (parts.length !== 3) return iso;
    return `${Number(parts[1])}/${Number(parts[2])}`;
  };
  const first = new Date(`${start}T00:00:00Z`);
  if (Number.isNaN(first.getTime())) return start;
  const last = new Date(first);
  last.setUTCDate(last.getUTCDate() + 6);
  return `${label(start)} - ${label(last.toISOString().slice(0, 10))}`;
}

/** 结算行怎么落话：升/降/持平三态，具体原因用后端给的 note，前端不再编一套。 */
export function resultTone(row: LeagueWeek): "up" | "down" | "flat" {
  if (row.promoted) return "up";
  if (row.demoted) return "down";
  return "flat";
}
