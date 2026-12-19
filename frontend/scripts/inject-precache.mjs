/** 构建后把带哈希的入口资源写进 dist/sw.js（升级计划 3.4）。
 *
 * Service Worker 接管前，首次访问的 JS/CSS 请求它拦不到，只靠运行期缓存就会出现
 * 「装完立刻断网 → 白屏」。所以从 dist/index.html 里读出实际引用的资源，编译期钉死。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dist = resolve(dirname(fileURLToPath(import.meta.url)), "../dist");
const html = readFileSync(resolve(dist, "index.html"), "utf8");
const swPath = resolve(dist, "sw.js");

const urls = [...html.matchAll(/["'](?:\.|\/)?(\/assets\/[^"']+\.(?:js|css))["']/g)].map((m) => m[1]);
const unique = [...new Set(urls)];
if (unique.length === 0) {
  console.error("[inject-precache] index.html 里没找到 /assets/ 引用，dist/sw.js 保持未注入状态");
  process.exit(1);
}

const sw = readFileSync(swPath, "utf8");
const line = `const PRECACHE = ${JSON.stringify(unique)};`;
const next = sw.replace(/^const PRECACHE = \[\];$/m, line);
if (next === sw) {
  console.error("[inject-precache] 没找到 `const PRECACHE = [];`，public/sw.js 是否改过这一行？");
  process.exit(1);
}
writeFileSync(swPath, next);
console.log(`[inject-precache] 预缓存 ${unique.length} 个入口资源: ${unique.join(", ")}`);
