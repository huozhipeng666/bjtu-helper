#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
将本项目 docs/用户操作手册.html 转换为格式化的 Word (.docx)。
仅依赖 python-docx + 标准库，不依赖外部 HTML 解析库。
"""
import sys
from html.parser import HTMLParser
from docx import Document
from docx.shared import Pt, RGBColor
from docx.oxml.ns import qn
from docx.oxml import OxmlElement


# ---------- 极简 HTML 树构建 ----------
class Node:
    def __init__(self, tag, attrs):
        self.tag = tag
        self.attrs = dict(attrs)
        self.children = []  # 混合 str 与 Node


class TreeBuilder(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node("root", {})
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        node = Node(tag, attrs)
        self.stack[-1].children.append(node)
        self.stack.append(node)

    def handle_endtag(self, tag):
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                break

    def handle_data(self, data):
        if data:
            self.stack[-1].children.append(data)


# ---------- 工具 ----------
def get_text(node):
    """递归拼接纯文本（用于标题、单元格等只含文字的场景）。"""
    out = []
    for c in node.children:
        if isinstance(c, str):
            out.append(c)
        else:
            out.append(get_text(c))
    return "".join(out)


def set_cjk(run, font="微软雅黑"):
    run.font.name = font
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:eastAsia"), font)
    rfonts.set(qn("w:ascii"), font)
    rfonts.set(qn("w:hAnsi"), font)


def shade(el, fill):
    """给段落(pPr)或单元格(tcPr)加底色。"""
    tag = "w:pPr" if el.tag.endswith("}p") or el.tag == "p" else "w:tcPr"
    parent = el.get_or_add_pPr() if tag == "w:pPr" else el.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    parent.append(shd)


def add_runs(para, nodes):
    """把 inline 子节点渲染到段落（文本/b/strong/code/em/i/br）。"""
    for n in nodes:
        if isinstance(n, str):
            if n.strip() == "":
                continue
            r = para.add_run(n)
            set_cjk(r)
        elif isinstance(n, Node):
            tag = n.tag
            if tag in ("b", "strong"):
                for sub in n.children:
                    if isinstance(sub, str):
                        if sub.strip() == "":
                            continue
                        r = para.add_run(sub)
                        r.bold = True
                        set_cjk(r)
                    elif isinstance(sub, Node) and sub.tag == "code":
                        r = para.add_run(get_text(sub))
                        r.bold = True
                        r.font.name = "Consolas"
                        set_cjk(r, "Consolas")
                    elif isinstance(sub, Node):
                        # 嵌套其它 inline
                        add_runs(para, [sub])
            elif tag == "code":
                r = para.add_run(get_text(n))
                r.font.name = "Consolas"
                set_cjk(r, "Consolas")
            elif tag in ("em", "i"):
                for sub in n.children:
                    if isinstance(sub, str):
                        r = para.add_run(sub)
                        r.italic = True
                        set_cjk(r)
                    elif isinstance(sub, Node):
                        add_runs(para, [sub])
            elif tag == "br":
                para.add_run().add_break()
            else:
                # 其它 inline 标签透传其子节点
                add_runs(para, n.children)


def render_list(doc, node, level):
    base = "List Bullet" if node.tag == "ul" else "List Number"
    style = base if level == 0 else f"{base} {level + 1}"
    for li in node.children:
        if not (isinstance(li, Node) and li.tag == "li"):
            continue
        p = doc.add_paragraph(style=style)
        inline = [c for c in li.children
                  if not (isinstance(c, Node) and c.tag in ("ul", "ol"))]
        nested = [c for c in li.children
                  if isinstance(c, Node) and c.tag in ("ul", "ol")]
        add_runs(p, inline)
        for nst in nested:
            render_list(doc, nst, level + 1)


def render_table(doc, node):
    rows = []
    for c in node.children:
        if isinstance(c, Node) and c.tag == "tr":
            rows.append(c)
        elif isinstance(c, Node) and c.tag in ("thead", "tbody", "tfoot"):
            for cc in c.children:
                if isinstance(cc, Node) and cc.tag == "tr":
                    rows.append(cc)
    if not rows:
        return
    maxcols = 0
    row_cells = []
    for tr in rows:
        cells = [c for c in tr.children
                 if isinstance(c, Node) and c.tag in ("td", "th")]
        row_cells.append(cells)
        maxcols = max(maxcols, len(cells))
    table = doc.add_table(rows=len(rows), cols=maxcols)
    try:
        table.style = "Table Grid"
    except Exception:
        pass
    for i, cells in enumerate(row_cells):
        for j, cell in enumerate(cells):
            if j >= maxcols:
                break
            p = table.cell(i, j).paragraphs[0]
            add_runs(p, cell.children)
            if i == 0 or cell.tag == "th":
                for r in p.runs:
                    r.bold = True
                shade(table.cell(i, j)._tc, "EEF6F4")


def render_callout(doc, node, cls):
    fill = "EEF6F4" if "blue" in cls else "FFF8EC"
    table = doc.add_table(rows=1, cols=1)
    try:
        table.style = "Table Grid"
    except Exception:
        pass
    cell = table.cell(0, 0)
    shade(cell._tc, fill)
    p = cell.paragraphs[0]
    add_runs(p, node.children)


def render_block(doc, node):
    tag = node.tag
    if tag == "h1":
        p = doc.add_heading(get_text(node), level=0)
        for r in p.runs:
            set_cjk(r, "黑体")
    elif tag == "h2":
        p = doc.add_heading(get_text(node), level=1)
        for r in p.runs:
            set_cjk(r, "黑体")
    elif tag == "h3":
        p = doc.add_heading(get_text(node), level=2)
        for r in p.runs:
            set_cjk(r, "黑体")
    elif tag == "p":
        p = doc.add_paragraph()
        add_runs(p, node.children)
    elif tag in ("ul", "ol"):
        render_list(doc, node, 0)
    elif tag == "table":
        render_table(doc, node)
    elif tag == "div":
        cls = node.attrs.get("class", "")
        if "callout" in cls:
            render_callout(doc, node, cls)
        elif "subtitle" in cls:
            p = doc.add_paragraph()
            p.paragraph_format.space_after = Pt(10)
            for r in ():
                pass
            add_runs(p, node.children)
            for r in p.runs:
                r.font.size = Pt(10)
                r.font.color.rgb = RGBColor(0x55, 0x55, 0x55)
        else:
            # 透传子块（如 toc）
            for c in node.children:
                if isinstance(c, Node):
                    render_block(doc, c)
    elif tag in ("b", "strong"):
        p = doc.add_paragraph()
        r = p.add_run(get_text(node))
        r.bold = True
        set_cjk(r)
    # 其它标签（br、span 等）忽略


def main():
    src = sys.argv[1]
    out = sys.argv[2]
    with open(src, "r", encoding="utf-8") as f:
        html = f.read()
    tb = TreeBuilder()
    tb.feed(html)

    def find_tag(node, tag):
        if node.tag == tag:
            return node
        for c in node.children:
            if isinstance(c, Node):
                r = find_tag(c, tag)
                if r:
                    return r
        return None

    body = find_tag(tb.root, "body")
    if body is None:
        body = tb.root

    doc = Document()
    # 正文默认中文字体
    normal = doc.styles["Normal"]
    normal.font.name = "微软雅黑"
    normal.font.size = Pt(11)
    rpr = normal.element.get_or_add_rPr()
    rfonts = rpr.find(qn("w:rFonts"))
    if rfonts is None:
        rfonts = OxmlElement("w:rFonts")
        rpr.append(rfonts)
    rfonts.set(qn("w:eastAsia"), "微软雅黑")

    for c in body.children:
        if isinstance(c, Node):
            render_block(doc, c)

    doc.save(out)
    print("OK ->", out)


if __name__ == "__main__":
    main()
