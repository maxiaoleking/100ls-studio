import { useEffect, useState } from "react";

/** localStorage 背书的状态：刷新后精听设置不丢（升级计划 3.3）。 */
export function usePersistentState<T>(
  key: string,
  initial: T
): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = window.localStorage.getItem(key);
      return raw === null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* 隐私模式或配额满：设置只活在本次会话 */
    }
  }, [key, value]);

  return [value, setValue];
}
