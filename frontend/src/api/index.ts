import { api, downloadAuthedFile, fetchReferenceBlob } from "./client";
import {
  AUDIO_CACHE,
  dropOfflineLesson,
  putReferenceBlob,
  referenceKey,
  saveOfflineLesson,
  type OfflineLesson,
} from "../utils/offlineLibrary";
import type {
  Abilities,
  Activity,
  Badges,
  Course,
  DailyStat,
  DictHit,
  DictationLesson,
  KnowledgeCounts,
  LearningGoal,
  League,
  LessonDetail,
  Level,
  OnboardingResult,
  OnboardingStart,
  Phrase,
  Recording,
  ReviewForecast,
  ReviewItem,
  ReviewQuality,
  SentencePattern,
  ShadowScore,
  NorthStar,
  Summary,
  Today,
  TokenOut,
  Vocabulary,
} from "../types";

// ---------- auth ----------
export function login(username: string, password: string) {
  return api<TokenOut>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password }),
  });
}

export function register(username: string, password: string, displayName?: string) {
  return api<TokenOut>("/auth/register", {
    method: "POST",
    body: JSON.stringify({
      username,
      password,
      ...(displayName?.trim() ? { display_name: displayName.trim() } : {}),
    }),
  });
}

// ---------- content ----------
export function getLevels() {
  return api<Level[]>("/levels");
}

export function getCourse(id: number) {
  return api<Course>(`/courses/${id}`);
}

export function getLesson(id: number) {
  return api<LessonDetail>(`/lessons/${id}`);
}

// ---------- progress ----------
export function reportLessonProgress(
  lesson_id: number,
  opts: { state?: string; position_ms?: number } = {}
) {
  return api<void>("/progress/lesson", {
    method: "POST",
    body: JSON.stringify({ lesson_id, ...opts }),
  });
}

