"""渲染 content.js 里的蓝色圆形按钮预览，确认是实心 + 仅边缘微光、无大范围光晕。

按 CSS 规格 1:1 复刻：36px 直径、linear-gradient(135deg,#2f6fed,#1f9dff)、
inset 1px 白色描边、0 0 6px 蓝色微光、居中白色「采集」。
"""

from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons" / "preview-button.png"
S = 620
CELL = 150
IMG_BG = (196, 170, 130)


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def find_font(size):
    candidates = [
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\msyhbd.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
        r"C:\Windows\Fonts\simsun.ttc",
    ]
    for path in candidates:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def build_button(scale):
    """36px 逻辑尺寸 × scale。"""
    logical = 36
    size = int(logical * scale)
    pad = int(12 * scale)  # 给外发光留空间
    canvas = Image.new("RGBA", (size + pad * 2, size + pad * 2), (0, 0, 0, 0))
    cx = cy = size / 2 + pad

    # 边缘微光：0 0 6px rgba(47,111,237,.45)
    glow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    g = ImageDraw.Draw(glow)
    glow_r = size / 2
    g.ellipse((cx - glow_r, cy - glow_r, cx + glow_r, cy + glow_r), fill=(47, 111, 237, 115))
    glow = glow.filter(ImageFilter.GaussianBlur(radius=6 * scale / 2))
    canvas = Image.alpha_composite(canvas, glow)

    # 主体：对角渐变
    grad = Image.new("RGB", (size, size))
    gd = ImageDraw.Draw(grad)
    total = size * 2
    for i in range(total):
        gd.line((i, 0, 0, i), fill=lerp((47, 111, 237), (31, 157, 255), i / (total - 1)), width=2)
    grad = grad.resize((size, size), Image.Resampling.BILINEAR)

    body = Image.new("L", (size, size), 0)
    ImageDraw.Draw(body).ellipse((0, 0, size - 1, size - 1), fill=255)
    canvas.paste(grad, (pad, pad), body)

    # inset 1px 白色描边 rgba(255,255,255,.22)
    ring = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(ring).ellipse(
        (0, 0, size - 1, size - 1), outline=(255, 255, 255, 56), width=max(1, int(scale))
    )
    canvas = Image.alpha_composite(canvas, Image.new("RGBA", canvas.size, (0, 0, 0, 0)))
    tmp = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    tmp = Image.alpha_composite(tmp, ring)
    canvas.paste(tmp, (pad, pad), tmp)

    # 文字「采集」
    text = "采集"
    font = find_font(int(size * 0.34))
    layer = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    ld = ImageDraw.Draw(layer)
    box = ld.textbbox((0, 0), text, font=font)
    tw, th = box[2] - box[0], box[3] - box[1]
    ld.text((cx - tw / 2 - box[0], cy - th / 2 - box[1]), text, font=font, fill=(255, 255, 255, 255))
    return Image.alpha_composite(canvas, layer)


def main():
    canvas = Image.new("RGB", (S, S), (58, 58, 60))
    left, top, w, h = 90, 90, 420, 420
    ImageDraw.Draw(canvas).rectangle((left, top, left + w, top + h), fill=IMG_BG)
    # 白色底对照，检验在浅色背景上是否干净
    ImageDraw.Draw(canvas).rectangle((left, top + h - 90, left + w, top + h), fill=(255, 255, 255))

    for scale in (2.6, 3.4, 4.2):
        btn = build_button(scale)
        logical = int(36 * scale)          # 按钮本体尺寸
        margin = int(8 * scale)            # positionFor 里的 8px 内边距
        pad = (btn.width - logical) // 2   # 发光预留的四周留白
        # 复刻 positionFor: left = rect.right - size - margin, top = rect.top + margin
        btn_right = left + w - margin
        btn_top = top + margin
        # 粘贴时减去留白，使按钮本体右边缘 / 上边缘对齐到计算出的位置
        px = btn_right - logical - pad
        py = btn_top - pad
        canvas.paste(btn, (px, py), btn)
        # 调试框：标出按钮本体的实际边界
        ImageDraw.Draw(canvas).rectangle(
            (btn_right - logical, btn_top, btn_right, btn_top + logical),
            outline=(255, 0, 0), width=2,
        )

    canvas.save(OUT)
    print("wrote", OUT)


if __name__ == "__main__":
    main()
