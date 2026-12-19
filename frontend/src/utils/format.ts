export function fmtMs(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function fmtSeconds(sec: number): string {
  if (sec < 60) return `${Math.round(sec)}秒`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}分${sec % 60 ? ` ${sec % 60}秒` : ""}`;
  const h = Math.floor(m / 60);
  return `${h}小时${m % 60 ? ` ${m % 60}分` : ""}`;
}

export function fmtMinutes(sec: number): string {
  const m = sec / 60;
  if (m < 10) return `${m.toFixed(1)} 分钟`;
  return `${Math.round(m)} 分钟`;
}

/** 素材总时长（预计要吃多久），一小时以上用小数小时，避免「200 分钟」这种没法读的数。 */
export function fmtDurationMs(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 60) return `${min} 分钟`;
  return `${(min / 60).toFixed(1)} 小时`;
}

export function fmtDate(day: string): string {
  // day is "YYYY-MM-DD"
  const parts = day.split("-");
  if (parts.length === 3) return `${Number(parts[1])}/${Number(parts[2])}`;
  return day;
}

export function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const diff = Date.now() - then;
  const mins = Math.floor(Math.abs(diff) / 60000);
  // FSRS 会把卡片排到未来，复习页需要读得懂的"多久以后"
  if (diff < 0) {
    if (mins < 60) return `${Math.max(mins, 1)} 分钟后`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} 小时后`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days} 天后`;
    return new Date(iso).toLocaleDateString();
  }
  if (mins < 1) return "刚刚";
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return new Date(iso).toLocaleDateString();
}

export const STATE_LABEL: Record<string, string> = {
  new: "未开始",
  learning: "学习中",
  completed: "已完成",
};

export const STATE_COLOR: Record<string, string> = {
  new: "bg-slate-500/20 text-slate-400",
  learning: "bg-amber2/15 text-amber2",
  completed: "bg-mint/15 text-mint",
};
