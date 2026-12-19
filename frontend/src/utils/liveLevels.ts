/** 实时波形缓冲区：每帧把当前电平塞进队尾，超过格数就挤掉最左边那一帧。 */
export const LIVE_TICK_MS = 80;

export function pushLevel(prev: number[], bars: number, level: number): number[] {
  const v = Math.max(0, Math.min(1, level));
  const next = prev.length >= bars ? prev.slice(prev.length - bars + 1) : prev.slice();
  next.push(v);
  return next;
}
