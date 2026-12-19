/**
 * 评分染色唯一取值处（升级计划 5.3：ScoreBadge 与词级染色必须同源）。
 * 绿=过关、黄=接近、红=未过关；听写的「漏写」用灰虚线，不占用红黄绿。
 * 过关线 70 分来自后端 `pass_threshold`，与这里一致。
 */
export type Tone = "ok" | "near" | "wrong" | "missing";

export const TONE: Record<Tone, { word: string; chip: string; label: string }> = {
  ok: { word: "text-success", chip: "bg-success/15 text-success", label: "写对" },
  near: { word: "bg-warning/20 text-amber-200", chip: "bg-warning/20 text-amber-200", label: "小错" },
  wrong: { word: "bg-danger/20 text-rose-200", chip: "bg-danger/20 text-rose-200", label: "错词" },
  missing: {
    word: "text-ink-2 underline decoration-line-strong decoration-dotted underline-offset-4",
    chip: "bg-white/10 text-ink-2",
    label: "漏写",
  },
};

/** 分数 → 色档：≥85 绿、70–84 黄（刚过线）、<70 红。 */
export function scoreTone(score: number): Tone {
  if (score >= 85) return "ok";
  if (score >= 70) return "near";
  return "wrong";
}

/** 徽章上的文字标签：颜色之外必须还有一层文字（5.6 色弱可读）。 */
export function scoreLabel(score: number): string {
  const tone = scoreTone(score);
  return tone === "ok" ? "优秀" : tone === "near" ? "刚过线" : "待加强";
}
