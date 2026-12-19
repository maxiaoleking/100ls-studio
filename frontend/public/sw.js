/* 100LS Service Worker（升级计划 3.4）
 *
 * 分工：SW 只负责「应用外壳 + 接口兜底」；课时原音的离线库由页面自己写进
 * `ls100-data-audio`（不在 MANAGED_CACHES 名单里，所以这里的版本清理扫不到用户下载的内容）。
 * 断网时：导航回落到缓存的 index.html，/api/v1 GET 回落到该用户上次的响应。
 */

const SCHEMA = "1";
const SHELL = `ls100-shell-${SCHEMA}`;
const SHELL_ASSETS = `ls100-asset-${SCHEMA}`;
const API = `ls100-api-`;
/** 只有这几个前缀归 SW 管；用户下载的课时原音（ls100-data-audio）绝不能被版本清理扫掉。 */
const MANAGED_CACHES = ["ls100-shell-", "ls100-asset-", "ls100-api-"];
const SHELL_URLS = ["/", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png"];
// 首次访问时 SW 还管不到本页资源请求，所以带哈希的入口资源在构建时写死在这里预缓存。
const PRECACHE = [];
const MAX_ASSETS = 80;
const MAX_API = 150;

self.addEventListener("install", (event) => {
  // allSettled：局域网里个别图标拿不到也不该挡住整个安装
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) =>
        Promise.allSettled(
          [...SHELL_URLS, ...PRECACHE].map((u) => cache.add(new Request(u, { cache: "reload" })))
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(
        names
          .filter(
            (n) => MANAGED_CACHES.some((p) => n.startsWith(p)) && !n.endsWith(`-${SCHEMA}`)
          )
          .map((n) => caches.delete(n))
      )
    ).then(() => self.clients.claim())
  );
});

/** 同一浏览器上多账号：接口缓存按 Authorization 分桶，避免别人读到你的课程数据。 */
async function apiBucket(request) {
  const token = new Headers(request.headers).get("authorization") || "anon";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  let hex = "";
  for (const byte of new Uint8Array(digest).slice(0, 6)) hex += byte.toString(16).padStart(2, "0");
  return `${API}${hex}-${SCHEMA}`;
}

function isStatic(pathname) {
  return pathname.startsWith("/assets/") || pathname.startsWith("/icons/");
}

/** 二进制接口不放进只读缓存：要么页面自己管（原音），要么离线本来就没意义（录音）。 */
function binaryApi(pathname) {
  return pathname.endsWith("/reference") || pathname.includes("/recordings/");
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // 跨源与 /media/ /playback/（视频拖动发的是 Range 请求，缓存不了）一律放行
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/v1/auth/")) return;
  // 句子原音、录音回放这类二进制由页面自己的离线库管；SW 插手会存两份且无法清理
  if (binaryApi(url.pathname)) return;

  if (url.pathname.startsWith("/api/")) {
    event.respondWith(networkFirstApi(request, url));
    return;
  }
  if (request.mode === "navigate") {
    event.respondWith(navigate(request));
    return;
  }
  if (isStatic(url.pathname)) {
    event.respondWith(cacheFirstAssets(request));
  }
});

async function networkFirstApi(request, url) {
  const cache = await caches.open(await apiBucket(request));
  const key = url.pathname + url.search;
  try {
    const response = await fetch(request);
    if (response.ok && isJson(response)) {
      cache.put(key, response.clone());
      trim(cache, MAX_API);
    }
    return response;
  } catch (error) {
    const stale = await cache.match(key);
    if (stale) return stale;
    return new Response(JSON.stringify({ detail: "离线中：连不上服务器，这项操作稍后重试" }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  }
}

/** 只收 JSON 响应：别把 nginx 的错误页当成接口数据缓存下来。 */
function isJson(response) {
  return (response.headers.get("content-type") || "").includes("application/json");
}

async function navigate(request) {
  try {
    return await fetch(request);
  } catch (error) {
    const shell = await (await caches.open(SHELL)).match("/");
    if (shell) return shell;
    const cached = await caches.match("/index.html");
    return cached || Response.error();
  }
}

async function cacheFirstAssets(request) {
  // 预缓存条目是以 no-cors 形态写入的，页面真实发出的 cors 请求用 Request 对象匹配不到，
  // 必须再按 URL 找一次（实测：hitLive=false / hitUrl=true，否则断网首访只有白壳）。
  const hit =
    (await caches.match(request)) || (await caches.match(request.url, { ignoreVary: true }));
  if (hit) return hit;
  const cache = await caches.open(SHELL_ASSETS);
  const response = await fetch(request);
  if (response.ok) {
    cache.put(request, response.clone());
    trim(cache, MAX_ASSETS);
  }
  return response;
}

/** Cache API 不记最近使用，只能按插入序近似淘汰。 */
function trim(cache, maxEntries) {
  cache.keys().then((keys) => {
    if (keys.length <= maxEntries) return;
    Promise.all(keys.slice(0, keys.length - maxEntries).map((k) => cache.delete(k)));
  });
}
