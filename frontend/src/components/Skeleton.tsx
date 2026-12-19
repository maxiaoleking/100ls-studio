/**
 * 加载骨架（升级计划 5.3）：超过 300ms 的请求先出骨架，且高度要和真实内容一致，
 * 否则数据到位那一刻整页会跳。rows 变体给文字行，chart 变体给一根根柱子。
 */
export default function Skeleton({
  rows = 3,
  height = 16,
  variant = "rows",
  className = "",
}: {
  rows?: number;
  height?: number;
  variant?: "rows" | "chart";
  className?: string;
}) {
  if (variant === "chart") {
    return (
      <div className={`flex h-full items-end gap-1.5 ${className}`} aria-hidden="true">
        {CHART_BARS.slice(0, rows).map((h, i) => (
          <div key={i} className="skel flex-1 rounded-t" style={{ height: `${h}%` }} />
        ))}
      </div>
    );
  }
  return (
    <div className={`space-y-2 ${className}`} aria-hidden="true">
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          className="skel rounded"
          // 末行缩短，避免一整块等宽灰条看着像渲染坏了
          style={{ height, width: i === rows - 1 && rows > 1 ? "62%" : "100%" }}
        />
      ))}
    </div>
  );
}

/** 固定柱子高度表：写死而不是随机，骨架才不会每次渲染都抖 */
const CHART_BARS = [40, 62, 35, 78, 55, 30, 68, 48, 82, 60, 38, 72];
