"""依據 assets/passport/icon-master.png 產出既有 5 張跨平台 PWA 規範圖示。"""

import math
import os
from PIL import Image, ImageDraw

TARGET_BG_RGB = (246, 243, 236)  # #f6f3ec
TARGET_BG_RGBA = (246, 243, 236, 255)
STROKE_COLOR_RGBA = (186, 178, 164, 110)
TARGET_DIR = "assets/passport"
MASTER_PATH = os.path.join(TARGET_DIR, "icon-master.png")


def make_rounded_mask(size: int, radius: int) -> Image.Image:
    """以 4 倍超取樣繪製平滑圓角遮罩。"""
    scale = 4
    hi_size = size * scale
    mask = Image.new("L", (hi_size, hi_size), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle(
        [0, 0, hi_size - 1, hi_size - 1],
        radius=radius * scale,
        fill=255,
    )
    return mask.resize((size, size), Image.Resampling.LANCZOS)


def make_inner_stroke(size: int, radius: int, stroke_width: int) -> Image.Image:
    """以 4 倍超取樣繪製柔和暖石色內描邊，避免淺米白圖示在純白背景隱形。"""
    scale = 4
    hi_size = size * scale
    hi_stroke = stroke_width * scale
    layer = Image.new("RGBA", (hi_size, hi_size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    inset = hi_stroke // 2
    draw.rounded_rectangle(
        [inset, inset, hi_size - 1 - inset, hi_size - 1 - inset],
        radius=max(1, radius * scale - inset),
        outline=STROKE_COLOR_RGBA,
        width=hi_stroke,
    )
    return layer.resize((size, size), Image.Resampling.LANCZOS)


def crop_square_centered(img: Image.Image, cx: int, cy: int, crop_size: int) -> Image.Image:
    half = crop_size // 2
    return img.crop((cx - half, cy - half, cx - half + crop_size, cy - half + crop_size))


def apply_radial_feather(img: Image.Image, r_in: float, r_out: float) -> Image.Image:
    """對外緣套用平滑餘弦徑向羽化至精準底色，避免陰影超界與硬切痕跡。"""
    w, h = img.size
    cx = w / 2.0
    cy = h / 2.0
    px = img.load()
    for y in range(h):
        for x in range(w):
            d = math.hypot(x - cx, y - cy)
            if d >= r_out:
                px[x, y] = TARGET_BG_RGBA
            elif d > r_in:
                t = (d - r_in) / (r_out - r_in)
                weight = 0.5 * (1.0 - math.cos(math.pi * t))
                r, g, b, _ = px[x, y]
                nr = int(round(r * (1.0 - weight) + TARGET_BG_RGB[0] * weight))
                ng = int(round(g * (1.0 - weight) + TARGET_BG_RGB[1] * weight))
                nb = int(round(b * (1.0 - weight) + TARGET_BG_RGB[2] * weight))
                px[x, y] = (nr, ng, nb, 255)
            else:
                r, g, b, _ = px[x, y]
                px[x, y] = (r, g, b, 255)
    return img


def build_rounded_icon(
    master: Image.Image,
    size: int,
    radius: int,
    stroke_width: int,
    crop_size: int = 820,
    cy: int = 518,
) -> Image.Image:
    cropped = crop_square_centered(master, 512, cy, crop_size).convert("RGBA")
    canvas = cropped.resize((size, size), Image.Resampling.LANCZOS)
    stroke_layer = make_inner_stroke(size, radius, stroke_width)
    canvas = Image.alpha_composite(canvas, stroke_layer)
    mask = make_rounded_mask(size, radius)
    canvas.putalpha(mask)
    return canvas


def build_maskable_icon(
    master: Image.Image,
    size: int,
    scaled_size: int,
    paste_pos: tuple[int, int],
    r_in: float,
    r_out: float,
) -> Image.Image:
    canvas = Image.new("RGBA", (size, size), TARGET_BG_RGBA)
    resized = master.resize((scaled_size, scaled_size), Image.Resampling.LANCZOS).convert("RGBA")
    canvas.paste(resized, paste_pos)
    return apply_radial_feather(canvas, r_in, r_out)


def build_apple_touch_icon(master: Image.Image, size: int = 180, crop_size: int = 860, cy: int = 518) -> Image.Image:
    cropped = crop_square_centered(master, 512, cy, crop_size).convert("RGB")
    return cropped.resize((size, size), Image.Resampling.LANCZOS)


def inspect_icon(label: str, img: Image.Image, kind: str) -> None:
    w, h = img.size
    cx, cy = w / 2.0, h / 2.0
    px = img.load()
    max_r = 0.0
    transparent_count = 0

    for y in range(h):
        for x in range(w):
            p = px[x, y]
            if img.mode == "RGBA":
                r, g, b, a = p
                if a < 255:
                    transparent_count += 1
            else:
                r, g, b = p
                a = 255

            if kind == "maskable":
                if (r, g, b) != TARGET_BG_RGB:
                    max_r = max(max_r, math.hypot(x - cx, y - cy))
            else:
                if a > 0 and (r, g, b) != TARGET_BG_RGB:
                    max_r = max(max_r, math.hypot(x - cx, y - cy))

    pct = (max_r / w) * 100.0
    print(f"- {label}: {w}x{h} {img.mode}, max_r={max_r:.2f}px ({pct:.1f}%), transparent_px={transparent_count}")


def main() -> None:
    os.makedirs(TARGET_DIR, exist_ok=True)
    master = Image.open(MASTER_PATH).convert("RGBA")

    outputs = [
        ("icon-512.png", build_rounded_icon(master, 512, 112, 2), "any"),
        ("icon-192.png", build_rounded_icon(master, 192, 42, 1), "any"),
        ("icon-maskable-512.png", build_maskable_icon(master, 512, 466, (23, 22), 184.0, 200.0), "maskable"),
        ("icon-maskable-192.png", build_maskable_icon(master, 192, 175, (8, 8), 69.0, 75.0), "maskable"),
        ("apple-touch-icon.png", build_apple_touch_icon(master, 180, 860, 518), "apple"),
    ]

    print(f"Generating {len(outputs)} PWA icons in {TARGET_DIR}:")
    for filename, img, kind in outputs:
        out_path = os.path.join(TARGET_DIR, filename)
        img.save(out_path, "PNG")
        inspect_icon(filename, img, kind)

    print("All 5 PWA icons successfully generated.")


if __name__ == "__main__":
    main()
