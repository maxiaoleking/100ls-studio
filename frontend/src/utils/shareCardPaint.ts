// canvas 绘制器（升级计划 4.3）：只做「把 layout 画出来」这一件事，
// 单独成文件是为了能被 Node 用假 ctx 跑一遍，验绘制调用本身而不是只验布局。

import {
  CARD_COLOR,
  CARD_H,
  CARD_W,
  layoutShareCard,
  type CardSpec,
  type Measure,
  type ShareLayout,
} from "./shareCard.ts";

export interface PaintContext {
  canvas: { width: number; height: number };
  font: string;
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  save(): void;
  restore(): void;
  measureText(text: string): { width: number };
  fillRect(x: number, y: number, w: number, h: number): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): CanvasGradient;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arcTo(x: number, y: number, x2: number, y2: number, r: number): void;
  closePath(): void;
  fill(): void;
  stroke(): void;
  fillText(text: string, x: number, y: number): void;
}

const DPR = 2; // 固定 2 倍图：手机上放大不糊，出图尺寸也不随屏幕 dpr 漂移

function roundRectPath(
  ctx: PaintContext,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

export function paintShareCard(ctx: PaintContext, spec: CardSpec): ShareLayout {
  ctx.canvas.width = CARD_W * DPR;
  ctx.canvas.height = CARD_H * DPR;
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);

  const measure: Measure = (text, font) => {
    ctx.save();
    ctx.font = font;
    const w = ctx.measureText(text).width;
    ctx.restore();
    return w;
  };

  const bg = ctx.createLinearGradient(0, 0, CARD_W * 0.35, CARD_H);
  bg.addColorStop(0, CARD_COLOR.bgTop);
  bg.addColorStop(1, CARD_COLOR.bgBottom);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  // 右上角一圈品牌色光晕，纯色底在手机上太闷
  const halo = ctx.createRadialGradient(CARD_W * 0.82, CARD_H * 0.12, 0, CARD_W * 0.82, CARD_H * 0.12, CARD_W * 0.6);
  halo.addColorStop(0, "rgba(109,139,255,0.22)");
  halo.addColorStop(1, "rgba(109,139,255,0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, CARD_W, CARD_H);

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  const layout = layoutShareCard(spec, measure);
  for (const item of layout.items) {
    if (item.type === "text") {
      ctx.font = item.font;
      ctx.fillStyle = item.color;
      ctx.textAlign = item.align;
      ctx.fillText(item.text, item.x, item.baseline);
      ctx.textAlign = "left";
    } else if (item.type === "line") {
      ctx.strokeStyle = item.color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(item.x, item.y);
      ctx.lineTo(item.x + item.w, item.y);
      ctx.stroke();
    } else if (item.w > 0 && item.h > 0) {
      ctx.fillStyle = item.color;
      roundRectPath(ctx, item.x, item.y, item.w, item.h, item.radius);
      ctx.fill();
    }
  }
  return layout;
}
