import { useEffect, useRef, useState } from "react";
import { COUNT_MS, countUpValue, motionReduced } from "../utils/motion";

/**
 * 数字滚动计数（升级计划 5.4：分数与 XP 变化用滚动，不直接跳变）。
 * 首次挂载从 `mountFrom`（默认 0）滚到目标值 —— 刚出分的分数就该从 0 涨上去；
 * 之后目标值不变时不重播，所以列表里多个徽章不会互相带动画。
 */
export function useCountUp(target: number, mountFrom = 0): number {
  const reduced = motionReduced();
  const start = reduced ? target : mountFrom;
  const [shown, setShown] = useState(start);
  const fromRef = useRef(start);

  useEffect(() => {
    if (motionReduced() || fromRef.current === target) {
      fromRef.current = target;
      setShown(target);
      return;
    }
    const from = fromRef.current;
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const next = countUpValue(from, target, now - start);
      setShown(next);
      if (now - start < COUNT_MS) raf = requestAnimationFrame(tick);
      else {
        fromRef.current = target;
        setShown(target);
      }
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      fromRef.current = target;
    };
  }, [target]);

  return shown;
}
