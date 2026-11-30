"""小程序工程静态自检。

不能只靠"能在微信开发者工具里打开"来验证，因为很多问题是**静默**的：
引用了不存在的页面/组件、wxml 里用了没在 js 里定义的方法、JSON 有尾逗号……
这些在开发者工具里往往表现为"点了没反应"，很难定位。所以这里做一轮离线校验：
  1. 所有 .json 能被解析且 app.json 引用的页面文件齐全（js/json/wxml/wxss 四件套）
  2. 所有 .js 通过 Node 语法检查（--check）
  3. 所有 wxml 标签闭合配平（含自闭合与注释处理）
  4. wxml 里出现的自定义组件都在对应 .json 的 usingComponents 中声明
  5. wxml 中 bind*/catch* 绑定的方法名在该页面的 .js 里存在
  6. wxss 里用到的 var(--x) 变量都在 app.wxss 或该页面 wxss 中被定义
"""
import io
import json
import os
import re
import subprocess
import sys

ROOT = r"D:\应用\微信小程序"


def _resolve_node():
    """解析可用的 node 可执行文件。

    为什么不能写死路径：托管版的目录名带构建后缀（如 22.22.2-2 / 22.22.2-3），
    升级一次就会变，写死会让这个"硬门槛"脚本直接跑不起来
    （表现为 FileNotFoundError: [WinError 2]，看起来像环境坏了，其实是路径过期）。
    所以按「托管目录里最新的一版 → PATH 上的 node」依次回退。
    """
    import glob
    import os
    import shutil

    base = os.path.join(
        os.path.expanduser("~"), ".workbuddy", "binaries", "node", "versions"
    )
    candidates = sorted(glob.glob(os.path.join(base, "*", "node.exe")), reverse=True)
    if candidates:
        return candidates[0]
    found = shutil.which("node")
    if found:
        return found
    return "node"


NODE = _resolve_node()

errors = []
warnings = []


def read(path):
    with io.open(path, encoding="utf-8") as f:
        return f.read()


def rel(path):
    return os.path.relpath(path, ROOT).replace("\\", "/")


def walk(ext):
    out = []
    for base, dirs, files in os.walk(ROOT):
        dirs[:] = [d for d in dirs if d not in ("node_modules", ".git")]
        for f in files:
            if f.endswith(ext):
                out.append(os.path.join(base, f))
    return sorted(out)


# ---------- 1. JSON + 页面文件齐全 ----------

print("== 1/8 检查 JSON 与页面文件 ==")
app_json_path = os.path.join(ROOT, "app.json")
try:
    app_json = json.loads(read(app_json_path))
except Exception as e:
    errors.append("app.json 解析失败: %s" % e)
    app_json = {}

for p in app_json.get("pages", []):
    for ext in (".js", ".json", ".wxml", ".wxss"):
        full = os.path.join(ROOT, p.replace("/", os.sep) + ext)
        if not os.path.exists(full):
            errors.append("app.json 声明的页面缺文件: %s%s" % (p, ext))

for tb in (app_json.get("tabBar") or {}).get("list", []):
    if tb.get("pagePath") not in app_json.get("pages", []):
        errors.append("tabBar 引用了未注册页面: %s" % tb.get("pagePath"))
    for key in ("iconPath", "selectedIconPath"):
        if tb.get(key) and not os.path.exists(os.path.join(ROOT, tb[key].replace("/", os.sep))):
            errors.append("tabBar 图标不存在: %s" % tb[key])

for f in walk(".json"):
    try:
        json.loads(read(f))
    except Exception as e:
        errors.append("%s 不是合法 JSON: %s" % (rel(f), e))

