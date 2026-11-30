# -*- coding: utf-8 -*-
"""校验生成的 docx：字数、段落、表格、占位符完整性。只读，不改文件。"""
import os, sys, glob
from docx import Document

OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "小程序审核材料")

files = sorted(glob.glob(os.path.join(OUT, "*.docx")))
assert files, "没有找到任何 docx"
bad = []
for f in files:
    d = Document(f)
    texts = [p.text for p in d.paragraphs]
    chars = sum(len(t) for t in texts)
    tbls = len(d.tables)
    tbl_chars = sum(len(c.text) for t in d.tables for r in t.rows for c in r.cells)
    literal_nl = sum(t.count("\n") for t in texts) + \
        sum(c.text.count("\n") for t in d.tables for r in t.rows for c in r.cells)
    # 签署栏的称谓随文书类型不同：承诺书用「承诺人」，情况说明用「说明人」，声明用「声明人」。
    # 早期只认「签名」二字，用户把签署行改成「承诺人：＿＿霍志鹏＿＿」后就会被误判为缺签字栏。
    SIGN_WORDS = ("签名", "承诺人", "说明人", "声明人")
    has_sign = any(any(w in t for w in SIGN_WORDS) for t in texts)
    has_date = any("年" in t and "月" in t for t in texts)
    print(f"{os.path.basename(f)}")
    print(f"   段落 {len(texts)} · 正文 {chars} 字 · 表格 {tbls} 个 / {tbl_chars} 字")
    print(f"   含签字栏 {has_sign} · 含日期栏 {has_date} · 含换行符残留 {literal_nl}")
    if chars < 500:
        bad.append((f, "正文过短"))
    if not has_sign:
        bad.append((f, "缺签字栏"))
    if literal_nl:
        bad.append((f, "有字面换行符，需拆段"))

print()
print("FAIL:" if bad else "PASS: 全部通过", bad if bad else "")
sys.exit(1 if bad else 0)
