import { useState } from "react";
import { motionReduced, setMotionReduced } from "../utils/motion";

/**
 * 「减少动效」开关（升级计划 5.4：每种动效都必须可跳过/可关）。
 * 写进 localStorage 后由 `html[data-motion]` 一刀切停用动画，
 * 数字滚动则直接给终值 —— 关掉不是「快一点」，是「没有中间态」。
 */
export default function MotionToggle({ compact = false }: { compact?: boolean }) {
  const [reduced, setReduced] = useState(() => motionReduced());

  return (
    <button
      type="button"
      aria-label="减少动效"
      aria-pressed={reduced}
      title="关掉星星点亮、对勾描边、火焰与数字滚动"
      className={
        compact
          ? `min-h-10 max-lg:min-h-12 rounded-lg border border-ink-1/15 px-2.5 py-1.5 text-xs transition hover:bg-ink-1/5 ${
              reduced ? "text-glow-soft" : "text-ink-2"
            }`
          : "flex min-h-10 w-full items-center justify-between rounded-lg border border-ink-1/15 px-3 py-1.5 text-xs text-ink-2 transition hover:bg-ink-1/5 hover:text-ink-1 max-lg:min-h-12"
      }
      onClick={() => {
        const next = !reduced;
        setMotionReduced(next);
        setReduced(next);
      }}
    >
      {compact ? (
        reduced ? "动效 关" : "动效 开"
      ) : (
        <>
          <span>减少动效</span>
          <span className={reduced ? "text-glow-soft" : "text-ink-2"}>{reduced ? "已开启" : "已关闭"}</span>
        </>
      )}
    </button>
  );
}
