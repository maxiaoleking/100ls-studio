import { scoreLabel, scoreTone, TONE } from "../utils/tone";
import { useCountUp } from "../hooks/useCountUp";

/**
 * 分数徽章（升级计划 5.3）：数字 + 红黄绿底色，色档与词级染色同一个 `scoreTone`。
 * 颜色之外再给一层文字（`caption` 或 aria-label），色弱用户也能读出好坏。
 */
export default function ScoreBadge({
  score,
  max = 100,
  size = "md",
  caption,
  suffix = "",
}: {
  score: number;
  max?: number;
  size?: "sm" | "md" | "lg";
  caption?: string;
  suffix?: string;
}) {
  const tone = scoreTone((score / max) * 100);
  const shown = Math.round(useCountUp(score));
  const cls =
    size === "lg"
      ? "text-2xl px-3.5 py-1.5"
      : size === "sm"
        ? "text-[11px] px-2 py-0.5"
        : "text-sm px-2.5 py-1";
  const label = caption ?? `${Math.round(score)}${suffix || " 分"} · ${scoreLabel((score / max) * 100)}`;
  return (
    <span
      className={`chip tabular-nums font-black ${TONE[tone].chip} ${cls}`}
      aria-label={label}
      title={label}
    >
      {shown}
      {suffix}
    </span>
  );
}
