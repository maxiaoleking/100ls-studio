import Modal from "./Modal";

export interface Shortcut {
  keys: string[];
  what: string;
}

/** 让「?」这件事看得见：不点按钮的人也不会错过快捷键表。 */
export function ShortcutHint({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      className="btn-ghost !px-2.5 !py-1 text-xs"
      onClick={onClick}
      title="查看全部键盘快捷键（也可以直接按 ?）"
    >
      ⌨ 快捷键 <kbd className="font-mono">?</kbd>
    </button>
  );
}

/** 快捷键浮层（升级计划 5.6）：`?` 唤出，Esc 关闭。 */
export default function ShortcutHelp({
  open,
  onClose,
  title = "键盘快捷键",
  shortcuts,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  shortcuts: Shortcut[];
}) {
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <ul className="space-y-2">
        {shortcuts.map((s) => (
          <li key={s.what} className="flex items-center justify-between gap-4">
            <span className="flex gap-1">
              {s.keys.map((k) => (
                <kbd
                  key={k}
                  className="rounded-tag border border-line bg-canvas-sunken px-2 py-0.5 font-mono text-xs text-ink-1"
                >
                  {k}
                </kbd>
              ))}
            </span>
            <span className="text-sm text-ink-2">{s.what}</span>
          </li>
        ))}
      </ul>
      <p className="mt-4 text-[11px] leading-snug text-ink-2">
        输入框内不触发快捷键；再按 <kbd className="font-mono">?</kbd> 或 Esc 关闭本浮层。
      </p>
    </Modal>
  );
}
