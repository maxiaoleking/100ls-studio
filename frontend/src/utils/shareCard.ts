// 成绩卡片分享（升级计划 4.3）。
// 布局全部在这里算，canvas 只照着 items 画：这样出图前就能用同一个 measure 函数离线验算，
// 保证「卡片信息与真实成绩一致」「图片无错位截断」两条验收标准可以真的测出来。
// 本文件只允许 `import type`：它要能被 Node 直接 type-strip 跑起来做离线验算。

import type { Abilities, Badges, Summary } from "../types";

export const CARD_W = 1080;
export const CARD_H = 1350;
const PAD = 76;

/**
 * canvas 画不了 CSS 变量，所以这里写字面量 —— 但每个值都必须等于 tokens.css 里的某个令牌，
 * `npm run lint:styles` 会逐条比对，改了站点配色就得同步这里，否则卡片和站点两套色。
 */
export const CARD_COLOR = {
  bgTop: "#ffffff",
  bgBottom: "#f7f6f2",
  panel: "rgba(34,32,27,0.04)",
  panelEdge: "rgba(34,32,27,0.09)",
  track: "rgba(34,32,27,0.08)",
  title: "#171410",
  text: "#22201b",
  muted: "#55524a",
  faint: "#6a665b",
  glow: "#533afd",
  mint: "#0a7a42",
  amber: "#b54708",
  line: "rgba(34,32,27,0.10)",
} as const;

export const FONT_STACK =
  "'Inter','PingFang SC','Hiragino Sans GB','Microsoft YaHei',system-ui,-apple-system,sans-serif";

export function fontOf(weight: number, size: number): string {
  return `${weight} ${size}px ${FONT_STACK}`;
}

/** 文本测量：canvas 里传 ctx.measureText，离线验算传近似函数。 */
export type Measure = (text: string, font: string) => number;

export interface CardStat {
  label: string;
  value: string;
  accent?: keyof typeof CARD_COLOR;
}

export interface CardBar {
  label: string;
  value: number; // 0-100
  caption: string;
}

export interface CardSpec {
  kind: "growth" | "shadowing" | "group";
  title: string;
  subtitle: string;
  score: number | null;
  scoreCaption: string;
  stars: number; // 0 表示不画
  highlight: string; // "" 表示不画
  highlightCaption: string;
  bars: CardBar[];
  stats: CardStat[];
  footer: string;
}

export type DrawItem =
  | {
      type: "text";
      x: number;
      baseline: number;
      text: string;
      font: string;
      size: number;
      color: string;
      align: CanvasTextAlign;
    }
  | {
      type: "rect";
      x: number;
      y: number;
      w: number;
      h: number;
      radius: number;
      color: string;
    }
  | { type: "line"; x: number; y: number; w: number; color: string };

export interface ShareLayout {
  width: number;
  height: number;
  items: DrawItem[];
  /** 画不下时放弃的模块名，界面要如实提示。 */
  dropped: string[];
  scale: number;
}

export function scoreColor(v: number): string {
  if (v >= 85) return CARD_COLOR.mint;
  if (v >= 70) return CARD_COLOR.glow;
  return CARD_COLOR.amber;
}

export function starsForScore(v: number): number {
  return v >= 90 ? 3 : v >= 70 ? 2 : 1;
}

/** 超宽就截尾加省略号：宁可少几个字，也不让文字画出卡片外。 */
export function ellipsize(text: string, font: string, maxW: number, measure: Measure): string {
  if (measure(text, font) <= maxW) return text;
  const ell = "…";
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(text.slice(0, mid) + ell, font) <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return lo <= 0 ? ell : text.slice(0, lo) + ell;
}

/**
 * 真正的「截断收尾」：不管剩多少内容，末行都必须带省略号，且整行不超宽。
 * ellipsize 在文字刚好放得下时不会加省略号，直接用它会让被丢掉的字符无声消失。
 */
