/**
 * 样式令牌 lint（升级计划 5.1 + 5.6 的「CI 加样式 lint 拦裸 hex」）。
 * 五件事，任一不成立就非零退出：
 *   1. 页面与组件里不许出现裸 hex（画布出图与令牌定义处除外，见 ALLOW）；
 *   2. tailwind.colors.js 的每个色值必须能在 tokens.css 里找到 —— 两份表不许各改各的；
 *   3. 成绩卡 canvas 调色板（canvas 的 fillStyle 不认 var()，只能写字面量）同样必须等于某个令牌；
 *   4. 文字三级对页面底色的对比度过 AA（text-3 只允许 ≥17px 大字，所以按 3:1 卡）；
 *   5. 真的用了 text-ink-3 的地方必须挨着一个 ≥16px 的字号类，否则报错。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import colors, { raw } from "../src/tailwind.colors.js";

const ROOT = new URL("..", import.meta.url).pathname;
const SRC = join(ROOT, "src");

/** 允许出现字面色值的文件：令牌定义处 + canvas 出图 */
const ALLOW = new Set([
  "src/tokens.css",
  "src/tailwind.colors.js",
  "src/utils/shareCard.ts",
  "src/utils/shareCardPaint.ts",
]);

const HEX = /#[0-9a-fA-F]{3,8}\b/g;
const failures = [];

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const files = walk(SRC).filter((p) => /\.(ts|tsx|css)$/.test(p));

// 1. 裸 hex
for (const file of files) {
  const rel = relative(ROOT, file);
  if (ALLOW.has(rel)) continue;
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, i) => {
      const hits = line.match(HEX);
      if (hits) {
        failures.push(`${rel}:${i + 1} 裸 hex ${hits.join(" ")} —— 改用 ink/canvas/primary 等语义类`);
      }
    });
}

const tokensCss = readFileSync(join(SRC, "tokens.css"), "utf8");
const tokenValues = new Set(
  [...tokensCss.matchAll(/--[\w-]+:\s*(#[0-9a-fA-F]{3,8})\s*;/g)].map((m) => m[1].toLowerCase())
);

function leaves(obj, path = []) {
  return Object.entries(obj).flatMap(([k, v]) =>
    typeof v === "string" ? [[`${path.length ? `${path.join(".")}.` : ""}${k}`, v]] : leaves(v, [...path, k])
  );
}

// 2. Tailwind 配色表 ↔ tokens.css
for (const [name, value] of leaves(colors)) {
  if (!value.startsWith("#")) continue; // var(--color-…) 形式的软色板不比对
  if (!tokenValues.has(value.toLowerCase())) {
    failures.push(`tailwind.colors.js 的 colors.${name} = ${value} 在 tokens.css 里没有对应令牌`);
  }
}
for (const [name, value] of Object.entries(raw)) {
  if (!tokenValues.has(value.toLowerCase())) {
    failures.push(`tailwind.colors.js 的 raw.${name} = ${value} 在 tokens.css 里没有对应令牌`);
  }
}

// 3. 成绩卡 canvas 调色板
const shareCard = readFileSync(join(SRC, "utils/shareCard.ts"), "utf8");
for (const [, key, value] of shareCard.matchAll(/(\w+):\s*"(#[0-9a-fA-F]{6})"/g)) {
  if (!tokenValues.has(value.toLowerCase())) {
    failures.push(`shareCard.ts 的 ${key} = ${value} 与 tokens.css 对不上（卡片配色必须跟站点一致）`);
  }
}

// 4. 对比度
function lum(hex) {
  const n = hex.replace("#", "");
  const full = n.length === 3 ? n.split("").map((c) => c + c).join("") : n.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
  const ch = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}
function ratio(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
const bg = raw.bg;
const checks = [
  ["ink-1", raw.text1, 4.5, "正文/标题"],
  ["ink-2", raw.text2, 4.5, "caption 与次级文字"],
  ["ink-3", raw.text3, 3, "仅 ≥17px 大字"],
  ["success", raw.success, 3, "过关绿（图形/大字）"],
  ["warning", raw.warning, 3, "待加强橙（图形/大字）"],
  ["primary", raw.primary, 3, "主色（图形/大字）"],
];
for (const [name, value, min] of checks) {
  const got = ratio(value, bg);
  if (got < min) failures.push(`对比度 ${name} = ${got.toFixed(2)}:1，低于 ${min}:1`);
}

/**
 * 4b. 填充档：彩色底 + 反白文字（btn-primary / btn-danger / 选中态）。
 * 主色本身对底色有 6.42:1，但白字压在同一个是 3.09:1 —— 线上验算（5.6）抓到过，
 * 所以「能当文字底」的颜色单列一档，低于 4.5 直接构建失败。
 */
const fillChecks = [
  ["primary-fill", raw.primaryFill, "白字 text-hi"],
  ["danger-fill", raw.dangerFill, "白字 text-hi"],
  ["success(底)", raw.success, "黑字 text-canvas"],
  ["warning(底)", raw.warning, "黑字 text-canvas"],
];
for (const [name, value, onName] of fillChecks) {
  const against = name === "danger-fill" || name === "primary-fill" ? "#ffffff" : raw.bg;
  const got = ratio(value, against);
  if (got < 4.5) {
    failures.push(`填充对比度 ${name} 上的 ${onName} = ${got.toFixed(2)}:1，低于 4.5:1（按钮文字是正文级）`);
  }
}

// 5. text-3（ink-3）只允许出现在 ≥17px 的字上（升级计划 5.6 的对比度红线）
const LARGE = /\b(text-base|text-lg|text-xl|text-2xl|text-3xl|text-display|text-h1|text-h2|font-size:\s*var\(--subtitle-(md|lg))\b/;
for (const file of files) {
  const rel = relative(ROOT, file);
  if (rel === "src/index.css") continue; // .input 的 placeholder 单独按规则放行
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    if (!line.includes("text-ink-3")) return;
    if (!LARGE.test(line)) {
      failures.push(
        `${rel}:${i + 1} text-ink-3 用在小于 17px 的字上（对比度 3.75:1 不够正文）—— 小字改 text-ink-2`
      );
    }
  });
}

if (failures.length) {
  console.error(`样式 lint 未通过（${failures.length} 项）：`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(
  `样式 lint 通过：${files.length} 个文件零裸 hex（白名单 ${ALLOW.size} 个），Tailwind 配色表与 tokens.css 一致。`
);
console.log("对比度抽检（WCAG 相对亮度比，底色 " + bg + "）：");
for (const [name, value, min, note] of checks) {
  console.log(`  ${name.padEnd(8)} ${value}  ${ratio(value, bg).toFixed(2)}:1  ≥${min}  ${note}`);
}
console.log("填充档（彩色底上的反白/压黑文字，须 ≥4.5:1）：");
for (const [name, value, onName] of fillChecks) {
  const against = onName.startsWith("白") ? "#ffffff" : raw.bg;
  console.log(
    `  ${name.padEnd(14)} ${value}  上 ${onName}  ${ratio(value, against).toFixed(2)}:1`
  );
}
