// 成绩卡片出图（升级计划 4.3）。布局算在 utils/shareCard.ts，这里只负责画、存、分享。
import { useEffect, useRef, useState } from "react";
import { CARD_H, CARD_W, type CardSpec, type ShareLayout } from "../utils/shareCard";
import { paintShareCard } from "../utils/shareCardPaint";
import Modal from "./Modal";

function filename(spec: CardSpec): string {
  const d = new Date();
  const day = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  return `100ls-${spec.kind}-${day}.png`;
}

export default function ShareCard({ spec, onClose }: { spec: CardSpec; onClose: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [layout, setLayout] = useState<ShareLayout | null>(null);

  useEffect(() => {
    const ctx = canvasRef.current?.getContext("2d");
    if (!ctx) {
      setError("这台浏览器不支持 canvas，无法出图");
      return;
    }
    try {
      setLayout(paintShareCard(ctx, spec));
    } catch {
      setError("绘制失败，请重试");
    }
  }, [spec]);

  async function toPng(): Promise<Blob | null> {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    return new Promise((resolve) => canvas.toBlob((b) => resolve(b), "image/png"));
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const blob = await toPng();
      if (!blob) {
        setError("导出失败：浏览器没有返回图片");
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename(spec);
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
    } finally {
      setBusy(false);
    }
  }

  // Web Share API 的文件通道只在移动浏览器上普遍可用；不可用时只留「保存图片」。
  const canShare =
    typeof navigator === "object" &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function" &&
    typeof File === "function";

  async function share() {
    setBusy(true);
    setError(null);
    try {
      const blob = await toPng();
      if (!blob) {
        setError("导出失败：浏览器没有返回图片");
        return;
      }
      const file = new File([blob], filename(spec), { type: "image/png" });
      if (!navigator.canShare?.({ files: [file] })) {
        setError("这台设备不能直接分享图片，已改为保存到相册");
        await save();
        return;
      }
      await navigator.share({
        files: [file],
        title: "100LS 学习成绩卡",
        text: `${spec.title} · ${spec.subtitle}`,
      });
    } catch (e) {
      // 用户取消分享面板不是错误
      if ((e as Error)?.name !== "AbortError") setError("分享未完成，可改用保存图片");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={
        <span className="flex items-baseline gap-3">
          成绩卡片
          <span className="text-xs font-normal text-ink-2">1080 × 1350 · PNG</span>
        </span>
      }
    >
      <div className="space-y-3">
        <canvas
          ref={canvasRef}
          className="w-full rounded-xl border border-ink-1/15"
          style={{ aspectRatio: `${CARD_W} / ${CARD_H}` }}
          aria-label={`${spec.title}：${spec.subtitle}`}
        />
        {layout && layout.dropped.length > 0 && (
          <p className="text-[11px] text-amber2">
            卡片放不下，已略过：{layout.dropped.slice(0, 4).join("、")}
            {layout.dropped.length > 4 ? ` 等 ${layout.dropped.length} 项` : ""}
          </p>
        )}
        {error && <p className="text-[11px] text-rose-400">{error}</p>}
        <div className="flex gap-2">
          <button className="btn-primary flex-1 !py-2 text-sm" onClick={save} disabled={busy}>
            保存图片
          </button>
          {canShare && (
            <button className="btn-mint flex-1 !py-2 text-sm" onClick={share} disabled={busy}>
              分享给朋友
            </button>
          )}
        </div>
        <p className="text-[11px] leading-snug text-ink-2">
          卡上每个数字都取自成长记录与离线评分，不掺估算；断网时仍可出图。
        </p>
      </div>
    </Modal>
  );
}
