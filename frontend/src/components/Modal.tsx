import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * 弹窗（升级计划 5.3）：统一 60% 遮罩 + lg 圆角 + 200ms 淡入缩放。
 * Esc 与点遮罩是否关闭由 `dismissible` 控制（表单填了一半时该关掉它）。
 * 传 `open` 而不是 `{open && <Modal/>}`，否则退场动画会被父组件的卸载吃掉。
 */
export default function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  dismissible = true,
  wide = false,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  dismissible?: boolean;
  wide?: boolean;
}) {
  const [shown, setShown] = useState(open);
  const panel = useRef<HTMLDivElement>(null);
  const restore = useRef<Element | null>(null);

  useEffect(() => {
    if (open) {
      setShown(true);
      restore.current = document.activeElement;
      // 焦点进弹窗，键盘用户不至于按 Tab 摸到背后的页面
      window.setTimeout(() => panel.current?.focus(), 0);
      return;
    }
    if (!shown) return;
    const t = window.setTimeout(() => setShown(false), 200);
    return () => window.clearTimeout(t);
  }, [open, shown]);

  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dismissible) {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
      if (!open) panel.current?.blur();
    };
  }, [shown, open, dismissible, onClose]);

  useEffect(() => {
    return () => {
      if (restore.current instanceof HTMLElement) restore.current.focus();
    };
  }, []);

  if (!shown) return null;
  return createPortal(
    <div
      className="fade-in fixed inset-0 z-50 grid place-items-center overflow-y-auto p-4"
      style={{ background: "var(--color-overlay)" }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget && dismissible) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : undefined}
        tabIndex={-1}
        className={`pop-in card w-full ${wide ? "max-w-3xl" : "max-w-lg"} p-6 outline-none`}
      >
        <header className="mb-4 flex items-start justify-between gap-4">
          <h2 className="text-h1 font-bold text-ink-1">{title}</h2>
          {dismissible && (
            <button
              type="button"
              aria-label="关闭"
              onClick={onClose}
              className="-mr-1 -mt-1 rounded-tag px-2 py-1 text-ink-2 transition-colors hover:bg-ink-1/10 hover:text-ink-1"
            >
              ✕
            </button>
          )}
        </header>
        <div className="min-h-0">{children}</div>
        {footer && <footer className="mt-6 flex flex-wrap justify-end gap-2">{footer}</footer>}
      </div>
    </div>,
    document.body
  );
}
