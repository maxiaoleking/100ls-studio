import { useEffect, useState, type ReactNode } from "react";

/**
 * 轻提示（升级计划 5.3）：右下角堆叠，最多 3 条，3s 自动消失；error 不自动关，必须手动关。
 * 用法：任意地方 `toast("已保存")`，根节点挂一个 `<Toaster />`。
 */
export type ToastKind = "success" | "warn" | "error" | "info";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface Item {
  id: number;
  kind: ToastKind;
  msg: ReactNode;
  action?: ToastAction;
}

const MAX = 3;
const AUTO_MS = 3000;

let seq = 0;
let items: Item[] = [];
const subs = new Set<(next: Item[]) => void>();

function emit() {
  for (const s of subs) s([...items]);
}

export function toast(msg: ReactNode, opts: { kind?: ToastKind; action?: ToastAction } = {}) {
  const item: Item = { id: ++seq, kind: opts.kind ?? "info", msg, action: opts.action };
  items = [...items, item].slice(-MAX); // 超上限先挤掉最旧的一条，保证新消息一定看得见
  emit();
  if (item.kind !== "error") {
    window.setTimeout(() => dismiss(item.id), AUTO_MS);
  }
  return item.id;
}

export function dismiss(id: number) {
  const next = items.filter((i) => i.id !== id);
  if (next.length === items.length) return;
  items = next;
  emit();
}

const STYLE: Record<ToastKind, string> = {
  success: "border-success/40 text-success",
  warn: "border-warning/40 text-warning",
  error: "border-danger/50 text-danger",
  info: "border-line text-ink-1",
};
const ICON: Record<ToastKind, string> = { success: "✓", warn: "!", error: "✕", info: "·" };

export function Toaster() {
  const [list, setList] = useState<Item[]>([]);
  useEffect(() => {
    subs.add(setList);
    return () => {
      subs.delete(setList);
    };
  }, []);

  if (list.length === 0) return null;
  return (
    <div
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[min(92vw,22rem)] flex-col gap-2"
      role="status"
      aria-live="polite"
    >
      {list.map((t) => (
        <div
          key={t.id}
          className={`pop-in card pointer-events-auto flex items-start gap-3 border px-4 py-3 text-sm shadow-pop ${STYLE[t.kind]}`}
        >
          <span aria-hidden="true" className="mt-0.5 font-black">
            {ICON[t.kind]}
          </span>
          <div className="min-w-0 flex-1 text-ink-1">{t.msg}</div>
          {t.action && (
            <button
              type="button"
              className="shrink-0 text-xs font-semibold text-primary hover:text-primary-hover"
              onClick={() => {
                t.action?.onClick();
                dismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button
            type="button"
            aria-label="关闭提示"
            className="shrink-0 text-ink-2 transition-colors hover:text-ink-1"
            onClick={() => dismiss(t.id)}
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}