export function truncateLine(text: string, font: string, maxW: number, measure: Measure): string {
  const ell = "…";
  const ellW = measure(ell, font);
  if (ellW >= maxW) return "";
  const chars = [...text];
  if (measure(chars.join("") + ell, font) <= maxW) return chars.join("") + ell;
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measure(chars.slice(0, mid).join("") + ell, font) <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return chars.slice(0, lo).join("") + ell;
}

const CJK = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/;

/** 拉丁词（连尾部空格）为一个单元，CJK 逐字为单元，中英混排才不会从词中间断开。 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  let latin = "";
  const flush = () => {
    if (!latin) return;
    let word = "";
    for (const ch of latin) {
      word += ch;
      if (ch === " ") {
        out.push(word);
        word = "";
      }
    }
    if (word) out.push(word);
    latin = "";
  };
  for (const ch of text) {
    if (CJK.test(ch)) {
      flush();
      out.push(ch);
    } else {
      latin += ch;
    }
  }
  flush();
  return out;
}

/** 超过一行宽的长词（连写词/URL）逐字符硬拆，让后面的贪心换行只需处理「单元 ≤ 行宽」。 */
function splitOversized(text: string, font: string, maxW: number, measure: Measure): string[] {
  const out: string[] = [];
  for (const unit of tokenize(text)) {
    if (measure(unit, font) <= maxW) {
      out.push(unit);
      continue;
    }
    let chunk = "";
    for (const c of [...unit]) {
      if (chunk && measure(chunk + c, font) > maxW) {
        out.push(chunk);
        chunk = c;
      } else {
        chunk += c;
      }
    }
    if (chunk) out.push(chunk);
  }
  return out;
}

/** 贪心换行，最多 maxLines 行；行数是硬上限，放不下时末行省略号收尾。 */
export function wrapText(
  text: string,
  font: string,
  maxW: number,
  measure: Measure,
  maxLines: number
): { lines: string[]; truncated: boolean } {
  const lines: string[] = [];
  let cur = "";
  for (const unit of splitOversized(text, font, maxW, measure)) {
    if (!cur) {
      cur = unit.replace(/^\s+/, "");
      continue;
    }
    if (measure(cur + unit, font) <= maxW) {
      cur += unit;
      continue;
    }
    if (lines.length === maxLines - 1) {
      lines.push(truncateLine(cur, font, maxW, measure));
      return { lines, truncated: true };
    }
    lines.push(cur.replace(/\s+$/, ""));
    cur = unit.replace(/^\s+/, "");
  }
  if (cur) lines.push(cur.replace(/\s+$/, ""));
  return { lines, truncated: false };
}

interface BuildResult {
  items: DrawItem[];
  bottom: number;
  dropped: string[];
}

const FOOTER_H = 74;

/**
 * 把 spec 排成 CARD_W x CARD_H 里的绘制项。
 * 空间不够时先整体缩小，再按优先级丢模块（先丢统计格，再丢能力条），并记下丢了什么。
 */
export function layoutShareCard(
  spec: CardSpec,
  measure: Measure,
  size: { width?: number; height?: number } = {}
): ShareLayout {
  const width = size.width ?? CARD_W;
  const height = size.height ?? CARD_H;
  const scales = [1, 0.92, 0.85, 0.78, 0.72];
  let best: (BuildResult & { scale: number }) | null = null;
  for (const s of scales) {
    best = build(spec, measure, width, s, spec.stats.length, spec.bars.length);
    if (best.bottom + FOOTER_H <= height - PAD) break;
  }
  if (best && best.bottom + FOOTER_H > height - PAD) {
    // 缩到最小仍溢出：从尾部丢模块。统计格与能力条都可能很多，丢完仍放不下的极端情况
    // 只会因为用户把整篇字幕当亮点句 —— 那时句子本身已被截到 3 行。
    let keepStats = spec.stats.length;
    let keepBars = spec.bars.length;
    while (keepStats + keepBars > 0) {
      if (keepStats > 0) keepStats -= 1;
      else keepBars -= 1;
      const tryFit = build(spec, measure, width, 0.72, keepStats, keepBars);
      if (tryFit.bottom + FOOTER_H <= height - PAD) {
        best = tryFit;
        break;
      }
    }
  }
  const dropped = [...(best?.dropped ?? [])];
  const items = [...(best?.items ?? [])];
  const footerTop = height - PAD - FOOTER_H;
  items.push({ type: "line", x: PAD, y: footerTop, w: width - PAD * 2, color: CARD_COLOR.line });
  const fFont = fontOf(700, 24);
  items.push({
    type: "text",
    x: PAD,
    baseline: footerTop + FOOTER_H * 0.72,
    text: "100LS · 英语学习系统",
    font: fFont,
    size: 24,
    color: CARD_COLOR.faint,
    align: "left",
  });
  items.push({
    type: "text",
    x: width - PAD,
    baseline: footerTop + FOOTER_H * 0.72,
    text: ellipsize(spec.footer, fFont, width - PAD * 2 - 240, measure),
    font: fontOf(500, 22),
    size: 22,
    color: CARD_COLOR.faint,
    align: "right",
  });
  return { width, height, items, dropped, scale: best?.scale ?? 1 };
}

