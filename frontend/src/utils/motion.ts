/**
 * 动效规范（升级计划 5.4）的唯一取值处。
 * 两条硬约束：常规过渡 200–300ms、缓动统一 cubic-bezier(.2,.7,.3,1)；
 * 数字滚动（分数 / XP）≤600ms 且**必须可关** —— 用户开关落在 `localStorage`，
 * 系统 `prefers-reduced-motion` 是它的默认值，不是唯一入口。
 */

export const MOTION_KEY = "ls100.motion.reduced";
/** 数字滚动的上限（5.4：超过 400ms 只允许庆祝类，数值进度给到 600ms 封顶） */
export const COUNT_MS = 600;

/** 与 tokens.css 的 --ease-standard 同一条曲线。 */
const BEZIER: [number, number, number, number] = [0.2, 0.7, 0.3, 1];

function bezierAxis(t: number, a: number, b: number) {
  const inv = 1 - t;
  return 3 * inv * inv * t * a + 3 * inv * t * t * b + t * t * t;
}

/**
 * 给定时间进度 x∈[0,1] 求动效进度 y。CSS 的 cubic-bezier 是「x 求 t 再求 y」，
 * 这里用二分把 t 反解出来 —— 精度 1e-4 足够肉眼，且不需要牛顿迭代的导数特例。
 */
export function easeStandard(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const [x1, y1, x2, y2] = BEZIER;
  let lo = 0;
  let hi = 1;
  let t = x;
  for (let i = 0; i < 24; i++) {
    t = (lo + hi) / 2;
    if (bezierAxis(t, x1, x2) < x) lo = t;
    else hi = t;
  }
  return bezierAxis(t, y1, y2);
}

/**
 * 数字滚动的取值：t 为已播时间（ms）。reduced 时直接给终值 ——
 * 「可关」必须是拿不到中间态，而不是关得快一点。
 */
export function countUpValue(from: number, to: number, elapsedMs: number, reduced = false): number {
  if (reduced || elapsedMs >= COUNT_MS) return to;
  if (elapsedMs <= 0) return from;
  return from + (to - from) * easeStandard(elapsedMs / COUNT_MS);
}

export function motionReduced(): boolean {
  if (typeof window === "undefined") return false;
  const stored = window.localStorage.getItem(MOTION_KEY);
  if (stored !== null) return stored === "1";
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** 把开关状态写成 html[data-motion]，CSS 侧一刀切关掉 animation/transition。 */
export function applyMotionPref(): boolean {
  const off = motionReduced();
  document.documentElement.dataset.motion = off ? "off" : "on";
  return off;
}

export function setMotionReduced(on: boolean) {
  window.localStorage.setItem(MOTION_KEY, on ? "1" : "0");
  applyMotionPref();
}
