import { useId, type ReactNode } from "react";

/**
 * 进度环（升级计划 5.3）：今日页 120px、卡片内 48px 两档，动画 600ms 缓动。
 * 环心放要紧的话（还差多少），放不下就只给百分比 —— 宁可少写也不截断。
 */
export default function ProgressRing({
  value,
  total,
  label,
  size = 48,
  stroke = 7,
  center,
}: {
  value: number;
  total: number;
  label?: string;
  size?: number;
  stroke?: number;
  center?: ReactNode;
}) {
  const grad = useId();
  const pct = total > 0 ? Math.min(1, Math.max(0, value / total)) : 0;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const mid = size / 2;
  return (
    <div className="flex flex-col items-center gap-1">
      <div
        className="relative grid place-items-center"
        style={{ width: size, height: size }}
        role="img"
        aria-label={`${label ?? "进度"} ${Math.round(pct * 100)}%`}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          <circle
            cx={mid}
            cy={mid}
            r={r}
            fill="none"
            style={{ stroke: "var(--color-line)" }}
            strokeWidth={stroke}
          />
          <circle
            cx={mid}
            cy={mid}
            r={r}
            fill="none"
            stroke={`url(#${grad})`}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${pct * c} ${c}`}
            transform={`rotate(-90 ${mid} ${mid})`}
            className="ring-arc"
          />
          <defs>
            <linearGradient id={grad} x1="0" y1="0" x2="1" y2="1">
              {/* 画布渐变认不了 var()，用 style 走 CSS 属性才能吃到令牌 */}
              <stop offset="0%" style={{ stopColor: "var(--color-primary)" }} />
              <stop offset="100%" style={{ stopColor: "var(--color-success)" }} />
            </linearGradient>
          </defs>
        </svg>
        <div className="absolute inset-0 grid place-items-center text-center leading-tight">
          {center ?? (
            <span className="font-black tabular-nums text-ink-hi" style={{ fontSize: size * 0.22 }}>
              {Math.round(pct * 100)}%
            </span>
          )}
        </div>
      </div>
      {label && <span className="text-xs text-ink-2">{label}</span>}
    </div>
  );
}
