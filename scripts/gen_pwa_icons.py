#!/usr/bin/env python3
"""生成 PWA 图标（升级计划 3.4）：沿用应用内 logo——glow→mint 斜向渐变方块 + 「100」黑字。

产物直接提交进 frontend/public/icons，重跑只在换 logo 时需要：
    python3 scripts/gen_pwa_icons.py
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

GLOW = (109, 139, 255)  # tailwind glow.DEFAULT
MINT = (61, 220, 151)  # tailwind mint
NIGHT = (7, 9, 18)  # tailwind night.950
OUT = Path(__file__).resolve().parent.parent / "frontend" / "public" / "icons"
FONT = "/System/Library/Fonts/Supplemental/Arial Black.ttf"


def gradient(size: int) -> Image.Image:
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * size - 2)
            px[x, y] = tuple(round(a + (b - a) * t) for a, b in zip(GLOW, MINT))
    return img


def text(img: Image.Image, size: int, point: int, fill: tuple[int, int, int], dy: int = 0) -> Image.Image:
    font = ImageFont.truetype(FONT, point)
    draw = ImageDraw.Draw(img)
    box = draw.textbbox((0, 0), "100", font=font)
    w, h = box[2] - box[0], box[3] - box[1]
    draw.text(((size - w) / 2 - box[0], (size - h) / 2 - box[1] + dy), "100", font=font, fill=fill)
    return img


def rounded(img: Image.Image, size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size - 1, size - 1], radius, fill=255)
    out = img.convert("RGBA")
    out.putalpha(mask)
    return out


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for size in (192, 512):
        text(gradient(size), size, round(size * 0.34), NIGHT).save(OUT / f"maskable-{size}.png")
        rounded(text(gradient(size), size, round(size * 0.34), NIGHT), size, round(size * 0.215)).save(
            OUT / f"icon-{size}.png"
        )
    touch = Image.new("RGB", (180, 180), NIGHT)
    text(touch, 180, 62, GLOW).save(OUT / "apple-touch-icon.png")
    print("wrote", *[str(p) for p in sorted(OUT.glob("*.png"))])


if __name__ == "__main__":
    main()
