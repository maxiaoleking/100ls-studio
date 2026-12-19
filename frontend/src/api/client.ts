import { getToken, logoutAndRedirect } from "../store/auth";
import { takeReferenceBlob } from "../utils/offlineLibrary";

export const API_BASE = "/api/v1";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** status 0 = 压根没连上服务器（离线），和 4xx/5xx 区别开，UI 才能说「离线中」。 */
export function isOfflineError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 0;
}

async function extractError(res: Response): Promise<string> {
  try {
    const data = await res.json();
    if (typeof data?.detail === "string") return data.detail;
    if (Array.isArray(data?.detail)) {
      return data.detail.map((d: { msg?: string }) => d.msg ?? "").join("; ");
    }
    return JSON.stringify(data);
  } catch {
    return res.statusText || `HTTP ${res.status}`;
  }
}

interface RequestOptions extends Omit<RequestInit, "body"> {
  body?: BodyInit | null;
  /** skip JSON parsing (e.g. 204 responses) */
  raw?: boolean;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { body, raw, headers, ...rest } = options;
  const token = getToken();
  const finalHeaders = new Headers(headers);
  if (token) finalHeaders.set("Authorization", `Bearer ${token}`);
  if (body instanceof FormData) {
    // browser sets multipart boundary automatically
  } else if (body && !finalHeaders.has("Content-Type")) {
    finalHeaders.set("Content-Type", "application/json");
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { ...rest, body, headers: finalHeaders });
  } catch {
    // 离线：进度类上报先记账，回到网络再补交，别让通勤路上听的课全丢
    if (queueable((rest.method ?? "GET").toUpperCase(), path, body)) {
      enqueue({ path, body });
      return undefined as T;
    }
    throw new ApiError(0, "连不上服务器（离线中）");
  }
  if (outboxDirty) void flushOutbox();

  if (res.status === 401 && !path.startsWith("/auth/")) {
    logoutAndRedirect();
    throw new ApiError(401, "登录已过期，请重新登录");
  }
  if (!res.ok) {
    throw new ApiError(res.status, await extractError(res));
  }
  if (res.status === 204 || raw) return undefined as T;
  return (await res.json()) as T;
}

// ---------- 离线上报队列 ----------

const OUTBOX_KEY = "ls100.outbox";
const OUTBOX_LIMIT = 200;
/** 只收「点了就忘」的幂等计数上报：调用方不读返回值，离线吞掉不影响界面正确性。 */
const QUEUEABLE = ["/progress/sentence", "/progress/lesson", "/progress/skip"];

interface PendingPost {
  path: string;
  body: string;
}

let outboxDirty = false;
let flushing = false;

function queueable(method: string, path: string, body: unknown): body is string {
  return method === "POST" && typeof body === "string" && QUEUEABLE.some((p) => path.startsWith(p));
}

function readOutbox(): PendingPost[] {
  try {
    const raw = window.localStorage.getItem(OUTBOX_KEY);
    return raw === null ? [] : (JSON.parse(raw) as PendingPost[]);
  } catch {
    return [];
  }
}

function writeOutbox(items: PendingPost[]) {
  outboxDirty = items.length > 0;
  try {
    if (items.length === 0) window.localStorage.removeItem(OUTBOX_KEY);
    else window.localStorage.setItem(OUTBOX_KEY, JSON.stringify(items));
  } catch {
    /* 存不下就放弃补交，别把主流程拖坏 */
  }
}

function enqueue(item: PendingPost) {
  const queue = readOutbox();
  queue.push(item);
  writeOutbox(queue.slice(-OUTBOX_LIMIT));
}

export function pendingReports(): number {
  if (!outboxDirty) return 0;
  return readOutbox().length;
}

