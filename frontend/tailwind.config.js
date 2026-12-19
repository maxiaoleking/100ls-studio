import colors from "./src/tailwind.colors.js";

/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      // 色值全部来自 src/tailwind.colors.js，它与 tokens.css 必须逐项相等（npm run lint:styles 校验）。
      // night/glow/mint/amber2 是历史名（带 /alpha 的用法遍布全站），语义名（ink/canvas/line/success…）是新代码唯一入口。
      colors,
      borderRadius: {
        card: "var(--radius-lg)",
        btn: "var(--radius-md)",
        tag: "var(--radius-sm)",
      },
      fontFamily: {
        display: [
          "Nunito Variable",
          "Inter Variable",
          "-apple-system",
          "BlinkMacSystemFont",
          "PingFang SC",
          "Hiragino Sans GB",
          "Microsoft YaHei",
          "sans-serif",
        ],
        sans: [
          "Inter Variable",
          "Inter",
          "-apple-system",
          "BlinkMacSystemFont",
          "Segoe UI",
          "PingFang SC",
          "Hiragino Sans GB",
          "Microsoft YaHei",
          "sans-serif",
        ],
      },
      fontSize: {
        display: ["var(--font-display)", { lineHeight: "var(--leading)" }],
        h1: ["var(--font-h1)", { lineHeight: "var(--leading)" }],
        h2: ["var(--font-h2)", { lineHeight: "var(--leading)" }],
      },
      boxShadow: {
        card: "var(--shadow-card)",
        pop: "var(--shadow-pop)",
        glow: "var(--shadow-glow)",
      },
      transitionTimingFunction: {
        // 5.4：全站缓动统一 cubic-bezier(.2,.7,.3,1)，覆盖 Tailwind 默认的 ease-in-out
        DEFAULT: "var(--ease-standard)",
        standard: "var(--ease-standard)",
      },
      transitionDuration: {
        fast: "var(--motion-fast)",
        base: "var(--motion-base)",
        tab: "var(--motion-tab)",
        count: "var(--motion-count)",
      },
    },
  },
  plugins: [],
};
