"""生成 tabBar 图标（4 组 × 选中/未选中）。

为什么用脚本生成而不是手绘：这些图标是位图（小程序 tabBar 只吃 PNG，不支持 SVG），
需要精确的透明通道与描边粗细；用 8 倍超采样再降采样获得抗锯齿边缘，
比在小画布上直接画要干净得多。

风格对齐网页端 icons.tsx：细描边（stroke）、圆角端点、无填充色块。
"""
import os
from PIL import Image, ImageDraw

OUT = r"D:\应用\微信小程序\images\tab"
SIZE = 81          # tabBar 图标推荐尺寸
SS = 8             # 超采样倍数
W = SIZE * SS

NORMAL = (0x8B, 0x96, 0xA5, 255)
ACTIVE = (0x2F, 0xA3, 0x8C, 255)


def s(v):
    """把 81 基准坐标换算到超采样画布"""
    return v * SS


def canvas():
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    return img, ImageDraw.Draw(img)


def save(img, name):
    img = img.resize((SIZE, SIZE), Image.LANCZOS)
    path = os.path.join(OUT, name)
    img.save(path)
    print("wrote", path)


def line(d, pts, color, width, joint="curve"):
    d.line([(s(x), s(y)) for x, y in pts], fill=color, width=int(width * SS), joint=joint)


def stroke_round(d, pts, color, width):
    """折线 + 两端圆头，模拟 stroke-linejoin/linecap=round"""
    pts_s = [(s(x), s(y)) for x, y in pts]
    d.line(pts_s, fill=color, width=int(width * SS), joint="curve")
    r = width * SS / 2
    for x, y in pts_s:
        d.ellipse([x - r, y - r, x + r, y + r], fill=color)


def rrect(d, box, radius, color, width):
    x0, y0, x1, y1 = [s(v) for v in box]
    d.rounded_rectangle(
        [x0 + width * SS / 2, y0 + width * SS / 2, x1 - width * SS / 2, y1 - width * SS / 2],
        radius=s(radius),
        outline=color,
        width=int(width * SS),
    )


def circle(d, cx, cy, r, color, width):
    d.ellipse(
        [s(cx - r), s(cy - r), s(cx + r), s(cy + r)],
        outline=color,
        width=int(width * SS),
    )


def dot(d, cx, cy, r, color):
    d.ellipse([s(cx - r), s(cy - r), s(cx + r), s(cy + r)], fill=color)


# ---------------- 本周（房子） ----------------

def icon_week(color):
    img, d = canvas()
    w = 5.6
    # 屋顶：两条斜线在顶点汇合
    stroke_round(d, [(15, 38), (40.5, 15)], color, w)
    stroke_round(d, [(40.5, 15), (66, 38)], color, w)
    # 两侧墙 + 地面
    stroke_round(d, [(22, 33), (22, 65)], color, w)
    stroke_round(d, [(59, 33), (59, 65)], color, w)
    stroke_round(d, [(22, 65), (59, 65)], color, w)
    # 门
    stroke_round(d, [(34, 65), (34, 51), (47, 51), (47, 65)], color, w)
    return img


# ---------------- 课表（日历） ----------------

def icon_schedule(color):
    img, d = canvas()
    w = 5.6
    rrect(d, (13, 21, 68, 68), 8, color, w)
    # 横向分隔线
    line(d, [(13, 34), (68, 34)], color, w)
    # 两个挂环
    stroke_round(d, [(27, 12), (27, 25)], color, w)
    stroke_round(d, [(54, 12), (54, 25)], color, w)
    # 网格点（用短横线示意）
    for row, y in enumerate((44, 56)):
        for x in (26, 40.5, 55):
            dot(d, x, y, 3.1, color)
    return img


# ---------------- DDL（清单） ----------------

def icon_ddl(color):
    img, d = canvas()
    w = 5.6
    ys = (23, 40.5, 58)
    for y in ys:
        circle(d, 20, y, 7.5, color, w)
        stroke_round(d, [(36, y), (66, y)], color, w)
    # 第一条打勾，强调"待办已完成"的语义
    stroke_round(d, [(16.5, 23), (19.5, 26.5), (24, 19.5)], color, 4.6)
    return img


# ---------------- 论坛（对话气泡） ----------------

def icon_forum(color):
    img, d = canvas()
    w = 5.6
    rrect(d, (12, 16, 69, 55), 12, color, w)
    # 气泡尾巴（左下）
    stroke_round(d, [(24, 54), (24, 68), (38, 54)], color, w)
    for x in (28, 40.5, 53):
        dot(d, x, 35.5, 3.4, color)
    return img


ICONS = {
    "week": icon_week,
    "schedule": icon_schedule,
    "ddl": icon_ddl,
    "forum": icon_forum,
}


def main():
    os.makedirs(OUT, exist_ok=True)
    for name, fn in ICONS.items():
        save(fn(NORMAL), f"{name}.png")
        save(fn(ACTIVE), f"{name}-on.png")


if __name__ == "__main__":
    main()
