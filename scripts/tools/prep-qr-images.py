"""把收款码 / QQ 群码处理成站点可直接引用的静态资源。

为什么需要脚本而不是手工另存：
  1. 原图是手机截图（1080×1619 / 1156×2055，各约 130~150 KB），直接放上站点会让
     首页体积暴涨 —— 首页目前 gzip 后只有约 10 KB，几张原图就是它的几十倍。
  2. 二维码必须保留足够像素：屏幕上的二维码是"被摄像头扫描的"，缩得太小会扫不出来。
     所以不能像普通配图那样一味压缩，要在体积与可扫描性之间取平衡。
  3. PNG / JPEG 谁更小要实测 —— 二维码是大面积纯色高对比图，PNG 常常反而更省，
     而 JPEG 的振铃失真会啃掉二维码的边缘。脚本两种都生成、取更小的那个。
  4. 群码截图四周有大片纯黑留白（1156×2055 里卡片只占 940×1175），必须按卡片
     边界裁掉，否则首页上二维码只有容器一半宽，扫起来费劲。裁剪框见 CROP。

用法：
  python scripts/prep-qr-images.py
输出：
  web/public/qr/alipay-tip.<png|jpg>     支付宝收款码（打赏用）
  web/public/qr/qq-group.<png|jpg>       QQ 群码（联系用）
"""

from __future__ import annotations

import io
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / ".workbuddy" / "assets-src"
OUT_DIR = ROOT / "web" / "public" / "qr"

# 目标宽度：展示尺寸约 220px，按 2x~3x 屏幕给到 640px。
# 二维码在图中约占 78% 宽度（裁掉黑边后）→ 实际约 500px，扫屏足够（模块边长 > 9px）。
TARGET_W = 640

# 群码原图整张是黑底 + 居中卡片；裁到卡片外沿再留 6px 黑边，圆角能自然过渡。
# 实测边界：x 108..1047，y 335..1509（1156×2055 原图）。
QQ_GROUP_CROP = (102, 329, 1054, 1516)

JOBS = [
    ("alipay-tip-src.jpg", "alipay-tip", "支付宝收款码", None),
    ("qq-group-src.jpg", "qq-group", "QQ 群码", QQ_GROUP_CROP),
]


def save_smaller(img: Image.Image, stem: str, label: str) -> None:
    """PNG 与 JPEG 都编码一遍，落盘更小的那个（二维码别用有损压缩硬啃体积）。"""
    candidates: list[tuple[str, bytes]] = []

    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="PNG", optimize=True)
    candidates.append(("png", buf.getvalue()))

    buf = io.BytesIO()
    img.convert("RGB").save(buf, format="JPEG", quality=88, optimize=True, progressive=True)
    candidates.append(("jpg", buf.getvalue()))

    ext, data = min(candidates, key=lambda c: len(c[1]))
    sizes = "，".join(f"{e.upper()} {len(d) / 1024:.0f}KB" for e, d in candidates)
    out = OUT_DIR / f"{stem}.{ext}"
    out.write_bytes(data)
    print(f"  {label:<10} → {out.name}  {len(data) / 1024:.0f}KB  （{sizes}）")


def main() -> None:
    if not SRC_DIR.exists():
        raise SystemExit(f"找不到原图目录：{SRC_DIR}")

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    print(f"输出目录：{OUT_DIR.relative_to(ROOT)}")

    for src_name, stem, label, crop in JOBS:
        src = SRC_DIR / src_name
        if not src.exists():
            print(f"  ⚠ 缺原图，跳过：{src_name}")
            continue
        img = Image.open(src)
        if crop is not None:
            img = img.crop(crop)
        if img.width > TARGET_W:
            ratio = TARGET_W / img.width
            img = img.resize((TARGET_W, round(img.height * ratio)), Image.LANCZOS)
        save_smaller(img, stem, label)

    print("\n提示：首页引用时务必带 loading=\"lazy\" —— 这两张图在页面底部，不这么做会拖慢首屏。")


if __name__ == "__main__":
    sys.exit(main())
