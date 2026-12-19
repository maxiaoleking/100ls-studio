import type { ReactNode } from "react";
import { Link } from "react-router-dom";

/**
 * 统一空状态模板（升级计划 5.3）：插画区 + 一句解释 + 一个主行动按钮。
 * 空状态必须告诉用户「下一步做什么」，而不是「暂无数据」。
 */
export default function EmptyState({
  icon,
  title,
  hint,
  actionLabel,
  to,
  onClick,
  secondary,
  children,
  compact = false,
}: {
  icon: string;
  title: string;
  hint: ReactNode;
  actionLabel?: string;
  to?: string;
  onClick?: () => void;
  secondary?: ReactNode;
  children?: ReactNode;
  /** 方案 A：紧凑版（今日页空状态用）—— soft 底 + 大标题 + 收紧内边距，不再让空卡吃掉首屏 */
  compact?: boolean;
}) {
  return (
    <div className={`card flex flex-col items-center text-center ${compact ? "bg-primary-soft p-6" : "p-10"}`}>
      <div className={`grid place-items-center rounded-card bg-primary-soft ${compact ? "mb-3 h-12 w-12 bg-canvas-surface text-2xl" : "mb-4 h-16 w-16 text-3xl"}`}>
        <span aria-hidden="true">{icon}</span>
      </div>
      <p className={`${compact ? "text-xl" : "text-lg"} font-bold text-ink-hi`}>{title}</p>
      <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-ink-2">{hint}</p>
      {children}
      {actionLabel && to && (
        <Link to={to} className={`btn-primary ${compact ? "mt-4" : "mt-6"}`}>
          {actionLabel} →
        </Link>
      )}
      {actionLabel && onClick && !to && (
        <button type="button" className={`btn-primary ${compact ? "mt-4" : "mt-6"}`} onClick={onClick}>
          {actionLabel} →
        </button>
      )}
      {secondary && <div className="mt-3">{secondary}</div>}
    </div>
  );
}
