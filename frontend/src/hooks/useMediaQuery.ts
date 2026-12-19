import { useEffect, useState } from "react";

/**
 * 断点查询（升级计划 5.5）：布局按 ≥1024 / 768–1023 / <768 三档换形态，
 * 而「抽屉 vs 常驻列」不是纯 CSS 能表达的（抽屉要 portal 到 body），所以让 JS 也认得断点。
 * 用 matchMedia 而不是量窗口宽度，转屏与缩放时会自动跟随。
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    setMatches(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}
