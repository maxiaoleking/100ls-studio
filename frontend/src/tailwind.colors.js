/**
 * 调色板取值（升级计划 5.1）。
 * 这里刻意写成字面量而不是 `var(--token)`：全站有上百处 `bg-night-850/80` 这类带 alpha 的
 * 修饰符，Tailwind 只有在能解析出色值时才认得它们。所以由 `scripts/check-tokens.mjs`
 * 断言这份表与 src/tokens.css 逐项相等，改一处不改另一处就会构建失败。
 *
 * 新代码只准用语义名（ink / canvas / line / primary / success / warning / danger）；
 * night / glow / mint / amber2 是历史名，只为不重写 7000 行旧页面而保留。
 */

/** 与 tokens.css 一一对应的原始色值 */
export const raw = {
  primary: "#533afd",
  primaryHover: "#4032c8",
  primaryActive: "#3729ad",
  primaryDim: "#2b2185",
  primaryFill: "#533afd",
  success: "#0a7a42",
  warning: "#b54708",
  danger: "#b42318",
  dangerSolid: "#d92d20",
  dangerFill: "#b42318",
  bg: "#f7f6f2",
  sunken: "#efeee8",
  surface: "#ffffff",
  raised: "#f4f1ea",
  line: "#e6e2d9",
  lineStrong: "#c9c3b6",
  text1: "#22201b",
  text2: "#55524a",
  text3: "#6a665b",
  textHi: "#171410", // 彩色底上的反白（按钮文字、成绩卡标题）
};

export default {
  // 历史名（等价于语义名，逐步退场）
  night: {
    950: raw.bg,
    900: raw.sunken,
    850: raw.surface,
    800: raw.raised,
    700: raw.line,
    600: raw.lineStrong,
  },
  glow: { DEFAULT: raw.primary, soft: raw.primaryHover, dim: raw.primaryDim },
  mint: raw.success,
  amber2: raw.warning,

  // 语义名
  primary: {
    DEFAULT: raw.primary,
    hover: raw.primaryHover,
    active: raw.primaryActive,
    dim: raw.primaryDim,
    fill: raw.primaryFill,
    soft: "var(--color-primary-soft)",
  },
  ink: { hi: raw.textHi, 1: raw.text1, 2: raw.text2, 3: raw.text3 },
  canvas: {
    DEFAULT: raw.bg,
    sunken: raw.sunken,
    surface: raw.surface,
    raised: raw.raised,
  },
  line: { DEFAULT: raw.line, strong: raw.lineStrong },
  success: { DEFAULT: raw.success, soft: "var(--color-success-soft)" },
  warning: { DEFAULT: raw.warning, soft: "var(--color-warning-soft)" },
  danger: {
    DEFAULT: raw.danger,
    solid: raw.dangerSolid,
    fill: raw.dangerFill,
    soft: "var(--color-danger-soft)",
  },
  overlay: "var(--color-overlay)",
};
