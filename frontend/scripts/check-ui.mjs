// 前端纯逻辑验算（升级计划 5.2 / 5.3 / 5.4 / 5.6 的可验部分）：不依赖浏览器，`npm run test:ui` 直接跑。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { TONE, scoreLabel, scoreTone } from "../src/utils/tone.ts";
import { COUNT_MS, countUpValue, easeStandard } from "../src/utils/motion.ts";
import { weekCompare, weekCompareText } from "../src/utils/weekCompare.ts";
import { starsFor, starsLabel } from "../src/utils/stars.ts";
import { LIVE_TICK_MS, pushLevel } from "../src/utils/liveLevels.ts";
let n = 0;
function ok(what, fn) {
  try {
    fn();
    n += 1;
  } catch (e) {
    console.error(`✗ ${what}\n  ${e.message}`);
    process.exitCode = 1;
  }
}

// 分数分档：过关线 70 与后端 pass_threshold 一致，85 起算优秀
ok("scoreTone 分档", () => {
  assert.equal(scoreTone(100), "ok");
  assert.equal(scoreTone(85), "ok");
  assert.equal(scoreTone(84.6), "near");
  assert.equal(scoreTone(70), "near");
  assert.equal(scoreTone(69.4), "wrong");
  assert.equal(scoreTone(0), "wrong");
});

ok("scoreLabel 与 scoreTone 同档", () => {
  assert.equal(scoreLabel(90), "优秀");
  assert.equal(scoreLabel(75), "刚过线");
  assert.equal(scoreLabel(40), "待加强");
  for (const s of [100, 85, 70, 0]) {
    const label = scoreLabel(s);
    assert.ok(label && label !== "undefined", `${s} 分必须有文字标签`);
  }
});

// 5.6：评分结果除颜色外必须还有一层文字，色弱用户读得出来
ok("四档染色都带文字标签", () => {
  for (const [tone, spec] of Object.entries(TONE)) {
    assert.ok(spec.label?.length >= 2, `${tone} 缺 label`);
    assert.ok(spec.word?.length > 0, `${tone} 缺 word class`);
    assert.ok(spec.chip?.length > 0, `${tone} 缺 chip class`);
  }
  assert.deepEqual(Object.keys(TONE).sort(), ["missing", "near", "ok", "wrong"]);
});