# usingComponents 指向的组件文件必须存在。写错路径时小程序**不会报错**，
# 只会在渲染那一帧抛 "Component is not found"，页面白一块，很难肉眼定位。
for f in walk(".json"):
    try:
        using = json.loads(read(f)).get("usingComponents", {}) or {}
    except Exception:
        continue
    for tag, target in using.items():
        if not isinstance(target, str) or not target.strip():
            errors.append("%s 的 usingComponents.%s 不是有效路径" % (rel(f), tag))
            continue
        # 允许绝对路径（/components/x/x）与相对路径（../../components/x/x）
        raw = target if target.startswith("/") else os.path.join(os.path.dirname(f), target)
        base = os.path.join(ROOT, raw.lstrip("/").replace("/", os.sep))
        if not (os.path.exists(base + ".js") and os.path.exists(base + ".json")):
            errors.append("%s 声明的组件不存在: %s → %s（缺 .js 或 .json）" % (rel(f), tag, target))

# ---------- 2. JS 语法 ----------

print("== 2/8 检查 JS 语法 ==")
for f in walk(".js"):
    r = subprocess.run([NODE, "--check", f], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode != 0:
        # 取错误首行，避免刷屏
        first = [ln for ln in (r.stderr or "").splitlines() if ln.strip()][:3]
        errors.append("%s 语法错误: %s" % (rel(f), " | ".join(first)))

# ---------- 3. WXML 标签配平 ----------

print("== 3/8 检查 WXML 标签配平 ==")
VOID_TAGS = {"image", "input", "icon", "progress", "switch", "slider", "checkbox",
             "radio", "navigator", "canvas", "video", "camera", "live-player",
             "live-pusher", "audio", "open-data", "ad", "official-account",
             "voip-room", "page-meta", "navigation-bar", "include", "import", "wxs"}

TAG_RE = re.compile(r"<(/?)([a-zA-Z][\w-]*)((?:\"[^\"]*\"|'[^']*'|[^>\"'])*?)(/?)>", re.S)


def check_wxml(path):
    src = read(path)
    # 去掉注释，否则注释里的示例标签会被误判
    src = re.sub(r"<!--.*?-->", "", src, flags=re.S)
    stack = []
    for m in TAG_RE.finditer(src):
        closing, name, _attrs, self_close = m.group(1), m.group(2), m.group(3), m.group(4)
        if closing:
            if not stack:
                errors.append("%s 出现多余的 </%s>" % (rel(path), name))
                return
            if stack[-1] == name:
                stack.pop()
                continue
            # VOID_TAGS 里的标签是「可以自闭合」而不是「必须自闭合」：
            # <canvas ...>…</canvas> 在小程序里完全合法，刚才开标签被跳过了，
            # 这里就必须把它的闭合标签一起忽略，否则会误报后面一整串错位。
            if name in VOID_TAGS:
                continue
            errors.append("%s 标签未正确闭合: 期望 </%s>，实际 </%s>" % (rel(path), stack[-1], name))
            return
        else:
            if self_close or name in VOID_TAGS:
                continue
            stack.append(name)
    if stack:
        errors.append("%s 有未闭合标签: %s" % (rel(path), ", ".join(stack)))


for f in walk(".wxml"):
    check_wxml(f)

# ---------- 4/5. 组件声明 + 事件方法存在 ----------

print("== 4/8 检查自定义组件与事件绑定 ==")
BUILTIN = {
    "view", "text", "image", "button", "input", "textarea", "scroll-view", "swiper",
    "swiper-item", "block", "template", "slot", "navigator", "form", "label", "picker",
    "picker-view", "picker-view-column", "checkbox", "checkbox-group", "radio",
    "radio-group", "switch", "slider", "progress", "icon", "rich-text", "canvas",
    "video", "audio", "camera", "map", "cover-view", "cover-image", "movable-area",
    "movable-view", "open-data", "web-view", "ad", "official-account", "wxs", "import",
    "include", "page-meta", "navigation-bar", "keyboard-accessory", "match-media",
    "functional-page-navigator", "live-player", "live-pusher", "editor", "page-container",
    "share-element", "root-portal", "grid-view", "list-view", "sticky-section", "sticky-header",
}

for f in walk(".wxml"):
    src = re.sub(r"<!--.*?-->", "", read(f), flags=re.S)
    json_path = f[:-5] + ".json"
    js_path = f[:-5] + ".js"
    using = {}
    if os.path.exists(json_path):
        try:
            using = json.loads(read(json_path)).get("usingComponents", {}) or {}
        except Exception:
            pass

    for m in TAG_RE.finditer(src):
        name = m.group(2)
        if name in BUILTIN or name in using:
            continue
        # 只有形如 xxx-yyy 的才当自定义组件（避免把 HTML 风格标签误报）
        if "-" in name:
            errors.append("%s 使用了未声明的组件 <%s>（%s 的 usingComponents 里没有）"
                          % (rel(f), name, rel(json_path)))

    if not os.path.exists(js_path):
        continue
    js = read(js_path)
    # 注意：绑定的**方法名在属性值里**（bindtap="onTap" / bind:tap="onTap"），
    # 属性名只承载事件名，别把「tap」当成要查找的方法。
    bound = set()
    for attr_val in re.findall(
        r"(?:bind|catch|mut-bind|capture-bind|capture-catch)[:]?[\w-]*\s*=\s*\"([^\"]*)\"", src
    ):
        for token in attr_val.split(","):
            token = token.strip()
            if token:
                bound.add(token)
    for meth in bound:
        # 方法可能写成 `onTap() {` 或 `onTap: function`；也允许在 methods 里
        if not re.search(r"(?:^|[\s,{])" + re.escape(meth) + r"\s*[:(]", js, re.M):
            errors.append("%s 绑定了 %s，但 %s 里没有这个方法" % (rel(f), meth, rel(js_path)))

# ---------- 6. WXSS 变量 ----------

print("== 5/8 检查 WXSS 变量 ==")
defined = set()
for f in walk(".wxss"):
    defined.update(re.findall(r"(--[\w-]+)\s*:", read(f)))

# 强调色一族不在任何 wxss 里定义，而是由 utils/theme.js 的 buildThemeStyle() 算好后
# 用行内 style 注入页面根节点（见该文件注释：小程序没法在 <html> 上挂 data-theme）。
# 直接扫 theme.js 里拼出来的 `--x:` 字面量，比维护一份白名单更不容易过期。
theme_js = os.path.join(ROOT, "utils", "theme.js")
if os.path.exists(theme_js):
    defined.update(re.findall(r"(--[\w-]+)\s*:", read(theme_js)))

for f in walk(".wxss"):
    for var in set(re.findall(r"var\((--[\w-]+)", read(f))):
        if var not in defined:
            warnings.append("%s 使用了未定义的变量 %s" % (rel(f), var))

# ---------- 6. 模块导出对账 ----------

# 为什么必须有这一条：小程序里调 `api.getWeekk()` 这种拼错的方法名**不会报错**，
# 只会在运行时抛 undefined is not a function，或者更糟 —— 在 .then 链里被静默吞掉。
# Node --check 查不出、开发者工具也不提示，只能靠静态对账。
print("== 6/8 检查模块调用与 require 路径 ==")

REQUIRE_RE = re.compile(r"(?:const|let|var)\s+([\w$]+)\s*=\s*require\(\s*['\"]([^'\"]+)['\"]\s*\)")
EXPORTS_BLOCK_RE = re.compile(r"module\.exports\s*=\s*\{(.*?)\n\}", re.S)
SHORTHAND_RE = re.compile(r"^\s*([A-Za-z_$][\w$]*)\s*,?\s*$", re.M)


def exported_names(path):
    """取 module.exports = { a, b, c } 里的简写键名。带冒号的别名（x: y）按冒号左侧取。"""
    src = read(path)
    m = EXPORTS_BLOCK_RE.search(src)
    if not m:
        return None  # 不是对象字面量导出（可能 exports.x = ... 风格），跳过不报
    names = set(SHORTHAND_RE.findall(m.group(1)))
    names.update(re.findall(r"(?:^|[,{\s])([A-Za-z_$][\w$]*)\s*:", m.group(1)))
    return names


for f in walk(".js"):
    if f.endswith("api" + os.sep + "index.js") or rel(f) == "api/index.js":
        continue
    src = read(f)
    for var, spec in REQUIRE_RE.findall(src):
        if not spec.startswith("."):
            continue  # 内置模块 / 原生能力，不归这里管
        target = os.path.normpath(os.path.join(os.path.dirname(f), spec))
        if not os.path.exists(target):
            errors.append("%s require 了不存在的文件: %s" % (rel(f), spec))
            continue
        names = exported_names(target)
        if names is None:
            continue
        # 只检查 `模块名.方法(` 形式的调用；解构赋值等其它用法交给运行时。
        # 注意点号两侧允许换行 —— 本项目大量使用 prettier 风格的长链：
        #     api
        #       .getRecognizePhotoStatus()
        #       .then(...)
        # 如果正则里写死 `api\.` 会一个都匹配不到，整个检查变成空转（曾踩过）。
        used = set(re.findall(r"\b" + re.escape(var) + r"\s*\.\s*([A-Za-z_$][\w$]*)\s*\(", src))
        for name in sorted(used - names):
            errors.append(
                "%s 调用了 %s.%s()，但 %s 没有导出这个名字" % (rel(f), var, name, rel(target))
            )

# ---------- 7. WXML 类名对账 ----------

# 类名写错在小程序里是彻底静默的：不报错、不警告，元素就是"没样式"，
# 而且往往只在某个分支里出现（比如只在"识别失败"时露出的那条提示），
# 手点很难覆盖到。这里把 wxml 里静态写死的 class 和 wxss 里定义过的类名对一遍。
print("== 7/8 检查 WXML 类名是否有样式定义 ==")

STYLE_CLASS_RE = re.compile(r"class\s*=\s*\"([^\"]*)\"")
CLASS_DEF_RE = re.compile(r"\.([a-zA-Z_][\w-]*)")


def local_classes(*wxss_paths):
    out = set()
    for p in wxss_paths:
        if os.path.exists(p):
            # 只取选择器位置出现的类名，避免把属性值里的点号也算进来
            out.update(CLASS_DEF_RE.findall(re.sub(r"\{[^{}]*\}", "", read(p))))
    return out


app_wxss = os.path.join(ROOT, "app.wxss")
app_classes = local_classes(app_wxss)

for f in walk(".wxml"):
    src = re.sub(r"<!--.*?-->", "", read(f), flags=re.S)
    page_classes = local_classes(f[:-5] + ".wxss")
    # 用到的自定义组件里的类也可能出现在页面 wxml 上（组件根节点带 class 时），
    # 但那种情况很罕见；真正需要的是 app + 本页两份
    known = app_classes | page_classes
    for attr in STYLE_CLASS_RE.findall(src):
        # 去掉 {{...}} 动态片段后剩下的才是"写死的"类名。
        # 需要连动态片段**前面的连字符**一起吃掉：`pc-imgs-{{n}}` 真实类名是
        # pc-imgs-one / -two / -three，静态部分只有 `pc-imgs`；
        # 只删 {{...}} 会剩下 `pc-imgs-`，被当成一个不存在的类名误报。
        static = re.sub(r"-?\{\{.*?\}\}", " ", attr, flags=re.S)
        for token in static.split():
            if token not in known:
                warnings.append("%s 用了 class=\"%s\"，但 app.wxss 和本页 wxss 里都没有定义"
                                % (rel(f), token))

# ---------- 汇总 ----------

print("== 8/8 汇总 ==")
for w in warnings:
    print("  [warn] " + w)
if errors:
    print("")
    for e in errors:
        print("  [ERROR] " + e)
    print("\n共 %d 个错误" % len(errors))
    sys.exit(1)
print("\n全部通过（0 错误，%d 警告）" % len(warnings))