function build(
  spec: CardSpec,
  measure: Measure,
  width: number,
  scale: number,
  keepStats: number,
  keepBars: number
): BuildResult & { scale: number } {
  const px = (v: number) => Math.round(v * scale);
  const contentW = width - PAD * 2;
  const items: DrawItem[] = [];
  const dropped: string[] = [];
  if (keepStats < spec.stats.length) {
    dropped.push(...spec.stats.slice(keepStats).map((s) => s.label));
  }
  if (keepBars < spec.bars.length) {
    dropped.push(...spec.bars.slice(keepBars).map((b) => b.label));
  }
  let y = PAD;

  // 品牌行：logo 方块 + 名称，右侧日期由 footer 承担
  const logo = px(52);
  items.push({
    type: "rect",
    x: PAD,
    y,
    w: logo,
    h: logo,
    radius: px(14),
    color: CARD_COLOR.glow,
  });
  const logoSize = Math.round(logo * 0.4);
  const logoText = fontOf(800, logoSize);
  items.push({
    type: "text",
    x: PAD + logo / 2,
    baseline: y + logo * 0.68,
    text: ellipsize("100", logoText, logo, measure),
    font: logoText,
    size: logoSize,
    color: "#ffffff",
    align: "center",
  });
  const brandFont = fontOf(700, px(27));
  items.push({
    type: "text",
    x: PAD + logo + px(18),
    baseline: y + logo * 0.68,
    text: ellipsize("100LS 学习成绩卡", brandFont, contentW - logo - px(18), measure),
    font: brandFont,
    size: px(27),
    color: CARD_COLOR.muted,
    align: "left",
  });
  y += logo + px(34);

  const titleFont = fontOf(800, px(50));
  items.push({
    type: "text",
    x: PAD,
    baseline: y + px(50) * 0.82,
    text: ellipsize(spec.title, titleFont, contentW, measure),
    font: titleFont,
    size: px(50),
    color: CARD_COLOR.title,
    align: "left",
  });
  y += px(50) * 1.2;

  const subFont = fontOf(500, px(26));
  items.push({
    type: "text",
    x: PAD,
    baseline: y + px(26) * 0.82,
    text: ellipsize(spec.subtitle, subFont, contentW, measure),
    font: subFont,
    size: px(26),
    color: CARD_COLOR.muted,
    align: "left",
  });
  y += px(26) * 1.25;
  items.push({ type: "line", x: PAD, y, w: contentW, color: CARD_COLOR.line });
  y += px(38);

  if (spec.score !== null) {
    const bigFont = fontOf(900, px(122));
    const bigText = String(Math.round(spec.score));
    const bigW = measure(bigText, bigFont);
    const color = scoreColor(spec.score);
    items.push({
      type: "text",
      x: PAD,
      baseline: y + px(122) * 0.8,
      text: ellipsize(bigText, bigFont, contentW, measure),
      font: bigFont,
      size: px(122),
      color,
      align: "left",
    });
    let sideX = PAD + Math.min(bigW, contentW) + px(26);
    const sideW = PAD + contentW - sideX;
    const blockH = px(122);
    if (sideW > px(120)) {
      let sy = y + px(28);
      if (spec.stars > 0) {
        const starFont = fontOf(800, px(38));
        const starText = "★".repeat(spec.stars) + "☆".repeat(Math.max(0, 3 - spec.stars));
        items.push({
          type: "text",
          x: sideX,
          baseline: sy + px(38) * 0.82,
          text: starText,
          font: starFont,
          size: px(38),
          color: CARD_COLOR.amber,
          align: "left",
        });
        sy += px(38) * 1.3;
      }
      const capFont = fontOf(600, px(24));
      const cap = wrapText(spec.scoreCaption, capFont, sideW, measure, 2);
      for (const line of cap.lines) {
        items.push({
          type: "text",
          x: sideX,
          baseline: sy + px(24) * 0.82,
          text: line,
          font: capFont,
          size: px(24),
          color: CARD_COLOR.muted,
          align: "left",
        });
        sy += px(24) * 1.35;
      }
    }
    y += Math.max(blockH, px(150)) + px(30);
  }

  if (spec.highlight) {
    const labelFont = fontOf(700, px(21));
    const quoteFont = fontOf(600, px(34));
    const capFont = fontOf(500, px(22));
    const innerPad = px(26);
    const textW = contentW - innerPad * 2 - px(8);
    const quote = wrapText(`“${spec.highlight}”`, quoteFont, textW, measure, 3);
    const lines = quote.lines;
    const panelH = innerPad * 2 + px(21) * 1.5 + lines.length * px(34) * 1.42 + (spec.highlightCaption ? px(22) * 1.5 : 0);
    items.push({
      type: "rect",
      x: PAD,
      y,
      w: contentW,
      h: px(panelH),
      radius: px(22),
      color: CARD_COLOR.panel,
    });
    items.push({
      type: "rect",
      x: PAD,
      y,
      w: px(6),
      h: px(panelH),
      radius: px(3),
      color: CARD_COLOR.mint,
    });
    let iy = y + innerPad;
    items.push({
      type: "text",
      x: PAD + innerPad,
      baseline: iy + px(21) * 0.82,
      text: "亮点句",
      font: labelFont,
      size: px(21),
      color: CARD_COLOR.faint,
      align: "left",
    });
    iy += px(21) * 1.5;
    for (const line of lines) {
      items.push({
        type: "text",
        x: PAD + innerPad,
        baseline: iy + px(34) * 0.8,
        text: line,
        font: quoteFont,
        size: px(34),
        color: CARD_COLOR.text,
        align: "left",
      });
      iy += px(34) * 1.42;
    }
    if (spec.highlightCaption) {
      items.push({
        type: "text",
        x: PAD + innerPad,
        baseline: iy + px(22) * 0.82,
        text: ellipsize(spec.highlightCaption, capFont, textW, measure),
        font: capFont,
        size: px(22),
        color: CARD_COLOR.muted,
        align: "left",
      });
    }
    y += px(panelH) + px(34);
  }

  if (spec.bars.length && keepBars > 0) {
    const labelFont = fontOf(600, px(25));
    const capFont = fontOf(500, px(22));
    const rowH = px(56);
    const trackH = px(13);
    for (const bar of spec.bars.slice(0, keepBars)) {
      const value = Math.max(0, Math.min(100, Math.round(bar.value)));
      const labelW = Math.min(measure(bar.label, labelFont), contentW * 0.45);
      items.push({
        type: "text",
        x: PAD,
        baseline: y + px(25) * 0.82,
        text: bar.label,
        font: labelFont,
        size: px(25),
        color: CARD_COLOR.text,
        align: "left",
      });
      items.push({
        type: "text",
        x: PAD + contentW,
        baseline: y + px(25) * 0.82,
        text: ellipsize(bar.caption, capFont, contentW - labelW - px(30), measure),
        font: capFont,
        size: px(22),
        color: CARD_COLOR.faint,
        align: "right",
      });
      const trackY = y + px(25) * 0.82 + px(12);
      items.push({
        type: "rect",
        x: PAD,
        y: trackY,
        w: contentW,
        h: trackH,
        radius: trackH / 2,
        color: CARD_COLOR.track,
      });
      items.push({
        type: "rect",
        x: PAD,
        y: trackY,
        w: Math.max(trackH, (contentW * value) / 100),
        h: trackH,
        radius: trackH / 2,
        color: scoreColor(value),
      });
      y += rowH + px(16);
    }
  }

  if (spec.stats.length && keepStats > 0) {
    const cols = Math.min(2, Math.max(1, keepStats));
    const gap = px(22);
    const cellW = (contentW - gap * (cols - 1)) / cols;
    const rowH = px(92);
    const valueFont = fontOf(800, px(40));
    const labelFont = fontOf(500, px(22));
    const cells = spec.stats.slice(0, keepStats);
    for (let i = 0; i < cells.length; i++) {
      const stat = cells[i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = PAD + col * (cellW + gap);
      const cy = y + row * (rowH + px(14));
      items.push({
        type: "rect",
        x,
        y: cy,
        w: cellW,
        h: px(rowH),
        radius: px(18),
        color: CARD_COLOR.panel,
      });
      items.push({
        type: "text",
        x: x + px(22),
        baseline: cy + px(40) * 0.92,
        text: ellipsize(stat.value, valueFont, cellW - px(44), measure),
        font: valueFont,
        size: px(40),
        color: stat.accent ? CARD_COLOR[stat.accent] : CARD_COLOR.title,
        align: "left",
      });
      items.push({
        type: "text",
        x: x + px(22),
        baseline: cy + px(rowH) * 0.92,
        text: ellipsize(stat.label, labelFont, cellW - px(44), measure),
        font: labelFont,
        size: px(22),
        color: CARD_COLOR.muted,
        align: "left",
      });
    }
    const rows = Math.ceil(cells.length / cols);
    y += rows * rowH + (rows - 1) * px(14);
  }

  return { items, bottom: y, dropped, scale };
}

// ---------- spec 构造：只从接口字段映射，不编造数字 ----------

function todayStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 小时数：与成长页「总时长」同一算法（整小时 + 余分），整点省掉 0m。 */
function hoursText(totalSeconds: number): string {
  const minutes = Math.round(totalSeconds / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h > 0) return m === 0 ? `${h}h` : `${h}h ${m}m`;
  return `${m} 分钟`;
}

/**
 * 大分数只在 ≥3 个维度有数据时才给：单靠「坚持 20」当门面会被读成成绩，
 * 分享出去是误导。数据不足时能力条与统计格照画，标题位留白并说明缺什么。
 */
export const MIN_DIMS_FOR_HEADLINE = 3;

/** 成长/定级报告卡：四维分数 + 量指标 + 本周进步最大那句。 */
export function growthCard(
  summary: Summary,
  abilities: Abilities | null,
  badges: Badges | null
): CardSpec {
  const dims = (abilities?.dimensions ?? []).filter((d) => d.score !== null);
  const avg = dims.length ? dims.reduce((a, d) => a + (d.score ?? 0), 0) / dims.length : null;
  const headline = avg !== null && dims.length >= MIN_DIMS_FOR_HEADLINE;
  const improved = abilities?.most_improved ?? null;

  const stats: CardStat[] = [
    { label: "学习天数", value: `${summary.learning_days} 天`, accent: "amber" },
    { label: "连续打卡", value: `${summary.streak_days} 天`, accent: "mint" },
    { label: "跟读过关", value: `${summary.sentences_passed} 句`, accent: "mint" },
    { label: "累计时长", value: hoursText(summary.total_seconds) },
    { label: "XP", value: `${summary.xp_total}`, accent: "glow" },
    {
      label: "课程进度",
      value: `${summary.lessons_completed}/${summary.lessons_total}`,
    },
    { label: "生词本", value: `${summary.vocabulary_count} 词` },
  ];
  if (badges) stats.push({ label: "成就徽章", value: `${badges.earned_count}/${badges.total_count}` });

  return {
    kind: "growth",
    title: summary.current_level ? `${summary.current_level} 阶段报告` : "学习阶段报告",
    subtitle: `截至 ${todayStamp()}${summary.current_lesson ? ` · 正在学「${summary.current_lesson}」` : ""}`,
    score: headline ? Math.round(avg ?? 0) : null,
    scoreCaption: headline
      ? `四维均分 · ${dims.length}/4 项已有数据 · 听写平均 ${summary.dictation_sessions ? `${Math.round(summary.dictation_avg_score)} 分` : "尚无"}`
      : dims.length
        ? `能力数据还缺 ${4 - dims.length} 项 · 补齐后这里才给出四维均分`
        : "还没有可展示的能力分 · 先去跟读几句",
    stars: 0,
    highlight: improved?.text_en ?? "",
    highlightCaption: improved
      ? `本周进步最大 · ${improved.first_score} → ${improved.last_score} 分（${improved.attempts} 次）`
      : "",
    bars: dims.map((d) => ({
      label: d.label,
      value: Math.round(d.score ?? 0),
      caption: d.detail,
    })),
    stats,
    footer: todayStamp(),
  };
}

export interface ShadowCardInput {
  score: number;
  threshold: number;
  lessonTitle: string;
  sentenceText?: string;
  bestScore?: number | null;
  dims?: { coverage: number; timing: number; pause: number; pron: number };
  rateRatio?: number;
  passedCount?: number;
  sentenceCount?: number;
  group?: { index: number; size: number };
  summary?: Summary | null;
}

/** 跟读结算卡：单句结算与整组结算共用。 */
export function shadowCard(input: ShadowCardInput): CardSpec {
  const { score, threshold } = input;
  const passed = score >= threshold;
  const stats: CardStat[] = [];
  if (input.group) {
    stats.push({ label: "本组过关", value: `${input.group.size} 句`, accent: "mint" });
  } else if (input.passedCount != null && input.sentenceCount != null) {
    stats.push({ label: "本课过关", value: `${input.passedCount}/${input.sentenceCount} 句`, accent: "mint" });
  }
  if (input.summary) {
    stats.push({ label: "连续打卡", value: `${input.summary.streak_days} 天`, accent: "amber" });
    stats.push({ label: "学习天数", value: `${input.summary.learning_days} 天` });
    stats.push({ label: "累计 XP", value: `${input.summary.xp_total}`, accent: "glow" });
    stats.push({ label: "累计时长", value: hoursText(input.summary.total_seconds) });
  }
  if (input.rateRatio != null) {
    stats.push({ label: "语速比", value: input.rateRatio.toFixed(2) });
  }

  const group = Boolean(input.group);
  return {
    kind: group ? "group" : "shadowing",
    title: input.group ? `第 ${input.group.index} 组 · ${input.group.size} 句结算` : "跟读结算",
    subtitle: `${input.lessonTitle} · ${todayStamp()}`,
    score,
    scoreCaption: group
      ? passed
        ? `本组平均分 · 已过 ${threshold} 分过关线`
        : `本组平均分 · 距 ${threshold} 分过关线还差 ${threshold - score} 分`
      : passed
        ? `已过 ${threshold} 分过关线 · 本句${input.bestScore != null ? `历史最佳 ${Math.round(input.bestScore)} 分` : "首次过关"}`
        : `距过关还差 ${threshold - score} 分 · 再听一遍原音，重点看偏色那几个词`,
    stars: starsForScore(score),
    highlight: input.sentenceText ?? "",
    highlightCaption:
      input.bestScore != null && input.sentenceText ? `本句历史最佳 ${Math.round(input.bestScore)} 分` : "",
    bars: input.dims
      ? [
          { label: "完整度", value: Math.round(input.dims.coverage * 100), caption: "读到的音素占比" },
          { label: "节奏", value: Math.round(input.dims.timing * 100), caption: "与原音时间轴的对齐" },
          { label: "连贯", value: Math.round(input.dims.pause * 100), caption: "句内停顿是否过多" },
          { label: "发音", value: Math.round(input.dims.pron * 100), caption: "逐词音素匹配度" },
        ]
      : [],
    stats,
    footer: "评分全部来自本机离线 DTW 比对",
  };
}
