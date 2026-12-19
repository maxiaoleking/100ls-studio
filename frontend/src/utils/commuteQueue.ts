/** 通勤连播的排队逻辑（升级计划 3.4）：纯函数，判定表可离线跑。 */

export type QueueOrigin = "review" | "lesson";

export interface QueueItem {
  sentenceId: number;
  lessonId: number;
  textEn: string;
  textZh?: string | null;
  origin: QueueOrigin;
  /** 句子在时间轴上的长度；复习句拿不到时长按 `FALLBACK_MS` 估 */
  durationMs: number;
}

export interface QueueLessonSource {
  lessonId: number;
  sentences: {
    id: number;
    text_en: string;
    text_zh?: string | null;
    start_ms: number;
    end_ms: number;
  }[];
}

export interface QueueInput {
  /** 到期复习句（只有文本，时长要估） */
  reviews: { sentenceId: number; text: string }[];
  /** 按课时顺序给出的新课句子 */
  lessons: QueueLessonSource[];
  /** 每几条新课句子插一条复习句，默认 3 */
  reviewEvery?: number;
  /** 目标连播时长（毫秒）；省略则不截断 */
  targetMs?: number;
}

export const FALLBACK_SENTENCE_MS = 3000;

function durationOf(startMs: number, endMs: number): number {
  return Math.max(0, endMs - startMs);
}

/** 复习句与新课句去重后同一条只播一次：新课句优先（它有准确时间轴）。 */
export function buildQueue(input: QueueInput): QueueItem[] {
  const every = Math.max(1, input.reviewEvery ?? 3);
  const newItems: QueueItem[] = input.lessons.flatMap((lesson) =>
    lesson.sentences.map((s) => ({
      sentenceId: s.id,
      lessonId: lesson.lessonId,
      textEn: s.text_en,
      textZh: s.text_zh,
      origin: "lesson" as QueueOrigin,
      durationMs: durationOf(s.start_ms, s.end_ms),
    }))
  );
  const mean = newItems.length
    ? newItems.reduce((n, i) => n + i.durationMs, 0) / newItems.length
    : FALLBACK_SENTENCE_MS;
  const reviewItems: QueueItem[] = input.reviews.map((r) => ({
    sentenceId: r.sentenceId,
    lessonId: 0,
    textEn: r.text,
    origin: "review",
    durationMs: Math.round(mean),
  }));

  const seen = new Set<number>();
  const mixed: QueueItem[] = [];
  let r = 0;
  newItems.forEach((item, i) => {
    if (!seen.has(item.sentenceId)) {
      seen.add(item.sentenceId);
      mixed.push(item);
    }
    if ((i + 1) % every === 0 && r < reviewItems.length) {
      const next = reviewItems[r++];
      if (!seen.has(next.sentenceId)) {
        seen.add(next.sentenceId);
        mixed.push(next);
      }
    }
  });
  for (; r < reviewItems.length; r++) {
    const tail = reviewItems[r];
    if (!seen.has(tail.sentenceId)) mixed.push(tail);
  }

  if (input.targetMs == null) return mixed;
  let left = input.targetMs;
  const trimmed: QueueItem[] = [];
  for (const item of mixed) {
    if (left <= 0) break;
    trimmed.push(item);
    left -= item.durationMs;
  }
  return trimmed;
}

export function queueDurationMs(items: QueueItem[]): number {
  return items.reduce((n, i) => n + i.durationMs, 0);
}

export function formatMinutes(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} 分钟`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

/** 队列与进度要能刷新后续上：整条队列连文本一起存，重开页面不用重新拉课时。 */
export interface StoredQueue {
  items: QueueItem[];
  index: number;
  madeAt: string;
}

const QUEUE_KEY = "ls100.commute.queue";

export function storeQueue(queue: QueueItem[], index: number) {
  try {
    if (queue.length === 0) window.localStorage.removeItem(QUEUE_KEY);
    else
      window.localStorage.setItem(
        QUEUE_KEY,
        JSON.stringify({ items: queue, index, madeAt: new Date().toISOString() } satisfies StoredQueue)
      );
  } catch {
    /* 存不下就算了，队列丢了重排一次 */
  }
}

export function readStoredQueue(): StoredQueue | null {
  try {
    const raw = window.localStorage.getItem(QUEUE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredQueue;
    return Array.isArray(parsed?.items) && parsed.items.length > 0 ? parsed : null;
  } catch {
    return null;
  }
}

export function clearStoredQueue() {
  window.localStorage.removeItem(QUEUE_KEY);
}
