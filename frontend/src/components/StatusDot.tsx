/** Sentence state dot: 灰 未学 / 黄 学过未过关 / 绿 已过关. */
export type SentenceState = "passed" | "touched" | "new";

const STYLE: Record<SentenceState, { color: string; label: string }> = {
  passed: { color: "bg-mint", label: "已过关" },
  touched: { color: "bg-amber2", label: "学过未过关" },
  new: { color: "bg-ink-1/15", label: "未学" },
};

export default function StatusDot({ state }: { state: SentenceState }) {
  const s = STYLE[state];
  return <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${s.color}`} title={s.label} />;
}
