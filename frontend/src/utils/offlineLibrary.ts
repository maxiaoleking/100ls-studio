/** 课时原音离线库（升级计划 3.4）：句子级 WAV 存 Cache Storage，账本存 localStorage。
 *
 * 只放音频与账本，课时/接口数据交给 Service Worker 的只读缓存兜底，避免两处真相。
 * 缓存名不在 sw.js 的 MANAGED_CACHES 名单里，所以 SW 换 schema 不会清掉用户下载的东西。
 */

export const AUDIO_CACHE = "ls100-data-audio";
const RECORD_KEY = "ls100.offline.lessons";

export interface OfflineLesson {
  lessonId: number;
  title: string;
  sentences: number;
  bytes: number;
  at: string;
  /** 缓存键，删除时按这张清单精确回收，不靠猜 */
  keys: string[];
}

export type OfflineIndex = Record<string, OfflineLesson>;

export interface OfflineTotals {
  lessons: number;
  sentences: number;
  bytes: number;
}

export function referenceKey(sentenceId: number): string {
  return `offline/ref/${sentenceId}`;
}

export function readOfflineIndex(): OfflineIndex {
  try {
    const raw = window.localStorage.getItem(RECORD_KEY);
    return raw === null ? {} : (JSON.parse(raw) as OfflineIndex);
  } catch {
    return {};
  }
}

function writeOfflineIndex(index: OfflineIndex) {
  try {
    window.localStorage.setItem(RECORD_KEY, JSON.stringify(index));
  } catch {
    /* 配额满：账本写不进去，缓存里的音频下次进入时按孤儿处理 */
  }
}

export function offlineRecord(lessonId: number): OfflineLesson | null {
  return readOfflineIndex()[String(lessonId)] ?? null;
}

export function offlineTotals(): OfflineTotals {
  const records = Object.values(readOfflineIndex());
  return {
    lessons: records.length,
    sentences: records.reduce((n, r) => n + r.sentences, 0),
    bytes: records.reduce((n, r) => n + r.bytes, 0),
  };
}

async function openCache(): Promise<Cache | null> {
  if (!("caches" in window)) return null;
  return caches.open(AUDIO_CACHE);
}

export async function putReferenceBlob(sentenceId: number, blob: Blob): Promise<void> {
  const cache = await openCache();
  if (!cache) throw new Error("此浏览器不支持 Cache Storage");
  await cache.put(referenceKey(sentenceId), new Response(blob, { headers: { "Content-Type": blob.type } }));
}

export async function takeReferenceBlob(sentenceId: number): Promise<Blob | null> {
  const cache = await openCache();
  if (!cache) return null;
  const hit = await cache.match(referenceKey(sentenceId));
  return hit ? await hit.blob() : null;
}

export async function saveOfflineLesson(record: OfflineLesson): Promise<void> {
  const index = readOfflineIndex();
  index[String(record.lessonId)] = record;
  writeOfflineIndex(index);
}

export async function dropOfflineLesson(lessonId: number): Promise<void> {
  const index = readOfflineIndex();
  const record = index[String(lessonId)];
  if (!record) return;
  const cache = await openCache();
  if (cache) {
    const held = new Set(
      Object.entries(index)
        .filter(([id]) => id !== String(lessonId))
        .flatMap(([, r]) => r.keys)
    );
    // 同一句可能被多个已下载课时引用，只有没人引用了才删
    await Promise.all(record.keys.filter((k) => !held.has(k)).map((k) => cache.delete(k)));
  }
  delete index[String(lessonId)];
  writeOfflineIndex(index);
}

/** 浏览器可能因存储压力清缓存；申请持久化存储，失败也只是回到「可能被清」。 */
export async function requestPersistentStorage(): Promise<boolean> {
  const storage = navigator.storage;
  if (!storage?.persist) return false;
  if (await storage.persisted?.()) return true;
  return storage.persist();
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  if (!navigator.storage?.estimate) return null;
  const { usage = 0, quota = 0 } = await navigator.storage.estimate();
  return { usage, quota };
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const mb = bytes / 1024 / 1024;
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}
