import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

/**
 * 抽屉（升级计划 5.5）：手机上从底部拉起（句表、「我的」），平板上从右侧滑出（句表）。
 * 与 Modal 的分工是「贴边」而不是居中 —— 拇指区在屏幕下沿，居中弹窗会把主操作顶到手够不着的地方。
 * 传 `open` 而不是 `{open && <Sheet/>}`，否则退场动画会被父组件的卸载吃掉。
 */
export default function Sheet({
  open,
  onClose,
  title,
  side = "bottom",
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  side?: "bottom" | "right";
  children: ReactNode;
  footer?: ReactNode;
}) {
  const [shown, setShown] = useState(open);
  const panel = useRef<HTMLDivElement>(null);
  const restore = useRef<Element | null>(null);

  useEffect(() => {
    if (open) {
      setShown(true);
      restore.current = document.activeElement;
      window.setTimeout(() => panel.current?.focus(), 0);
      return;
    }
    if (!shown) return;
    const t = window.setTimeout(() => setShown(false), 220);
    return () => window.clearTimeout(t);
  }, [open, shown]);

  useEffect(() => {
    if (!shown) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown, onClose]);

  useEffect(() => () => {
    if (restore.current instanceof HTMLElement) restore.current.focus();
  }, []);

  if (!shown) return null;
  const edge =
    side === "bottom"
      ? "inset-x-0 bottom-0 rounded-t-lg max-h-[80vh] pb-[env(safe-area-inset-bottom)]"
      : "inset-y-0 right-0 w-[min(22rem,88vw)] rounded-l-lg max-h-none";
  const slide =
    side === "bottom" ? (open ? "translate-y-0" : "translate-y-full") : open ? "translate-x-0" : "translate-x-full";
  return createPortal(
    <div
      className="fade-in fixed inset-0 z-40"
      style={{ background: "var(--color-overlay)" }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === "string" ? title : undefined}
        tabIndex={-1}
        className={`card absolute flex ${edge} ${slide} flex-col outline-none transition-transform duration-base`}
      >
        <button
          type="button"
          onClick={onClose}
          aria-label="收起"
          className="flex h-8 w-full shrink-0 items-center justify-center max-lg:h-12"
        >
          {/* 视觉上是根细把手，命中区整条抽屉宽（拇指区 5.5） */}
          <span className="h-1.5 w-12 rounded-full bg-ink-1/20" />
        </button>
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-ink-1/10 px-4 pb-3">
          <h2 className="truncate text-sm font-bold text-ink-hi">{title}</h2>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="-mr-2 min-h-10 rounded-tag px-3 py-1 text-ink-2 transition-colors hover:bg-ink-1/10 hover:text-ink-1 max-lg:min-h-12"
          >
            ✕
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">{children}</div>
        {footer && <div className="shrink-0 border-t border-ink-1/10 px-4 py-3">{footer}</div>}
      </div>
    </div>,
    document.body
  );
}
