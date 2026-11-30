# -*- coding: utf-8 -*-
"""按 01 承诺书已填信息回填《02 备案信息一致性情况说明》，并把 5 项情形改为
「只保留第 3 项（通信地址）+ 其余标不涉及」。只改内容，不动样式。
"""
from copy import deepcopy
from docx import Document

PATH = "小程序审核材料/02_主体其他附件_备案信息一致性情况说明.docx"

NAME = "霍志鹏"
IDNO = "140602200702010178"
APPNAME = "北交小助手"
APPID = "wxce42b03e18c8fda4"
PHONE = "15513939618"


def set_para(p, text):
    """保留首段 run 的字体格式，用 text 整体替换该段文字。"""
    runs = p.runs
    if not runs:
        p.add_run(text)
        return
    first = runs[0]
    first.text = text
    for r in runs[1:]:
        r._element.getparent().remove(r._element)


def main():
    doc = Document(PATH)

    # 1) 抬头
    head = (
        f"本人{NAME}（身份证件号码：{IDNO}），系微信小程序「{APPNAME}」"
        f"（AppID：{APPID}）的开办者与备案负责人。就本次备案所填写信息与本人证件、"
        "实际情况的一致性，作如下说明。"
    )
    for p in doc.paragraphs:
        if p.text.startswith("本人【"):
            set_para(p, head)
            break

    # 2) 第二部分 5 项情形
    items = {
        "1. 证件信息与备案填写不一致的情形": "不涉及。姓名与证件号码均与居民身份证原件一致。",
        "2. 手机号码非本人实名登记的情形": f"不涉及。备案填写的手机号码 {PHONE} 为本人实名登记的号码。",
        "3. 通信地址与证件地址不一致的情形": (
            "涉及，说明如下：本人系北京交通大学在校学生，常住学校学生宿舍，"
            "故通信地址填写为「北京市海淀区北下关街道北京交通大学东校区」；"
            "身份证件住址为家庭户籍所在地。两者均为本人真实地址，"
            "如审核需要，本人可提供学生证或在校证明作为佐证。"
        ),
        # 第 4 项与所选方案唯一的偏差：名称「北交小助手」确实与本人姓名无对应关系，
        # 若在此填「不涉及」，又与同时提交的《06 名称与非官方身份声明》自相矛盾，
        # 故按事实填「涉及」并用一句话指向 06。若要改回「不涉及」，只改这一条即可。
        "4. 小程序名称与本人身份无直接对应关系的情形": (
            "涉及，说明如下：小程序名称「北交小助手」与学生本人姓名无对应关系，"
            "命名缘由与不冒充官方的承诺详见同时提交的《名称与非官方身份声明》。"
        ),
        "5. 其他需要说明的情形": "不涉及。",
    }
    hit = 0
    for p in doc.paragraphs:
        t = p.text.strip()
        for key, val in items.items():
            if t.startswith(key):
                set_para(p, f"{key}：{val}")
                hit += 1
    assert hit == 5, f"只匹配到 {hit} 项情形，需人工检查"

    # 3) 删除情形项下已不需要的括号举例说明行（1、2、3、4 项各一行）
    drop_prefix = ("（例如：姓名含生僻字", "（须说明号码实际归属人", "（须说明实际居住地",
                   "（须同时提交《名称与非官方身份声明》")
    for p in list(doc.paragraphs):
        if p.text.strip().startswith(drop_prefix):
            p._element.getparent().remove(p._element)

    # 4) 签署块：姓名与电话按其余几份的写法填入，签名/日期留手写
    sign_map = {
        "说明人（本人手写签名）：": f"说明人（本人手写签名）：{NAME}",
        "联系电话：": f"联系电话：{PHONE}",
    }
    for p in doc.paragraphs:
        t = p.text.strip()
        for key, val in sign_map.items():
            if t.startswith(key):
                set_para(p, val)

    # 5) 表格：可据 01 佐证的 9 项预勾，证件有效期留待对照证件手填
    TICK = "☑"
    table_fill = {
        "主体名称（姓名）": f"{NAME}，与身份证件完全一致 {TICK}",
        "证件类型与号码": f"中华人民共和国居民身份证 {IDNO}，与身份证件完全一致 {TICK}",
        "证件有效期": "已核对，处于有效期内 ☐（到期日：＿＿＿＿年＿＿月＿＿日，按证件填写）",
        "负责人手机号码": f"{PHONE}，为本人实名登记号码，可正常接收核验短信 {TICK}",
        "应急联系电话": "15086070225，为本人可随时接通的号码 " + TICK,
        "通信地址": "北京市海淀区北下关街道北京交通大学东校区（在校住宿），与本人实际居住地一致 " + TICK,
        "小程序名称": f"{APPNAME}，与小程序后台名称一致 {TICK}",
        "小程序 AppID": f"{APPID}，与小程序后台一致 {TICK}",
        "服务类目": f"教育 > 教育信息服务，与实际功能一致 {TICK}",
        "服务器域名": "https://bjtuhelper.bond（已完成 ICP 备案），与后台配置一致 " + TICK,
    }
    filled = 0
    for row in doc.tables[0].rows:
        key = row.cells[0].text.strip()
        if key in table_fill:
            cell = row.cells[1]
            para = cell.paragraphs[0]
            set_para(para, table_fill[key])
            for extra in cell.paragraphs[1:]:
                extra._element.getparent().remove(extra._element)
            filled += 1
    assert filled == 10, f"表格只填了 {filled} 行"

    # 6) 末尾填写说明：占位描述同步更新
    for p in doc.paragraphs:
        if p.text.startswith("填写说明："):
            set_para(
                p,
                "填写说明：本说明已在相应位置如实填写；仍需手写补充的仅「证件有效期到期日」"
                "与签名、指印、日期。打印后请本人手写签名并按右手拇指指印，"
                "所填内容须与微信公众平台备案信息完全一致。",
            )

    doc.save(PATH)
    print("已回填:", PATH)


if __name__ == "__main__":
    main()
