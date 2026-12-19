import type { LessonDetail, Media } from "../types";

/** The primary video media: kind=video with a subtitle track, else any video. */
export function pickVideoMedia(lesson: LessonDetail): Media | undefined {
  return (
    lesson.media.find((m) => m.kind === "video" && m.subtitle_format) ??
    lesson.media.find((m) => m.kind === "video")
  );
}

/** The companion audio media (kind=audio). */
export function pickAudioMedia(lesson: LessonDetail): Media | undefined {
  return lesson.media.find((m) => m.kind === "audio");
}

/** The url the browser should actually play: remuxed playback file when present. */
export function playUrl(m: Media): string {
  return m.playback_url || m.url;
}

/** Best playable url for a lesson regardless of mode. */
export function pickAnyMediaUrl(lesson: LessonDetail): string | null {
  const v = pickVideoMedia(lesson);
  const a = pickAudioMedia(lesson);
  return (a && playUrl(a)) || (v && playUrl(v)) || null;
}

/** Find index of the sentence containing timeMs. Returns -1 when in a gap. */
export function sentenceIndexAt(
  sentences: { start_ms: number; end_ms: number }[],
  timeMs: number
): number {
  // binary search over sorted sentences
  let lo = 0;
  let hi = sentences.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = sentences[mid];
    if (timeMs < s.start_ms) hi = mid - 1;
    else if (timeMs >= s.end_ms) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** Nearest sentence index at or after timeMs (for "current sentence" in gaps). */
export function nearestSentenceIndex(
  sentences: { start_ms: number; end_ms: number }[],
  timeMs: number
): number {
  if (sentences.length === 0) return -1;
  const idx = sentenceIndexAt(sentences, timeMs);
  if (idx >= 0) return idx;
  // in a gap: pick the upcoming sentence if close, else the previous one
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < sentences.length; i++) {
    const d = Math.min(
      Math.abs(sentences[i].start_ms - timeMs),
      Math.abs(sentences[i].end_ms - timeMs)
    );
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}
