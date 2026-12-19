import type { Sentence } from "../types";

/** 精听模式互斥（升级计划 3.3）：一次只可能有一种循环/推进行为在跑。 */
export type IntensiveMode = "none" | "loop" | "ab" | "auto";

export interface AbRegion {
  lessonId: number;
  a: number;
  b: number | null;
}

export type IntensiveAction =
  | { kind: "none" }
  | { kind: "seek"; toMs: number; markWatch: boolean }
  | { kind: "park"; atMs: number };

export interface IntensiveInput {
  tMs: number;
  mode: IntensiveMode;
  sentence: Sentence | null;
  /** 只传本课的区段：换课的 A-B 不再生效 */
  ab: AbRegion | null;
  /** 逐句模式下已停过的句子 id，避免同一句反复停 */
  parkedId: number | null;
}

// 边界留一点余量：轮询间隔 120ms，且 seek 精度不保证落在毫秒上
const LOOP_TAIL_MS = 60;
const LOOP_HEAD_MS = 400;
const AB_TAIL_MS = 40;
const AB_HEAD_MS = 400;
const AUTO_TAIL_MS = 200;

/** 纯函数：这一帧要不要跳回去 / 停下来。放出来是为了能离线跑判定表。 */
export function intensiveAction(i: IntensiveInput): {
  action: IntensiveAction;
  parkedId: number | null;
} {
  const { tMs, mode, sentence, ab } = i;

  if (mode === "loop" && sentence) {
    if (tMs >= sentence.end_ms - LOOP_TAIL_MS || tMs < sentence.start_ms - LOOP_HEAD_MS) {
      return { action: { kind: "seek", toMs: sentence.start_ms, markWatch: true }, parkedId: null };
    }
  }

  if (mode === "ab" && ab && ab.b !== null) {
    if (tMs >= ab.b - AB_TAIL_MS || tMs < ab.a - AB_HEAD_MS) {
      return { action: { kind: "seek", toMs: ab.a, markWatch: false }, parkedId: null };
    }
  }

  if (mode === "auto" && sentence) {
    if (tMs < sentence.end_ms - AUTO_TAIL_MS) return { action: { kind: "none" }, parkedId: null };
    if (i.parkedId === sentence.id) return { action: { kind: "none" }, parkedId: i.parkedId };
    return { action: { kind: "park", atMs: sentence.end_ms }, parkedId: sentence.id };
  }

  return { action: { kind: "none" }, parkedId: i.parkedId };
}
