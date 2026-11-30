#!/usr/bin/env python3
"""生成 PWA 所需的 PNG 图标（web/public/）。

为什么需要这个脚本，而不是只用一张 icon.svg？
  - iOS 的 apple-touch-icon **不支持 SVG**，缺 PNG 时添加到主屏幕会得到一个空白/截图图标；
  - Android/Chrome 的安装弹窗虽然认 SVG，但 maskable 图标必须留出安全区，
    否则被系统裁成圆形/水滴形时 logo 会被切掉边角；
  - 因此需要按用途产出三张 PNG：any(192) / any(512) / maskable(512) + apple-touch(180)。

设计沿用 web/public/icon.svg：深色圆角底 + 青绿学位帽 + 四色课表格子。
所有图形按 512×512 设计坐标绘制，再按目标尺寸缩放；先 4 倍超采样再降采样以获得平滑边缘。

用法（仓库根目录）：
    python scripts/gen-pwa-icons.py
依赖：Pillow（DSH 运行时已内置）
"""

from __future__ import annotations

import sys
from pathlib import Path

try:
    from PIL import Image, ImageDraw
except ImportError:  # pragma: no cover
    print("Pillow is required: pip install Pillow", file=sys.stderr)
    raise SystemExit(1)

OUT_DIR = Path(__file__).resolve().parent.parent / "web" / "public"

# 与 web/public/icon.svg、styles.css 的主题色保持一致
BG = (14, 16, 19, 255)          # #0e1013 应用底色
BORDER = (38, 44, 53, 255)      # #262c35 内描边
ACCENT = (70, 185, 162, 255)    # #46b9a2 主色（青绿）
ACCENT_DARK = (43, 163, 139, 255)  # #2ba38b
TASSEL = (245, 194, 107, 255)   # #f5c26b 流苏
GRID_BG = (29, 33, 40, 255)     # #1d2128 课表格底
BLOCKS = [
    (79, 124, 255, 255),        # #4f7cff
    (70, 185, 162, 255),        # #46b9a2
    (255, 169, 77, 255),        # #ffa94d
    (132, 94, 247, 255),        # #845ef7
]

SS = 4  # 超采样倍数


def draw_logo(d: ImageDraw.ImageDraw, s: float, ox: float, oy: float) -> None:
    """在 512 设计坐标系里画 logo；s=缩放，ox/oy=平移。"""

    def X(x: float) -> float:
        return ox + x * s

    def Y(y: float) -> float:
        return oy + y * s

    # ---- 学位帽：帽顶菱形 ----
    d.polygon(
        [(X(256), Y(126)), (X(424), Y(191)), (X(256), Y(256)), (X(88), Y(191))],
        fill=ACCENT,
    )
    # ---- 帽下帽体 ----
    d.polygon(
        [
            (X(160), Y(226)),
            (X(160), Y(306)),
            (X(352), Y(306)),
            (X(352), Y(226)),
        ],
        fill=ACCENT_DARK,
    )
    # ---- 流苏 ----
    d.line(
        [(X(394), Y(201)), (X(404), Y(266)), (X(392), Y(301))],
        fill=TASSEL,
        width=max(1, int(11 * s)),
        joint="curve",
    )
    r = 13 * s
    d.ellipse([X(392) - r, Y(306) - r, X(392) + r, Y(306) + r], fill=TASSEL)

    # ---- 课表格子（四色块） ----
    d.rounded_rectangle(
        [X(112), Y(326), X(400), Y(416)],
        radius=16 * s,
        fill=GRID_BG,
        outline=BORDER,
        width=max(1, int(5 * s)),
    )
    for gx in (184, 256, 328):
        d.line(
            [(X(gx), Y(326)), (X(gx), Y(416))],
            fill=BORDER,
            width=max(1, int(4 * s)),
        )
    cells = [
        (124, 342, 48, 24, BLOCKS[0]),
        (196, 358, 48, 42, BLOCKS[1]),
        (268, 342, 48, 58, BLOCKS[2]),
        (340, 350, 48, 34, BLOCKS[3]),
    ]
    for cx, cy, cw, ch, color in cells:
        d.rounded_rectangle(
            [X(cx), Y(cy), X(cx + cw), Y(cy + ch)],
            radius=6 * s,
            fill=color,
        )


def render(size: int, *, maskable: bool, rounded: bool) -> Image.Image:
    """渲染一张 size×size 的图标。maskable=True 时按安全区收缩 logo。"""
    big = size * SS
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    if rounded:
        d.rounded_rectangle([0, 0, big - 1, big - 1], radius=big * 0.219, fill=BG)
        inset = big * 0.031
        d.rounded_rectangle(
            [inset, inset, big - 1 - inset, big - 1 - inset],
            radius=big * 0.188,
            outline=BORDER,
            width=max(1, int(big * 0.0156)),
        )
    else:
        d.rectangle([0, 0, big, big], fill=BG)

    # maskable 图标会被系统裁成圆形：把 logo 缩到 62% 并居中，确保落在 80% 安全区内
    scale = 0.62 if maskable else 0.80
    logo_side = big * scale
    s = logo_side / 512.0
    ox = (big - logo_side) / 2.0
    oy = (big - logo_side) / 2.0
    draw_logo(d, s, ox, oy)

    return img.resize((size, size), Image.LANCZOS)


def main() -> int:
    if not OUT_DIR.is_dir():
        print(f"output dir not found: {OUT_DIR}", file=sys.stderr)
        return 1

    outputs = [
        # 文件名, 尺寸, maskable, 圆角
        ("icon-192.png", 192, False, True),
        ("icon-512.png", 512, False, True),
        ("icon-512-maskable.png", 512, True, False),
        # iOS 会自己加圆角，且不接受透明通道，所以用不透明方图
        ("apple-touch-icon.png", 180, False, False),
    ]

    for name, size, maskable, rounded in outputs:
        img = render(size, maskable=maskable, rounded=rounded)
        if name == "apple-touch-icon.png":
            # iOS 不处理透明通道：拍平到不透明底色上
            flat = Image.new("RGB", img.size, BG[:3])
            flat.paste(img, mask=img.getchannel("A"))
            img = flat
        path = OUT_DIR / name
        img.save(path, "PNG", optimize=True)
        # 输出保持纯 ASCII：Windows 控制台默认 GBK，打印 ✓ 之类字符会直接 UnicodeEncodeError
        print(f"[ok] {path.name}  {size}x{size}  {path.stat().st_size / 1024:.1f} KB")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
