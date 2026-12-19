import type { DailyStat } from "../types";

/** 周对比：本周/上周（含今天的自然日窗口）各自的分钟数与学习天数。 */
export interface WeekCompare {
  thisMin: number;
  lastMin: number;
  thisDays: number;
  lastDays: number;
  /** 上周为 0 时没有基线，不给百分比，只给绝对增量 */
  deltaPct: number | null;
  deltaMin: number;
  /** 接口里有没有覆盖到上周那 7 天；没覆盖就别把「上周 0 分钟」当成事实说出口 */
  hasLastWeek: boolean;
}

const DAY_MS = 86_400_000;

function dayIndex(iso: string): number {
  // day 是 `YYYY-MM-DD`，按 UTC 整天算偏移，跟后端 `date()` 的口径一致
  return Math.floor(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
}

function totalSec(d: DailyStat): number {
  return d.seconds_listening + d.seconds_speaking + d.seconds_shadowing;
}

export function weekCompare(daily: DailyStat[], todayIso: string): WeekCompare {
  const today = dayIndex(todayIso);
  let thisSec = 0;
  let lastSec = 0;
  let thisDays = 0;
  let lastDays = 0;
  let hasLastWeek = false;

  for (const d of daily) {
    const ago = today - dayIndex(d.day);
    if (ago < 0 || ago > 13) continue;
    if (ago <= 6) {
      thisSec += totalSec(d);
      if (totalSec(d) > 0) thisDays += 1;
    } else {
      lastSec += totalSec(d);
      if (totalSec(d) > 0) lastDays += 1;
      hasLastWeek = true;
    }
  }

  const thisMin = Math.round(thisSec / 60);
  const lastMin = Math.round(lastSec / 60);
  return {
    thisMin,
    lastMin,
    thisDays,
    lastDays,
    deltaMin: thisMin - lastMin,
    deltaPct: lastMin > 0 ? Math.round(((thisMin - lastMin) / lastMin) * 100) : null,
    hasLastWeek,
  };
}

/** 一句人话：没有上周基线时不许说「+∞%」。 */
export function weekCompareText(w: WeekCompare): string {
  if (!w.hasLastWeek) return "上周还没有记录，本周开始就有对比了";
  if (w.deltaPct === null) return `上周 ${w.lastMin} 分钟 · 本周 ${w.thisMin} 分钟（+${w.deltaMin} 分钟）`;
  const sign = w.deltaPct >= 0 ? "+" : "";
  return `本周 ${w.thisMin} 分钟 · 上周 ${w.lastMin} 分钟（${sign}${w.deltaPct}%）`;
}
