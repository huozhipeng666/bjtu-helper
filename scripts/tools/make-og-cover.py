"""生成首页的社交分享封面图（Open Graph image，1200x630）。

用途：把链接发到微信 / QQ / 论坛时，卡片右侧的缩略图。没有它，分享出去就是一条干巴巴的
纯文字链接 —— 这是"看起来像不像正经产品"的门槛之一。

为什么用脚本生成而不是手工做图：
  标语一改就要重做，脚本只改一行文案就能重跑；尺寸、留白、配色也不会走样。
  依赖只有 Pillow（本机已装），不需要任何设计工具。

字体：中文用系统自带的微软雅黑（C:/Windows/Fonts/msyhbd.ttc）。
  刻意不下载 Web 字体 —— 一次性的图片生成，没必要为它引入字体文件依赖。

用法：
  python scripts/make-og-cover.py
输出：web/public/og-cover.png
"""

from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

# ---------- 与 landing.css 保持一致的品牌色（改这里要和 landing.css 同步） ----------
BG = (14, 16, 19)            # --lp-bg 深色主题底
ACCENT = (60, 164, 140)      # --lp-accent
TEXT = (238, 241, 245)       # --lp-text
TEXT_2 = (154, 163, 174)     # --lp-text-2
TEXT_3 = (100, 109, 122)     # --lp-text-3

W, H = 1200, 630
FONT_DIR = Path("C:/Windows/Fonts")
FONT_BOLD = FONT_DIR / "msyhbd.ttc"
FONT_REG = FONT_DIR / "msyh.ttc"

OUT = Path(__file__).resolve().parent.parent / "web" / "public" / "og-cover.png"


def font(path: Path, size: int) -> ImageFont.FreeTypeFont:
    if not path.exists():
        raise SystemExit(f"缺少字体文件：{path}")
    # .ttc 是多字重集合，index=0 取第一个（微软雅黑常规/粗体）
    return ImageFont.truetype(str(path), size, index=0)


def main() -> None:
    img = Image.new("RGB", (W, H), BG)
    draw = ImageDraw.Draw(img)

    # 极淡的双色氛围（与线上首页同一套语言，但只是静态图，不影响首屏成本）
    glow = Image.new("RGB", (W, H), BG)
    gd = ImageDraw.Draw(glow)
    gd.ellipse([-160, H - 300, 420, H + 220], fill=(24, 66, 57))
    gd.ellipse([W - 380, -180, W + 200, 300], fill=(52, 44, 24))
    img = Image.blend(img, glow, 0.5)
    draw = ImageDraw.Draw(img)

    pad = 84

    # 顶部品牌区：色块 + 名称
    draw.rounded_rectangle([pad, pad, pad + 56, pad + 56], radius=16, fill=ACCENT)
    f_mark = font(FONT_BOLD, 34)
    draw.text((pad + 28, pad + 28), "交", font=f_mark, fill=(6, 18, 15), anchor="mm")
    f_brand = font(FONT_BOLD, 30)
    draw.text((pad + 74, pad + 28), "交大小助手", font=f_brand, fill=TEXT, anchor="lm")

    # 主标语（两行，第二行用强调色）
    f_h1 = font(FONT_BOLD, 68)
    y = 236
    draw.text((pad, y), "课表、DDL、考试", font=f_h1, fill=TEXT)
    draw.text((pad, y + 92), "一个页面全管住。", font=f_h1, fill=ACCENT)

    # 副标题
    f_sub = font(FONT_REG, 28)
    draw.text((pad, y + 208), "用学号一键导入本学期课表，作业与考试自动倒计时", font=f_sub, fill=TEXT_2)

    # 底部卖点
    f_foot = font(FONT_REG, 24)
    draw.text((pad, H - pad), "免费使用 · 免注册即可上手 · 支持 Android App", font=f_foot, fill=TEXT_3)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    img.save(OUT, "PNG", optimize=True)
    print(f"已生成 {OUT}  （{W}x{H}, {OUT.stat().st_size / 1024:.0f} KB）")


if __name__ == "__main__":
    sys.exit(main())