ok("染色 class 不含裸 hex，且至少落在一个语义 token 上", () => {
  const semantic = /(success|warning|danger|primary|ink|line)/;
  for (const [tone, spec] of Object.entries(TONE)) {
    for (const cls of [spec.word, spec.chip]) {
      assert.ok(!/#([0-9a-f]{3,8})\b/i.test(cls), `${tone} 含裸 hex：${cls}`);
      assert.ok(semantic.test(cls), `${tone} 未使用语义色 token：${cls}`);
    }
  }
});

// —— 5.4 动效规范 ——
const tokens = readFileSync(new URL("../src/tokens.css", import.meta.url), "utf8");
const appCss = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
const dur = (name) => Number(tokens.match(new RegExp(`--${name}:\\s*(\\d+)ms`))?.[1]);

ok("300ms 原则：常规过渡 200–300ms，Tab 150ms，数字滚动 600ms 封顶", () => {
  assert.equal(dur("motion-fast"), 200);
  assert.equal(dur("motion-base"), 300);
  assert.ok(dur("motion-tab") > 0 && dur("motion-tab") <= 200, "Tab 淡入必须 ≤200ms");
  assert.equal(dur("motion-count"), COUNT_MS);
  assert.ok(COUNT_MS <= 600, "数字滚动不得超过 600ms");
});

ok("缓动收口到规范那条 cubic-bezier(.2,.7,.3,1)", () => {
  assert.match(tokens, /--ease-standard:\s*cubic-bezier\(0\.2,\s*0\.7,\s*0\.3,\s*1\)/);
  // JS 侧 easeStandard 必须和 CSS 曲线同源：端点固定、单调、且是「快出」（半程已走完大半）
  assert.equal(easeStandard(0), 0);
  assert.equal(easeStandard(1), 1);
  assert.ok(easeStandard(-0.5) === 0 && easeStandard(1.5) === 1, "越界要夹紧，不能让数字倒着走");
  let prev = -1;
  for (let i = 0; i <= 40; i++) {
    const y = easeStandard(i / 40);
    assert.ok(y >= prev - 1e-9, `缓动在 x=${i / 40} 处非单调`);
    prev = y;
  }
  assert.ok(easeStandard(0.5) > 0.8, `半程应已接近到位（实测 ${easeStandard(0.5).toFixed(3)}）`);
});

ok("countUpValue：滚动计数收敛到终值，且 reduced 时不留中间态", () => {
  assert.equal(countUpValue(0, 100, 0), 0);
  assert.equal(countUpValue(0, 100, COUNT_MS), 100);
  assert.equal(countUpValue(0, 100, COUNT_MS + 500), 100);
  assert.equal(countUpValue(0, 100, 300, true), 100, "reduced 时必须直接给终值");
  assert.equal(countUpValue(72, 72, 120), 72, "目标值不变就不该重播");
  let prev = -1;
  for (let t = 0; t <= COUNT_MS; t += 25) {
    const v = countUpValue(0, 100, t);
    assert.ok(v >= 0 && v <= 100, `计数越界：t=${t} → ${v}`);
    assert.ok(v >= prev, `计数回退：t=${t} → ${v}`);
    prev = v;
  }
  assert.ok(countUpValue(0, 100, COUNT_MS / 2) > 85, "半程已接近终值，不能磨磨蹭蹭");
});

ok("动效可关：每条 animation 都在 prefers-reduced-motion 里处理，且有 data-motion 一刀切", () => {
  const reduce = appCss.slice(appCss.indexOf("@media (prefers-reduced-motion"));
  assert.ok(reduce.length > 0, "缺少 prefers-reduced-motion 兜底");
  assert.match(appCss, /html\[data-motion="off"\]/, "缺少用户开关的 CSS 一刀切");
  const animated = [...appCss.matchAll(/\.([a-z][\w-]*)[^{]*\{([^}]*)\}/g)]
    .filter((m) => /animation\s*:/.test(m[2]) && !/animation:\s*none/.test(m[2]))
    .map((m) => m[1]);
  assert.ok(animated.length >= 8, `解析到的动画类比预期少：${animated.join(",")}`);
  for (const cls of new Set(animated)) {
    assert.ok(reduce.includes(cls), `.${cls} 没在减弱动效媒体查询里处理`);
  }
});

// —— 5.2 成长页周对比：窗口按自然日切，稀疏数据不能被当成「上周 0 分钟」 ——
const iso = (offsetDays) => new Date(Date.parse("2026-10-06T00:00:00Z") + offsetDays * 86400000).toISOString().slice(0, 10);
const row = (day, l = 0, s = 0, sh = 0, studied = 0) => ({
  day,
  seconds_listening: l,
  seconds_speaking: s,
  seconds_shadowing: sh,
  sentences_studied: studied,
  recordings_count: 0,
  reviews_done: 0,
});

ok("weekCompare：本周 0–6 天、上周 7–13 天，窗外与未来的行都不算", () => {
  const w = weekCompare(
    [
      row(iso(-1), 120),
      row(iso(-3), 60, 60),
      row(iso(-8), 300),
      row(iso(-13), 600),
      row(iso(-14), 99999), // 上一周之外，必须被丢掉
      row(iso(-20), 99999),
      row(iso(1), 99999), // 未来日期不能算进本周
    ],
    iso(0)
  );
  assert.equal(w.thisMin, 4, `本周应 4 分钟，实际 ${w.thisMin}`);
  assert.equal(w.lastMin, 15, `上周应 15 分钟，实际 ${w.lastMin}`);
  assert.equal(w.thisDays, 2);
  assert.equal(w.lastDays, 2);
  assert.equal(w.deltaPct, -73, `百分比按上周做分母：${w.deltaPct}`);
  assert.equal(w.deltaMin, -11);
});

ok("weekCompare：零时长的行不计入「练了几天」", () => {
  const w = weekCompare([row(iso(-2), 0, 0, 0, 0), row(iso(-4), 90)], iso(0));
  assert.equal(w.thisDays, 1);
});

ok("周对比文案：没有上周基线时不许说百分比，也不许出现 NaN", () => {
  const noBase = weekCompare([row(iso(-1), 300)], iso(0));
  assert.equal(noBase.hasLastWeek, false);
  assert.match(weekCompareText(noBase), /上周还没有记录/);
  const zeroLast = weekCompare([row(iso(-1), 300), row(iso(-9), 0)], iso(0));
  assert.equal(zeroLast.hasLastWeek, true);
  assert.equal(zeroLast.deltaPct, null);
  const t = weekCompareText(zeroLast);
  assert.match(t, /上周 0 分钟/);
  assert.ok(!/NaN|Infinity|%/.test(t), `文案里不能出现无意义数字：${t}`);
});

// —— 5.2 路径页 Stars：与十句结算同一口径（过关率，分母是本课总句数） ——
ok("starsFor：90% 三星 / 70% 两星 / 其余一星，零过关不亮星", () => {
  assert.equal(starsFor(0, 100), 0);
  assert.equal(starsFor(5, 0), 0);
  assert.equal(starsFor(1, 100), 1);
  assert.equal(starsFor(69, 100), 1);
  assert.equal(starsFor(70, 100), 2);
  assert.equal(starsFor(89, 100), 2);
  assert.equal(starsFor(90, 100), 3);
  assert.equal(starsFor(100, 100), 3);
  // 只练了三句就三句全过，不能算三星（分母必须是全课句数）
  assert.equal(starsFor(3, 228), 1);
});

ok("starsLabel：颜色之外必须有文字，空课程不能读成 0%", () => {
  assert.match(starsLabel(3, 95, 100), /过关 95%/);
  assert.match(starsLabel(0, 0, 100), /还没有过关的句子/);
  assert.match(starsLabel(0, 0, 0), /暂无字幕句子/);
});

// —— 5.2 跟读页③：录音时的实时波形缓冲 ——
ok("pushLevel：定长、右侧是最新一帧、电平越界先夹紧", () => {
  let buf = [];
  buf = pushLevel(buf, 4, 0.5);
  assert.deepEqual(buf, [0.5]);
  buf = pushLevel(buf, 4, 0.2);
  buf = pushLevel(buf, 4, 0.8);
  buf = pushLevel(buf, 4, 0);
  assert.equal(buf.length, 4, "缓冲区不能被灌满后继续变长");
  assert.deepEqual(buf, [0.5, 0.2, 0.8, 0]);
  buf = pushLevel(buf, 4, 1);
  assert.deepEqual(buf, [0.2, 0.8, 0, 1], "满了要挤掉最左边那一帧");
  assert.deepEqual(pushLevel([], 3, 2.5), [1], "静音表读数 >1 要夹到 1");
  assert.deepEqual(pushLevel([], 3, -0.4), [0], "负读数要夹到 0，否则柱高会变负数");
});

ok("实时波形采样：80ms 一帧，不跟 60fps 的电平较劲", () => {
  assert.ok(LIVE_TICK_MS >= 50 && LIVE_TICK_MS <= 100, `采样间隔 ${LIVE_TICK_MS}ms 不合适`);
});

if (process.exitCode) {
  console.error(`\nUI 验算失败（通过 ${n} 项）`);
} else {
  console.log(`UI 验算通过：${n} 项断言`);
}
