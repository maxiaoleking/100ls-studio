import { useEffect, useRef } from "react";

export type HotkeyHandler = (e: KeyboardEvent) => void;
/** 键名用 `KeyboardEvent.key` 原值；字母大小写都命中（`r` 与 `R` 同一个动作）。 */
export type HotkeyMap = Record<string, HotkeyHandler>;

function isTypingTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  const tag = t.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable;
}

/**
 * 全局快捷键（升级计划 5.6）。三层护栏，缺一个就会误伤：
 * 带修饰键的组合让给浏览器与已有的 ⌘Enter；输入框里的按键让给打字；
 * 弹窗开着时让给弹窗自己的键盘逻辑（Modal 的 Esc、表单里的 Tab）。
 */
export function useHotkeys(map: HotkeyMap, enabled = true) {
  const ref = useRef(map);
  ref.current = map;

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) return;
      if (document.querySelector('[role="dialog"]')) return;
      const fn = ref.current[e.key] ?? ref.current[e.key.toLowerCase()];
      if (!fn) return;
      e.preventDefault();
      fn(e);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
