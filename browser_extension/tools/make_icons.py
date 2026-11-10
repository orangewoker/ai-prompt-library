"""生成扩展图标：品牌蓝渐变圆角底 + 白色「采集」菱形符号。"""

from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "icons"
OUT.mkdir(parents=True, exist_ok=True)

SIZE = 512
TOP = (47, 111, 237)
BOTTOM = (31, 157, 255)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def rounded_mask(size, radius):
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def build():
    gradient = Image.new("RGB", (SIZE, SIZE))
    draw = ImageDraw.Draw(gradient)
    for y in range(SIZE):
        draw.line((0, y, SIZE, y), fill=lerp(TOP, BOTTOM, y / (SIZE - 1)))

    canvas = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    canvas.paste(gradient, (0, 0), rounded_mask(SIZE, radius=int(SIZE * 0.22)))

    overlay = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    pen = ImageDraw.Draw(overlay)
    cx, cy = SIZE / 2, SIZE / 2
    half = SIZE * 0.26
    thickness = int(SIZE * 0.085)

    # 菱形（提示词「采集」符号）
    pen.line([(cx, cy - half), (cx + half, cy), (cx, cy + half), (cx - half, cy), (cx, cy - half)],
             fill=(255, 255, 255, 255), width=thickness, joint="curve")
    # 四角小方块，暗示「采集点」
    dot = int(SIZE * 0.055)
    for dx, dy in ((-1, -1), (1, -1), (-1, 1), (1, 1)):
        px, py = cx + dx * half * 0.42, cy + dy * half * 0.42
        pen.ellipse((px - dot, py - dot, px + dot, py + dot), fill=(255, 255, 255, 235))

    canvas = Image.alpha_composite(canvas, overlay)
    return canvas


def main():
    master = build()
    for size in (16, 32, 48, 128, 256):
        master.resize((size, size), Image.Resampling.LANCZOS).save(OUT / f"icon{size}.png")
    print("icons written to", OUT)
    for path in sorted(OUT.glob("*.png")):
        print(" ", path.name, path.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