export function reportSentenceProgress(params: {
  sentence_id: number;
  lesson_id?: number;
  activity: Activity;
  duration_ms: number;
  score?: number;
}) {
  return api<void>("/progress/sentence", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

/** Store a browser-scored shadowing attempt; the backend applies the pass gate. */
export function submitShadowingScore(params: {
  sentence_id: number;
  lesson_id?: number;
  recording_id?: number;
  total: number;
  coverage: number;
  timing: number;
  pause: number;
  pron: number;
  rate_ratio: number;
  ref_duration_ms: number;
  user_duration_ms: number;
  issues: { kind: string; startMs: number; endMs: number; text: string }[];
  engine?: string;
}) {
  return api<ShadowScore>("/progress/shadowing-score", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

/** Move past a sentence the pass gate would otherwise hold on: counted, not passed. */
export function skipSentence(sentence_id: number, lesson_id?: number) {
  return api<void>("/progress/skip", {
    method: "POST",
    body: JSON.stringify({ sentence_id, ...(lesson_id != null ? { lesson_id } : {}) }),
  });
}

// ---------- gamification ----------
export function getToday() {
  return api<Today>("/gamify/today");
}

export function redeemFreezeCard() {
  return api<Today>("/gamify/freeze/redeem", { method: "POST" });
}

/** 徽章墙。GET 本身会顺带同步：新达成的徽章在这一次返回 newly_unlocked。 */
export function getBadges() {
  return api<Badges>("/badges");
}

/** 周联赛。GET 本身就是结算：进来一次就把已结束的周补结算掉（升级计划 4.1）。 */
export function getLeague() {
  return api<League>("/league");
}

// ---------- recordings ----------
export function uploadRecording(params: {
  blob: Blob;
  sentence_id?: number;
  lesson_id?: number;
  activity: Activity;
  duration_ms: number;
}) {
  const fd = new FormData();
  const ext = params.blob.type.includes("mp4") ? "mp4" : "webm";
  fd.append("file", params.blob, `recording.${ext}`);
  if (params.sentence_id != null) fd.append("sentence_id", String(params.sentence_id));
  if (params.lesson_id != null) fd.append("lesson_id", String(params.lesson_id));
  fd.append("activity", params.activity);
  fd.append("duration_ms", String(Math.round(params.duration_ms)));
  return api<Recording>("/recordings", { method: "POST", body: fd });
}

export function getRecordings(sentenceId: number, limit = 20) {
  return api<Recording[]>(`/recordings?sentence_id=${sentenceId}&limit=${limit}`);
}

// ---------- review ----------
export function getReviewQueue() {
  return api<ReviewItem[]>("/review/queue");
}

export function getReviewUpcoming(limit = 10) {
  return api<ReviewItem[]>(`/review/upcoming?limit=${limit}`);
}

export function getReviewForecast() {
  return api<ReviewForecast>("/review/forecast");
}

export function addReviewItem(item_type: string, item_id: number) {
  return api<ReviewItem>("/review/add", {
    method: "POST",
    body: JSON.stringify({ item_type, item_id }),
  });
}

export function doneReviewItem(id: number, quality: ReviewQuality) {
  return api<ReviewItem>(`/review/${id}/done`, {
    method: "POST",
    body: JSON.stringify({ quality }),
  });
}

export function removeReviewItem(item_type: string, item_id: number) {
  return api<void>("/review/remove", {
    method: "POST",
    body: JSON.stringify({ item_type, item_id }),
  });
}

// ---------- knowledge: vocabulary ----------
export function getKnowledgeCounts() {
  return api<KnowledgeCounts>("/knowledge/counts");
}

/** Offline dictionary lookup backed by the bundled ECDICT asset. */
export function lookupDictionary(q: string) {
  return api<DictHit>(`/knowledge/dictionary?q=${encodeURIComponent(q)}`);
}

export function getVocabulary(q = "") {
  return api<Vocabulary[]>(`/knowledge/vocabulary${q ? `?q=${encodeURIComponent(q)}` : ""}`);
}

export function createVocabulary(body: {
  word: string;
  phonetic?: string;
  meaning_zh?: string;
  example?: string;
  lesson_id?: number | null;
  sentence_id?: number | null;
  timestamp_sec?: number;
  auto_review?: boolean;
}) {
  return api<Vocabulary>("/knowledge/vocabulary", { method: "POST", body: JSON.stringify(body) });
}

export function updateVocabulary(
  id: number,
  body: { word?: string; phonetic?: string; meaning_zh?: string; example?: string }
) {
  return api<Vocabulary>(`/knowledge/vocabulary/${id}`, { method: "PATCH", body: JSON.stringify(body) });
}

export function deleteVocabulary(id: number) {
  return api<void>(`/knowledge/vocabulary/${id}`, { method: "DELETE" });
}

// ---------- knowledge: phrases ----------
export function getPhrases(q = "") {
  return api<Phrase[]>(`/knowledge/phrases${q ? `?q=${encodeURIComponent(q)}` : ""}`);
}

export function createPhrase(body: {
  text: string;
  meaning_zh?: string;
  example?: string;
  lesson_id?: number | null;
  sentence_id?: number | null;
  timestamp_sec?: number;
}) {
  return api<Phrase>("/knowledge/phrases", { method: "POST", body: JSON.stringify(body) });
}

export function updatePhrase(
  id: number,
  body: { text?: string; meaning_zh?: string; example?: string }
) {
  return api<Phrase>(`/knowledge/phrases/${id}`, { method: "PATCH", body: JSON.stringify(body) });
}

export function deletePhrase(id: number) {
  return api<void>(`/knowledge/phrases/${id}`, { method: "DELETE" });
}

// ---------- knowledge: sentence patterns ----------
export function getPatterns(q = "") {
  return api<SentencePattern[]>(`/knowledge/patterns${q ? `?q=${encodeURIComponent(q)}` : ""}`);
}

export function createPattern(body: { pattern: string; examples?: string[]; meaning_zh?: string }) {
  return api<SentencePattern>("/knowledge/patterns", { method: "POST", body: JSON.stringify(body) });
}

export function updatePattern(
  id: number,
  body: { pattern?: string; examples?: string[]; meaning_zh?: string }
) {
  return api<SentencePattern>(`/knowledge/patterns/${id}`, { method: "PATCH", body: JSON.stringify(body) });
}

export function deletePattern(id: number) {
  return api<void>(`/knowledge/patterns/${id}`, { method: "DELETE" });
}

// ---------- statistics ----------
export function getSummary() {
  return api<Summary>("/statistics/summary");
}

export function getNorthStar() {
  return api<NorthStar>("/statistics/north-star");
}

export function updateGoal(daily_goal_minutes: number) {
  return api<Summary>("/statistics/goal", {
    method: "PATCH",
    body: JSON.stringify({ daily_goal_minutes }),
  });
}

export function getDaily(days = 30) {
  return api<DailyStat[]>(`/statistics/daily?days=${days}`);
}

/** 每课听写正确率，成长页用（升级计划 2.4）。 */
export function getDictationByLesson() {
  return api<DictationLesson[]>("/statistics/dictation-by-lesson");
}

/** 四维能力 + 弱项 + 本周进步句，成长页用（升级计划 2.6）。 */
export function getAbilities() {
  return api<Abilities>("/statistics/abilities");
}

// ---------- onboarding ----------
export function getOnboardingStart(goal: LearningGoal) {
  return api<OnboardingStart>(`/onboarding/start?goal=${goal}`);
}
export function finishOnboarding(body: {
  goal: LearningGoal;
  avg_score?: number | null;
  level_id?: number | null;
}) {
  return api<OnboardingResult>("/onboarding/finish", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

// ---------- 离线库（升级计划 3.4）----------

export interface OfflineProgress {
  done: number;
  total: number;
  bytes: number;
}

/** 取消令牌：调用方把 `.cancelled` 置 true，下载会回收已拉的音频并返回 null。 */
export interface CancelToken {
  cancelled: boolean;
}

/**
 * 整课预下载 = 每一句的原音 WAV 进离线库（不含视频画面：一部电影单课时就 1GB，
 * 手机上装不下，而断网要练的恰恰是听与跟读）。首拉会让服务端逐句跑 ffmpeg 切窗，
 * 所以开三路并发并实时回报进度。
 */
export async function downloadLessonOffline(
  lessonId: number,
  onProgress?: (p: OfflineProgress) => void,
  cancel?: CancelToken
): Promise<OfflineLesson | null> {
  const detail = await getLesson(lessonId);
  const sentences = detail.sentences;
  const token: CancelToken = cancel ?? { cancelled: false };
  const keys: string[] = [];
  let bytes = 0;
  let cursor = 0;
  let failure: unknown = null;

  const worker = async () => {
    for (;;) {
      if (token.cancelled || failure) return;
      const i = cursor++;
      if (i >= sentences.length) return;
      let blob: Blob;
      try {
        blob = await fetchReferenceBlob(sentences[i].id, true);
        await putReferenceBlob(sentences[i].id, blob);
      } catch (error) {
        failure = error;
        return;
      }
      keys.push(referenceKey(sentences[i].id));
      bytes += blob.size;
      onProgress?.({ done: keys.length, total: sentences.length, bytes });
    }
  };

  await Promise.all([worker(), worker(), worker()]);
  const cache = await caches.open(AUDIO_CACHE);
  if (failure || token.cancelled) {
    // 半途而废就不留孤儿音频：要么整课可离线，要么干脆没有
    await Promise.all(keys.map((k) => cache.delete(k)));
    if (failure) throw failure;
    return null;
  }
  const record: OfflineLesson = {
    lessonId,
    title: detail.title,
    sentences: keys.length,
    bytes,
    at: new Date().toISOString(),
    keys,
  };
  await saveOfflineLesson(record);
  return record;
}

export async function removeOfflineLesson(lessonId: number) {
  await dropOfflineLesson(lessonId);
}

/** 升级计划 4.4：`anki` 是带 `#columns:` 元数据的 TSV，Anki 2.1.55+ 直接认字段。 */
export async function exportVocabulary(format: "csv" | "anki"): Promise<string> {
  return downloadAuthedFile(`/export/vocabulary?format=${format}`);
}

export async function exportAllData(): Promise<string> {
  return downloadAuthedFile("/export/data");
}

export function explainWithAi(body: {
  text: string;
  mode: "grammar" | "tech_context";
  context?: string;
}) {
  return api<{ configured: boolean; mode: string; explanation: string }>("/ai/explain", {
    method: "POST",
    body: JSON.stringify(body),
  });
}
