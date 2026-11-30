#!/usr/bin/env python3
"""把 web/public/shots/ 下的落地页截图从 PNG 转成 WebP（同名 .webp，保留 PNG 兜底）。

为什么做这件事：
  - landing.html 首屏的 week.png 是 LCP 图（fetchpriority="high"），
    它和下方两张界面截图（schedule / ddl）都是 UI 截图：大面积纯色背景 + 细文字 + 硬边缘。
    这类图正是 PNG 编码效率最差的场景 —— PNG 只做无损熵编码，对"色块多、渐变少"的
    截图几乎压不动，166~248 KB 的体积基本是白给。
  - WebP 有损（VP8）在这种内容上通常能压到原体积的 30%~45%，肉眼几乎看不出差别，
    首屏 LCP 的字节数直接砍掉一多半。
  - 但 WebP 不是所有环境都认（老 Safari / 某些 WebView / 部分代理会改写 Content-Type），
    所以**不删除 PNG**：HTML 用 <picture> + <source type="image/webp">，
    支持的浏览器取 WebP，其余自动回落到 PNG。

为什么保持原始像素尺寸：
  - <img> 上写的 width="390" height="844" 是 CSS 像素（用于占位防 CLS），
    而文件本身是 2x 截图（780x1688），供高 DPI 屏幕使用。缩放会直接让 Retina 变糊，
    所以这里只换编码，不动分辨率。

为什么 quality=82 / method=6：
  - 82 是截图类内容的经验甜点：再高体积涨得快、再低文字边缘开始出彩色噪点；
  - method=6 是 libwebp 最慢但压得最小的档位，这是构建期一次性任务，慢一点无所谓；
  - exact=False（默认）允许清理透明边缘像素，对不透明截图无影响。

幂等性：
  直接覆盖同名 .webp 输出，重复运行结果一致（同样的输入 + 同样的参数 → 同样的字节）。

用法（仓库根目录）：
    python scripts/shots-to-webp.py
依赖：Pillow（DSH 运行时已内置）
"""

from __future__ import annotations

import sys
from pathlib import Path

try:
    from PIL import Image
except ImportError:  # pragma: no cover
    print("Pillow is required: pip install Pillow", file=sys.stderr)
    raise SystemExit(1)

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "web" / "public" / "shots"

QUALITY = 82   # 有损质量：截图类内容 82 是体积/观感的甜点
METHOD = 6     # libwebp 压缩档位 0~6，6 最慢但最小


def human(n: int) -> str:
    """体积格式化：与 gen-pwa-icons.py 保持一致的 KB 口径。"""
    return f"{n / 1024:.1f} KB"


def convert(png: Path) -> tuple[int, int, tuple[int, int]] | None:
    """把一张 PNG 转成同名 WebP，返回 (原体积, 新体积, 尺寸)；失败返回 None。"""
    webp = png.with_suffix(".webp")

    with Image.open(png) as im:
        # 记录尺寸，转换后用于自检 —— 这里绝不能缩放
        size = im.size
        # 截图是 RGB；若将来出现调色板/灰度图，统一成 RGB(A) 让 libwebp 走同一条路径
        if im.mode not in ("RGB", "RGBA"):
            im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
        # quality/method 见文件头说明；显式写 format，避免依赖扩展名推断
        im.save(webp, "WEBP", quality=QUALITY, method=METHOD)

    # 自检：尺寸必须与源 PNG 完全一致，否则说明 Pillow 动了分辨率
    with Image.open(webp) as out:
        if out.size != size:
            print(
                f"[!!] {webp.name} size mismatch: {out.size} != {size}",
                file=sys.stderr,
            )
            return None

    return png.stat().st_size, webp.stat().st_size, size


def main() -> int:
    if not SRC_DIR.is_dir():
        print(f"shots dir not found: {SRC_DIR}", file=sys.stderr)
        return 1

    pngs = sorted(SRC_DIR.glob("*.png"))
    if not pngs:
        print(f"no .png found in {SRC_DIR}", file=sys.stderr)
        return 1

    print(f"src: {SRC_DIR}")
    print(f"{'file':<18}{'before':>10}{'after':>10}{'saved':>9}{'ratio':>8}  size")
    print("-" * 66)

    total_before = 0
    total_after = 0
    failed = 0

    for png in pngs:
        try:
            result = convert(png)
        except OSError as exc:  # 读不了/写不了就跳过，不要中断其它文件
            print(f"[!!] {png.name}: {exc}", file=sys.stderr)
            failed += 1
            continue

        if result is None:
            failed += 1
            continue

        before, after, size = result
        total_before += before
        total_after += after
        ratio = after / before * 100
        print(
            f"{png.name:<18}{human(before):>10}{human(after):>10}"
            f"{human(before - after):>9}{ratio:>7.1f}%  {size[0]}x{size[1]}"
        )

    print("-" * 66)
    if total_before:
        print(
            f"{'total':<18}{human(total_before):>10}{human(total_after):>10}"
            f"{human(total_before - total_after):>9}"
            f"{total_after / total_before * 100:>7.1f}%"
        )

    if failed:
        print(f"{failed} file(s) failed", file=sys.stderr)
        return 1
    print("[ok] PNG originals kept as fallback")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