/** 回网上后按原顺序补交；服务端故障留到下轮，4xx 说明这条数据不收就丢掉。 */
export async function flushOutbox(): Promise<number> {
  const token = getToken();
  if (!token || flushing) return 0;
  flushing = true;
  let sent = 0;
  try {
    const queue = readOutbox();
    const later: PendingPost[] = [];
    for (let i = 0; i < queue.length; i++) {
      try {
        const res = await fetch(`${API_BASE}${queue[i].path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: queue[i].body,
        });
        if (res.ok) sent += 1;
        else if (res.status >= 500) later.push(queue[i]);
      } catch {
        // 还是连不上：把这条和它后面的原样留下，顺序不能乱
        later.push(...queue.slice(i));
        break;
      }
    }
    writeOutbox(later);
  } finally {
    flushing = false;
  }
  return sent;
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => void flushOutbox());
}

/** 带登录态下载文件：`<a href>` 不会带 Authorization 头，只能 fetch 成 blob 再点。 */
export async function downloadAuthedFile(path: string): Promise<string> {
  const token = getToken();
  const res = await fetch(`${API_BASE}${path}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  if (res.status === 401) {
    logoutAndRedirect();
    throw new ApiError(401, "登录已过期，请重新登录");
  }
  if (!res.ok) throw new ApiError(res.status, await extractError(res));
  const disposition = res.headers.get("Content-Disposition") ?? "";
  const match = /filename="?([^";]+)"?/.exec(disposition);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = match?.[1] ?? "download";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // 立刻 revoke 会让部分浏览器来不及取数据
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  return a.download;
}

/** Fetch a recording stream with Authorization header and return a playable blob URL. */
export async function fetchRecordingBlobUrl(recordingId: number): Promise<string> {
  const token = getToken();
  const res = await fetch(`${API_BASE}/recordings/${recordingId}/stream`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  if (res.status === 401) {
    logoutAndRedirect();
    throw new ApiError(401, "登录已过期");
  }
  if (!res.ok) throw new ApiError(res.status, await extractError(res));
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

/** Fetch the original-video frame for a knowledge item as a playable blob URL. */
export async function fetchFrameBlobUrl(kind: "vocabulary" | "phrase", id: number): Promise<string> {
  const token = getToken();
  const res = await fetch(`${API_BASE}/knowledge/${kind}/${id}/frame`, {
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  if (res.status === 401) {
    logoutAndRedirect();
    throw new ApiError(401, "登录已过期");
  }
  if (!res.ok) throw new ApiError(res.status, await extractError(res));
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

/** 课时封面帧：后端用 ffmpeg 现取现缓存，前端只能带 JWT 取，所以和录音一样走 blob。 */
export async function fetchLessonCoverBlobUrl(lessonId: number, posMs = 0): Promise<string> {
  const token = getToken();
  const res = await fetch(
    `${API_BASE}/lessons/${lessonId}/cover${posMs > 0 ? `?pos_ms=${posMs}` : ""}`,
    { headers: token ? { Authorization: `Bearer ${token}` } : undefined }
  );
  if (res.status === 401) {
    logoutAndRedirect();
    throw new ApiError(401, "登录已过期");
  }
  if (!res.ok) throw new ApiError(res.status, await extractError(res));
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

/** Fetch a sentence's reference audio (mono 16k WAV) as { url, blob } for scoring. */
export async function fetchSentenceReference(sentenceId: number): Promise<{ url: string; blob: Blob }> {
  const blob = await fetchReferenceBlob(sentenceId);
  return { url: URL.createObjectURL(blob), blob };
}

/** 原音取用顺序：离线库 → 网络。`fresh` 给预下载用，跳过缓存真正回源。 */
export async function fetchReferenceBlob(sentenceId: number, fresh = false): Promise<Blob> {
  if (!fresh) {
    const cached = await takeReferenceBlob(sentenceId);
    if (cached) return cached;
  }
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/sentences/${sentenceId}/reference`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
  } catch {
    throw new ApiError(0, "连不上服务器（离线中）");
  }
  if (res.status === 401) {
    logoutAndRedirect();
    throw new ApiError(401, "登录已过期");
  }
  if (!res.ok) throw new ApiError(res.status, await extractError(res));
  return await res.blob();
}
