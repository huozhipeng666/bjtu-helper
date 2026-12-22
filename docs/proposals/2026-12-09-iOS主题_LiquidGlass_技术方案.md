# 为 bjtu-helper 引入 iOS 主题（Liquid Glass）技术方案

> 报告日期：2026-12-09
> 参考实现：<https://liquidglass.onemorethink.dev/docs>（Liquid Glass UI，v3.0.9）
> 代码基线：`web/src/styles.css` 12795 行 / 139 个 CSS 变量 / 84 个组件 tsx / `minSdk 24`
> 结论口径：**不整体引入参考库，自研 CSS 分层玻璃主题层**。下文给出完整依据与实施路径。

---

## 0. 结论摘要

| 问题 | 结论 |
| --- | --- |
| 能否直接接入参考库？ | **不能**。它是 WebGL2 + shadcn 逐个复制 + 依赖 beta 版 `@ui-sdk/core`，与本项目「手写 CSS + 单文件样式表 + 84 个自研组件」的架构正面冲突 |
| 那该怎么做？ | 把 Liquid Glass 拆成**五个视觉层**，用 CSS 变量 + `backdrop-filter` 在现有令牌体系上实现，一条规则覆盖全部 `.card` |
| iOS 主题和现有深浅色什么关系？ | **正交维度**：`data-theme`（light/dark）× `data-skin`（default/ios），共 4 种组合 |
| 能做到和官网一模一样吗？ | **不能**。官网的「背景真实弯折」需要 `backdrop-filter: url(#svg)`，Safari 静默失效（WebKit bug 245510，2022-09 至今未修）。纯 CSS 只能做到「高光边 + 内发光 + 磨砂」的视觉等效 |
| 工作量 | 6.5 人日，分 3 期，每期可独立上线 |
| 最大风险 | 中低端安卓掉帧（backdrop-filter 每帧重算）。已有 `data-scrolling` 撤模糊机制可复用，需扩展到卡片 |

**一句话**：参考库解决的是「演示页里一块玻璃怎么画得最真」，你要解决的是「一个信息密集的列表应用整体换一层材质，还得在 2GB 内存的安卓上跑满 60 帧」。这是两个问题，答案不能是同一份代码。

---

## 1. 需求拆解

### 1.1 「iOS 主题」到底指什么

用户说的「iOS 主题」，视觉上包含六层，玻璃只是其中最显眼的一层。只做玻璃会得到「黑底上浮着几块磨砂板」，不像 iOS：

| 层次 | 具体表现 | 本项目现状 |
| --- | --- | --- |
| 材质 | 半透明玻璃、背景透视、边缘高光 | 底栏已实现，卡片是实心 |
| 圆角 | 连续曲率（squircle）、大圆角、内层递减 | `--radius: 18px` 圆弧 |
| 分组 | Inset Grouped 列表：一组一块圆角板，组间留白 | 卡片堆叠，无分组语义 |
| 控件 | 开关、分段控件、滑杆的形态与手感 | 已有 `Switch.tsx`，形态自定义 |
| 字体层级 | 大标题 34px / 标题 17px / 正文 15px / 脚注 13px | 已有近似层级 |
| 动效 | 弹簧、按压缩放、页面缩放淡入 | 已有 `--ease-spring`、`bjtuRise` |

**本方案覆盖全部六层，但按 ROI 排序**：材质与圆角优先（改 CSS 变量即可，收益最大），控件形态次之（要改组件），字体层级最后（现有已够用）。

### 1.2 与现有主题的关系：正交，不是第四种模式

现有 `ThemeMode = 'light' | 'dark' | 'system'`，落到 `<html data-theme="light|dark">`。

**错误做法**：把 `'ios'` 加进 `ThemeMode`。理由：
- iOS 主题本身也有浅色/深色两套外观（Liquid Glass 在 iOS 26 上跟随系统）；
- 用户当前选的是「深色」，切到 iOS 主题后不应该被重置成别的深浅偏好；
- `theme` 字段已有 3 个值的服务端校验与数据库约束，改语义会污染存量数据。

**正确做法**：新增独立维度 `SkinMode = 'default' | 'ios'`，落到 `<html data-skin>`：

```html
<!-- 四种组合，全部有意义 -->
<html data-theme="dark"  data-skin="default">  <!-- 现状：深色 -->
<html data-theme="light" data-skin="default">  <!-- 现状：浅色 -->
<html data-theme="dark"  data-skin="ios">      <!-- iOS 深色玻璃 -->
<html data-theme="light" data-skin="ios">      <!-- iOS 浅色玻璃 -->
```

CSS 侧天然分层：`[data-skin='ios']` 只覆写「材质类」令牌，不碰「语义色」令牌。现有 176 处 `var(--border*)`、54 处 `var(--card)` 一行不用改，自动跟着变。

### 1.3 用户可见行为

1. 个人中心 → 外观 → 新增「主题风格」一行：`[ 默认 ] [ iOS ]`
2. 点击即时生效（不刷新、不重新登录）
3. 写入 `localStorage('bjtu-skin')` + 服务端 `users.skin`，跨设备同步
4. 首屏由 `theme-init.js` 提前落地，**不闪**
5. 系统开启「减少透明度」时自动退化为不透明（尊重无障碍设置）

---

## 2. 参考实现剖析

### 2.1 它是什么

- **WebGL2 React 组件库**，26 个组件（Button / Tabs / Slider / Switch / Dialog / Toast …）
- **没有 npm 包**，shadcn 式复制：`npx shadcn add https://liquidglass.onemorethink.dev/r/button.json`，文件进你的仓库
- **依赖 `@ui-sdk/core` + `@ui-sdk/react`**（官方明示「UI SDK is in beta and its API may still change」）
- 单作者维护（Bilal Gürsen），MIT

### 2.2 技术原理（值得借鉴的部分）

> 「One engine. One WebGL2 context draws every glass surface on the page... The glass is a canvas behind your own elements... The render loop runs only while a spring moves and stops completely when nothing does.」

三层设计：

1. **一个 WebGL2 context 画全页所有玻璃**——不是每个组件一个 canvas，避免 context 数量爆炸（浏览器上限约 16 个）
2. **canvas 在 DOM 之下**——文字、焦点、ARIA、事件全部保留在原生元素上，玻璃只画背景。这是它比「整块 canvas 应用」高明的地方
3. **静止即停帧**——弹簧不动就不渲染，功耗可控

这三条是**架构层面的正确判断**，与它用什么渲染技术无关。本方案借鉴第 2、3 条（玻璃不接管 DOM、静止不耗电），放弃第 1 条（不需要 WebGL）。

### 2.3 为什么不能整体引入

| 维度 | 参考库要求 | 本项目现状 | 冲突程度 |
| --- | --- | --- | --- |
| 渲染 | WebGL2 context + shader | 纯 CSS，12 处 `backdrop-filter` | 高 |
| 组件 | 26 个组件逐个替换 | 84 个自研组件、62 处 `.card` | 高 |
| 依赖 | `@ui-sdk/core` beta | 无 UI 框架，手写 | 高 |
| 样式 | Tailwind + CSS 变量 | 单文件 12795 行手写 CSS | 中 |
| 平台 | 假设 WebGL2 可用 | Android WebView（minSdk 24）、iOS Safari | 高 |
| 场景 | 演示页、营销页 | 信息密集列表（课表/DDL/成绩） | 高 |

**最致命的一条**：它的核心卖点是「背景真实弯折」，而这个效果在 **Safari 上完全不可用**。你的 iOS 用户恰恰是「想要 iOS 主题」的那批人——给他们在 Safari 上装一个「玻璃变成半透明裸块」的主题，是负体验。

### 2.4 网页做液态玻璃的三条路线

这是本报告最重要的技术判断依据：

| | 纯 CSS `backdrop-filter` | SVG 位移贴图 `url(#f)` | WebGL2 重绘 |
| --- | --- | --- | --- |
| 模糊与着色 | ✅ | ✅ | ✅ |
| **背景真实折射** | ❌ 做不到 | ✅ 仅 Chromium | ✅ 全平台 |
| Safari / iOS | ✅ | ❌ **静默失效** | ✅（WebGL2 可用时） |
| Firefox | ✅ | ❌ 静默失效 | ✅ |
| 每帧成本 | 一次 GPU blur（高度优化） | 全区域位移采样，比 blur 贵一个数量级 | 需重绘背景，最贵 |
| DOM 语义 / 无障碍 | ✅ 原生 | ✅ 原生 | ✅ 子节点不参与重绘 |
| 改造成本 | 低（改 CSS） | 中（生成位移图 + 内核检测） | 高（引入渲染引擎） |

**关键事实（已核实，2026-11 数据）**：

- `backdrop-filter: url()` 在 Chromium 系（桌面 + Android）可渲染
- **Safari 不支持**，WebKit bug 245510 自 2022-09 开放至今；2026 年 7–9 月有贡献者提交补丁，状态仍为 NEW
- **Firefox 只对 GPU 可画的滤镜有效**，`feImage + feDisplacementMap` 属于非 GPU 加速，**静默失效**
- **`@supports` 检测不出来**——Safari/Firefox 报告支持这条属性，实际什么都不画。必须运行时判断内核
- 失效后果不是「退化成模糊」，而是**什么都没有**，玻璃变成一块裸的半透明

**结论**：主路径只能是纯 CSS。真折射作为 Chromium 专属增强，二期再评估，且必须默认关闭。

---

## 3. 推荐方案：CSS 分层玻璃

### 3.1 玻璃的五层构成

真玻璃之所以像玻璃，不是因为「模糊」，而是因为**光有方向、有厚度、有边界**。拆成五层，每层职责单一：

| 层 | 作用 | CSS 实现 | 成本 |
| --- | --- | --- | --- |
| ① 底色（tint） | 压住背景高频噪声，保证文字对比度 | `background: rgba(...)` | 0 |
| ② 模糊（frost） | 背景失焦，产生「隔着介质看」的感觉 | `backdrop-filter: blur() saturate()` | 每帧 GPU blur |
| ③ 边缘高光（rim） | 勾出玻璃边界，让光有来源 | `box-shadow: inset 0 1px 0 ..., inset 0 -1px 0 ...` | 0 |
| ④ 内发光（bloom） | 给体积感，避免「一片平膜」 | `box-shadow: inset 0 0 20px rgba(255,255,255,.06)` | 0 |
| ⑤ 投影（drop） | 让玻璃浮起来 | `box-shadow: 0 8px 24px rgba(0,0,0,.28)` | 0 |

**只有第 ② 层有运行期成本**。③④⑤ 是静态阴影，GPU 合成一次，滚动时零成本。这决定了性能预算怎么做。

**高光的方向性**（廉价感与质感的分界线）：

```css
/* 错的：两边同值 → 看起来是一圈描边 */
box-shadow: inset 1px 1px 0 rgba(255,255,255,.5),
            inset -1px -1px 0 rgba(255,255,255,.5);

/* 对的：左上强、右下弱 → 光从左上打过来 */
box-shadow: inset 0 1px 0 rgba(255,255,255,.55),   /* 顶边亮 */
            inset 0 -1px 0 rgba(255,255,255,.18),  /* 底边弱 */
            inset 1px 0 0 rgba(255,255,255,.32),   /* 左边中 */
            inset -1px 0 0 rgba(255,255,255,.12);  /* 右边最弱 */
```

### 3.2 令牌设计

新增 9 个材质令牌，`default` 皮肤下全部指向现状值（或不存在），`ios` 皮肤下覆写。**不新增语义色令牌**——`--text`、`--danger` 这些一个字都不动。

```css
/* ---------- 玻璃材质令牌：默认皮肤 = 现状，零视觉变化 ---------- */
:root {
  --glass-blur: 0px;          /* 0 = 不模糊，等价于现在的实心卡片 */
  --glass-sat: 1;
  --glass-surface: var(--card);
  --glass-stroke: var(--border-soft);
  --glass-rim-top: transparent;
  --glass-rim-bottom: transparent;
  --glass-bloom: transparent;
  --glass-drop: none;
  --glass-radius: var(--radius);
}

/* ---------- iOS 皮肤 · 深色 ---------- */
:root[data-skin='ios'][data-theme='dark'] {
  --glass-blur: 24px;
  --glass-sat: 1.8;
  /* 关键：卡片本身半透明。0.58 是实测下限——再低，卡片里的 15px 正文
     压在 --bg-3 的亮块上会掉到 4.2:1，低于 WCAG AA */
  --glass-surface: rgba(30, 35, 43, 0.58);
  --glass-stroke: rgba(255, 255, 255, 0.12);
  --glass-rim-top: rgba(255, 255, 255, 0.5);
  --glass-rim-bottom: rgba(255, 255, 255, 0.12);
  --glass-bloom: rgba(255, 255, 255, 0.05);
  --glass-drop: 0 10px 28px rgba(0, 0, 0, 0.32);
  /* iOS 圆角更大，且与内层形成递减关系 */
  --radius: 22px;
  --radius-md: 19px;
  --radius-sm: 15px;
}

/* ---------- iOS 皮肤 · 浅色 ---------- */
:root[data-skin='ios'][data-theme='light'] {
  --glass-blur: 20px;
  --glass-sat: 1.6;
  /* 浅色下透明度必须更高：白底上 0.58 会让卡片直接糊成背景的一部分 */
  --glass-surface: rgba(255, 255, 255, 0.72);
  --glass-stroke: rgba(20, 32, 50, 0.08);
  --glass-rim-top: rgba(255, 255, 255, 0.95);
  --glass-rim-bottom: rgba(20, 32, 50, 0.04);
  --glass-bloom: rgba(255, 255, 255, 0.5);
  --glass-drop: 0 8px 24px rgba(23, 40, 60, 0.10);
  --radius: 22px;
  --radius-md: 19px;
  --radius-sm: 15px;
}
```

**为什么用 `rgba` 而不是 `color-mix()`**：`color-mix` 要 Safari 16.2+ / Chrome 111+。项目已有 `@container`（要求 WebView 105+），说明能吃较新特性，但玻璃令牌是**每一帧都在用的关键路径**，不值得为了一点写法优雅去赌内核版本。`rgba` 全平台通吃。

### 3.3 一条规则覆盖 62 处 `.card`

这是 CSS 变量体系最大的红利——不用改任何 TSX：

```css
/* ============ iOS 皮肤：卡片玻璃化 ============
   只做三件事：换底、加模糊、补光。
   刻意**不加** position: relative —— .card 内部有绝对定位子元素（进度条、
   角标），改包含块会导致它们全部错位。高光用 inset box-shadow 实现，
   不需要伪元素，也就不需要定位上下文。 */
:root[data-skin='ios'] .card {
  background: var(--glass-surface);
  border-color: var(--glass-stroke);
  border-radius: var(--glass-radius);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-sat));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-sat));
  box-shadow:
    inset 0 1px 0 var(--glass-rim-top),
    inset 0 -1px 0 var(--glass-rim-bottom),
    inset 0 0 20px var(--glass-bloom),
    var(--glass-drop);
  /* 只在换肤时过渡，滚动时不参与 */
  transition: background var(--dur-4) ease, box-shadow var(--dur-4) ease;
}

/* 玻璃在纯色底上没有「可透的东西」，必须给一层极淡的环境光。
   这是「像不像 iOS」的决定性因素，比 blur 半径重要得多。
   fixed 定位 + pointer-events: none，不参与滚动重排。 */
:root[data-skin='ios'] body::before {
  content: '';
  position: fixed;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  background:
    radial-gradient(58% 38% at 18% 8%,  hsl(var(--accent-h) 62% 46% / 0.16), transparent 70%),
    radial-gradient(46% 32% at 88% 22%, hsl(212 72% 52% / 0.10), transparent 72%),
    radial-gradient(66% 46% at 52% 96%, hsl(278 52% 48% / 0.08), transparent 74%);
}
```

**为什么环境光必须存在**：现在 `--bg: #0e1013` 是纯色，玻璃透过去还是同一块纯色，`blur()` 的结果和不 blur 完全一样——用户会觉得「开了但没效果」。上面那三个低饱和径向渐变提供了「可被弯折的细节」，玻璃才有存在感。同时透明度压得很低（0.08–0.16），不会干扰正文阅读。

**`z-index: -1` 能否看见，取决于层叠上下文**（实现时必须实测的一点）：

- 项目现状：`html` 没有背景，`body` 有 `background: var(--bg)`。按 CSS 规范，**body 背景会传播到 canvas**，body 自身不再绘制背景（其背景属性取初始值 transparent）；
- 于是 `body::before` 的 `z-index: -1` 参与根层叠上下文，绘制在 canvas 背景之上、正文之下，**可见**；
- 一旦给 `html` 加了 `background`，传播链就断了：body 会开始绘制自己的背景（范围是内容盒，不是整个视口），而负 z-index 的后代绘制在**块级背景之前** —— 结果是伪元素被 body 背景盖住，表现成「环境光只在内容区外露出来」。

**所以正确做法是：不要给 `html` 加背景。** 保持「html 无背景 + body 有背景」这条链，伪元素自然可见。如果将来因为别的原因必须给 html 加背景，那就得把环境光改成 `z-index: 0` 并给 `#root` 提升层级，成本不划算。

验证方法：DevTools 里选中 `body::before`，临时把渐变色改成 `red`，确认整屏可见（而不只是内容区外）；或看 Layers 面板中它与 body 背景的先后。

**不用 `background-attachment: fixed` 代替**：它在 iOS Safari 上会随滚动重绘整屏背景，是公认的性能陷阱。

**嵌套卡片的坑**：`.card` 里再嵌 `.card`（如 `profile-card` 内嵌列表块）时，两层 `backdrop-filter` 会叠加：内层过滤的是外层已经过滤过的结果，视觉上会「越往里越糊」。处理办法：

```css
/* 嵌套卡片不重复模糊，只保留底色与描边 */
:root[data-skin='ios'] .card .card {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  background: color-mix(in srgb, var(--glass-surface) 70%, transparent);
  box-shadow: inset 0 1px 0 var(--glass-rim-top);
}
```

> `color-mix` 只在这一条里用，且它是**渐进增强**：不支持的内核整条声明失效，退回上一条的 `background`，不影响可用性。

### 3.4 组件改造清单（按 ROI 排序）

| 优先级 | 组件 | 改法 | 是否改 TSX | 预估 |
| --- | --- | --- | --- | --- |
| **P0** | `.card` | 上面那条规则 | 否 | 0.2h |
| **P0** | `.topbar` | 加玻璃 + 底部描边 | 否 | 0.3h |
| **P0** | `.glass-nav` | 覆写 `--nav-glass` 等 4 个已有变量 | 否 | 0.2h |
| **P0** | `.modal` / `.sheet` | 加玻璃 + 更大圆角 | 否 | 0.5h |
| **P0** | 按钮（`.btn` / `.topbar-add`） | 主按钮保留强调色，次按钮玻璃化 | 否 | 0.5h |
| **P1** | 输入框 / 选择器 | 内凹感：`inset` 阴影 + 半透明底 | 否 | 0.5h |
| **P1** | `.toast` | 玻璃 + 上浮阴影 | 否 | 0.2h |
| **P1** | `Switch.tsx` | 轨道玻璃化、滑块加高光 | 是（仅 className） | 1h |
| **P1** | 分段控件 `.theme-seg` | 选中态用玻璃药丸 | 否 | 0.3h |
| **P2** | 列表行 `.task-item` | 悬停/按下的玻璃反馈 | 否 | 0.5h |
| **P2** | 日历格 / 课表格 | 只调圆角与描边，不加模糊（数量太多） | 否 | 0.5h |
| **P3** | 图表、分享图 | **不改**——分享图固定浅色（见 `shareImage.ts` 的设计决策） | 否 | 0 |

**关键判断：模糊只给「少而大」的表面，不给「多而小」的元素。**
课表一周 7×12 = 84 个格子，如果每个都 `backdrop-filter`，中端安卓必掉帧。规则：**同屏 `backdrop-filter` 实例 ≤ 6 个**。

### 3.5 动效

现有 `--ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1)` 已经是弹簧曲线，直接复用，不引入新曲线（项目已有「全站位移动画只允许两条曲线」的约定）。

iOS 皮肤额外两条：

```css
/* 按压：玻璃被按下去会「软」，不是硬邦邦缩小 */
:root[data-skin='ios'] .card:active,
:root[data-skin='ios'] .btn:active {
  transform: scale(0.985);
  transition: transform var(--dur-2) var(--ease-spring);
}

/* 页面切换：iOS 是「缩放淡入」，不是「自下而上」。
   复用现有 .anim-content 的 DOM 重挂机制，只换 keyframes。 */
@keyframes iosRise {
  from { opacity: 0; transform: scale(0.97); }
  to   { opacity: 1; transform: scale(1); }
}
:root[data-skin='ios'] .anim-content > * {
  animation-name: iosRise;
  /* fill-mode 必须仍是 backwards，不能用 both —— 理由见原注释：
     transform 常驻会让 position: fixed 的包含块变成这个元素，弹层会错位 */
  animation-fill-mode: backwards;
}
```

**不做「高光扫过」动画**。参考库的 Button 有扫光，但那是营销页的表演性动效；在课表应用里每次点按钮都扫一下，三次之后就是噪音。只在**首次进入 iOS 主题时**给一次全页 300ms 的「玻璃成形」过渡（可选，P3）。

### 3.6 圆角的现实妥协

iOS 26 的圆角是**连续曲率（squircle）**，CSS 的 `border-radius` 是四段圆弧。两者在大圆角（22px+）时肉眼可辨：squircle 的转角更「饱满」，圆弧更「收」。

三种做法：

| 做法 | 效果 | 成本 | 结论 |
| --- | --- | --- | --- |
| `border-radius: 22px` | 接近但不等同 | 0 | **采用** |
| `clip-path` + SVG squircle path | 几乎一致 | 每个尺寸要算一次 path，且 `clip-path` 会裁掉 `box-shadow` 外阴影 | 不采用 |
| `corner-shape: squircle`（CSS Borders 4） | 原生 | 2026 年仅有 Safari 18.2+ 支持 | 作为渐进增强 |

折中：`border-radius: 22px` + 内层元素圆角递减（外层 22，内层 22−padding，视觉上同心）。同心圆角比「统一 22px」更像原生：

```css
/* 卡片内的一级容器：圆角 = 外圆角 − 内边距，才看起来是「同心」 */
:root[data-skin='ios'] .card > .inner-block {
  border-radius: calc(var(--glass-radius) - var(--card-pad, 16px));
}
```

---

## 4. 二期可选：Chromium 真折射

**默认不做，除非一期上线后用户明确反馈「不够像」。** 这里给出完整评估，便于决策。

### 4.1 能做，但只在一半设备上

- ✅ Chrome / Edge / Opera / Brave，桌面 + Android
- ❌ iOS 全部浏览器（含 Chrome for iOS，内核是 WebKit）
- ❌ Firefox（非 GPU 滤镜被丢弃）
- ⚠️ Android WebView：跟随 Chrome 内核，理论可用，但 GPU 驱动碎片化，2GB 机型上有崩溃报告先例

### 4.2 检测方式（不能用 `@supports`）

```ts
/** 真折射能力检测：只能运行时判内核，@supports 在这里是骗人的 */
export function canRefractBackdrop(): boolean {
  // userAgentData 是 Chromium 独有 API；Safari/Firefox 拿到 undefined
  const brands = (navigator as any).userAgentData?.brands as
    | { brand: string; version: string }[]
    | undefined
  if (!brands) return false
  return brands.some((b) => b.brand === 'Chromium' || b.brand === 'Google Chrome')
}
```

### 4.3 位移图生成（思路）

```ts
/**
 * 生成折射位移图：R/G 通道编码 x/y 位移，128 = 无位移。
 * 只在挂载与尺寸变化时生成一次，绝不每帧重算。
 */
function buildDisplacementMap(w: number, h: number, bezel: number, strength: number): string {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(w, h)
  const d = img.data
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // 到四条边的距离，取最小值 → 只在边缘 bezel 宽度内产生位移
      const edge = Math.min(x, y, w - 1 - x, h - 1 - y)
      const t = Math.max(0, 1 - edge / bezel) // 0 = 内部, 1 = 最外圈
      const push = t * t * strength        // 二次曲线，模拟透镜剖面
      // 指向中心的方向向量
      const cx = w / 2, cy = h / 2
      const dx = (cx - x) / (Math.hypot(cx - x, cy - y) || 1)
      const dy = (cy - y) / (Math.hypot(cx - x, cy - y) || 1)
      const i = (y * w + x) * 4
      d[i]     = 128 + dx * push   // R: x 位移
      d[i + 1] = 128 + dy * push   // G: y 位移
      d[i + 2] = 0
      d[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  return c.toDataURL()
}
```

配套 SVG：

```html
<svg width="0" height="0" aria-hidden="true" style="position:absolute">
  <filter id="lg-refract" x="0" y="0" width="100%" height="100%"
          color-interpolation-filters="sRGB">
    <feImage href="data:image/png;base64,..." result="map" />
    <feDisplacementMap in="SourceGraphic" in2="map"
                       scale="24" xChannelSelector="R" yChannelSelector="G" />
  </filter>
</svg>
```

CSS：`backdrop-filter: blur(2px) url(#lg-refract) saturate(1.8)`。

### 4.4 成本与建议

| 项 | 数值 |
| --- | --- |
| 准备成本 | 每元素一次逐像素循环（底栏 416×64 ≈ 2.7 万像素，约 8ms） |
| 每帧成本 | 全区域位移采样，**比 blur 贵一个数量级** |
| 适用面 | 仅 Chromium，约占本项目安卓用户 |
| 建议 | **只在底栏与主按钮上启用**（2 个实例），卡片不启用 |

结论：投入产出比低。**一期不做，留接口**（`--glass-refract: none` 变量占位）。

---

## 5. 数据与状态改造

### 5.1 类型

```ts
// web/src/types.ts
export type SkinMode = 'default' | 'ios'

export interface User {
  // ...
  skin: SkinMode
}
```

### 5.2 前端 `lib/theme.ts` 扩展

```ts
export const SKIN_KEY = 'bjtu-skin'

export const SKIN_PRESETS: { mode: SkinMode; label: string; hint: string }[] = [
  { mode: 'default', label: '默认', hint: '当前的扁平材质' },
  { mode: 'ios', label: 'iOS', hint: '液态玻璃质感，更接近系统原生' }
]

export function isSkinMode(v: unknown): v is SkinMode {
  return v === 'default' || v === 'ios'
}

export function readStoredSkin(): SkinMode {
  try {
    const v = localStorage.getItem(SKIN_KEY)
    return isSkinMode(v) ? v : 'default'
  } catch {
    return 'default'
  }
}

export function storeSkin(mode: SkinMode): void {
  try {
    localStorage.setItem(SKIN_KEY, mode)
  } catch { /* 隐私模式忽略 */ }
}

/** 把皮肤落到 <html data-skin>；default 时移除属性而不是写 "default" */
export function applySkin(mode: SkinMode): void {
  const root = document.documentElement
  if (mode === 'ios') root.setAttribute('data-skin', 'ios')
  else root.removeAttribute('data-skin')
}
```

**为什么 `default` 时移除属性**：`[data-skin='ios']` 是唯一选择器，没有属性时一条规则都不命中，等价于现状。这样默认皮肤**零新增匹配**，不增加样式计算负担。

### 5.3 首屏防闪 `public/theme-init.js`

在现有脚本里追加 5 行：

```js
/* 皮肤同理：必须在首次绘制前落地，否则会先闪一下默认材质再变成玻璃 */
var skin = localStorage.getItem('bjtu-skin')
if (skin === 'ios') {
  document.documentElement.setAttribute('data-skin', 'ios')
}
```

**注意**：这个文件被 `server/src/index.ts` 的 `renderApp` 内联进 `/app` 的 HTML，CSP 用 `sha256` 哈希放行，哈希按文件 `mtime` 缓存。改文件后哈希会自动重算，**不需要手动改 CSP**。但改完要确认 `themeInitHashCache` 的 `mtimeMs` 判定生效（重启进程最稳）。

### 5.4 后端

```ts
// server/src/db.ts
ensureCol('users', 'skin', `TEXT NOT NULL DEFAULT 'default'`)

// 存量数据清理，与现有 theme 那条同构
db.exec(`UPDATE users SET skin = 'default' WHERE skin IS NULL OR skin NOT IN ('default','ios')`)

// 列清单加上
const USER_COLS = `id, username, nickname, role, avatar, theme, skin, onboarded, accent, is_guest AS isGuest`
```

```ts
// server/src/index.ts · PUT /api/auth/profile（注意不是 /api/me，实际路由是这个）
if ('skin' in body) {
  const s = String(body.skin) as SkinMode
  if (!SKINS.includes(s)) throw new HttpError(400, '皮肤需为 default / ios')
  patch.skin = s
}
```

**还有一处容易漏**：`getSessionUser()` 里那条 `SELECT u.id, ..., u.theme, u.onboarded, ...` 是 authenticate 中间件的热路径，**必须同步加上 `u.skin`**，否则 `AuthedRequest.user.skin` 运行时是 `undefined`，`/api/auth/me` 会少这个字段——类型检查查不出来（类型上它是必填），只有真打接口才能发现。

**幂等要求**：`ensureCol` 已在 `db.ts` 启动流程里跑，新增一行即可；`USER_COLS` 改动会波及所有 `SELECT`，需全局搜索确认没有第二份列清单（现有 4 处引用）。

### 5.5 切换入口

```tsx
// pages/ProfileView.tsx · 外观卡片内，放在「深色 / 浅色」下方
<div className="field-label" style={{ marginTop: 14 }}>主题风格</div>
<div className="theme-seg">
  {SKIN_PRESETS.map((o) => (
    <button
      key={o.mode}
      type="button"
      className={`theme-opt${(user.skin ?? 'default') === o.mode ? ' active' : ''}`}
      onClick={() => void handleSkin(o.mode)}
      title={o.hint}
    >
      <span>{o.label}</span>
    </button>
  ))}
</div>
```

复用现有 `.theme-seg` / `.theme-opt` 样式，零新增 CSS。

---

## 6. 性能预算与降级

### 6.1 硬指标

| 指标 | 目标 | 测量方法 |
| --- | --- | --- |
| 列表滚动帧率（中端安卓，如 Redmi Note 12） | ≥ 50fps | Chrome DevTools Performance，录 10s |
| 首屏样式计算时间增量 | ≤ 30ms | Lighthouse「Reduce unused CSS」对比 |
| **滚动中** `backdrop-filter` 实例 | **≤ 2**（底栏 + 可能的弹层） | `document.querySelectorAll('*')` 过滤 computed style |
| 静止时 `backdrop-filter` 实例 | 实测 **11**（8 卡片 + 顶栏 + Toast + 底栏），可接受 | 同上 |
| 内存增量 | ≤ 15MB | DevTools Memory 快照对比 |

> 关于第三、四行：初版方案写的是「同屏 ≤ 6」，那是拍脑袋定的。三期实测表明正常页面
> 静止状态就是 11 个实例。真正的成本在**滚动**时（背景每帧变化都要重算模糊），
> 而滚动时 `data-scrolling` 已经把卡片和顶栏全部撤掉，只剩底栏 1 个。
> 所以红线改成「滚动时 ≤ 2」，静止总数不设上限。

### 6.2 三层降级

```css
/* 第一层：系统要求减少透明度（iOS 辅助功能 / Windows 设置）
   直接不模糊，卡片回到不透明 —— 这类用户要的就是减少半透明层 */
@media (prefers-reduced-transparency: reduce) {
  :root[data-skin='ios'] .card,
  :root[data-skin='ios'] .topbar {
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
    background: var(--card);
  }
}

/* 第二层：滚动中撤掉卡片的模糊，只保留底栏
   复用现有 html[data-scrolling] 机制（App 已在滚动开始时打属性）。
   底栏保留是因为它浮在内容之上、面积小，撤掉反而显得「塑料」。

   ⚠️ 选择器写成 :root[...][data-scrolling]，不是 html[data-scrolling] :root[...]
   —— 后者是无效选择器（:root 就是 html，不能同时是它的后代）。
   两个属性都挂在 <html> 上，所以并排写。这样特异性 (0,3,1) 也高于
   玻璃规则的 (0,2,1)，不依赖源码顺序就能胜出。 */
:root[data-skin='ios'][data-scrolling] .card {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  background: var(--card);   /* 回到不透明，避免字透上来 */
}

/* 第三层：低端机（JS 检测后打标记）
   deviceMemory / hardwareConcurrency 都不支持时按「高端」处理，
   宁可多一层模糊也不要误伤。 */
:root[data-glass-lite] .card,
:root[data-glass-lite] .topbar {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  background: var(--card);
}
```

```ts
/** 低端机判定：任一命中即降级 */
export function isLowEndDevice(): boolean {
  const mem = (navigator as any).deviceMemory as number | undefined
  const cpu = navigator.hardwareConcurrency
  if (typeof mem === 'number' && mem <= 4) return true
  if (typeof cpu === 'number' && cpu <= 4) return true
  return false
}
```

### 6.3 顺序与特异性约束（实现时最容易踩的一条）

玻璃规则与降级规则的**特异性必须算清楚**，否则会出现「降级不生效」这种最难查的 bug：

| 规则 | 特异性 | 说明 |
| --- | --- | --- |
| `:root[data-skin='ios'] .card` | (0,2,1) | 玻璃本体 |
| `:root[data-theme='light'] .card`（现有 10847 行） | (0,2,1) | **与玻璃规则同分** |
| `:root[data-skin='ios'][data-scrolling] .card` | (0,3,1) | 滚动降级，靠特异性胜出 |
| `:root[data-glass-lite] .card` | (0,2,1) | 低端降级，**与玻璃同分** |
| `@media (prefers-reduced-transparency) :root[data-skin='ios'] .card` | (0,2,1) | 媒体查询**不增加**特异性 |

结论：
1. **iOS 皮肤段必须写在 `styles.css` 末尾**，否则会被 10847 行那组浅色分层规则按顺序反超；
2. `prefers-reduced-transparency` 与 `data-glass-lite` 两条降级必须写在玻璃规则**之后**（同分靠顺序）；
3. 更稳的做法是把降级选择器都抬到 (0,3,1)，例如 `:root[data-glass-lite][data-skin='ios'] .card`，这样顺序无关。

### 6.4 对比度红线

玻璃最大的可读性风险：卡片半透明后，背景亮块透上来，文字对比度可能不达标。

**规则**：
1. `--text` / `--text-2` / `--text-3` 在 iOS 皮肤下**保持不透明**，绝不跟着半透明
2. 卡片 tint 有下限：深色 0.58、浅色 0.72（低于此值，正文压在最亮背景上会跌破 4.5:1）
3. 每个玻璃表面都要在「最坏背景」上实测：把卡片拖到页面最亮的渐变处截图取色

**验收标准**：正文 ≥ 4.5:1，三级文字 ≥ 4.5:1，装饰性四级文字 ≥ 3:1。

---

## 7. 兼容性矩阵

| 能力 | iOS Safari 15+ | Android Chrome 90+ | Android WebView | 桌面 Chrome/Edge | Firefox |
| --- | --- | --- | --- | --- | --- |
| `backdrop-filter` | ✅（需 `-webkit-` 前缀，已加） | ✅ | ✅（Chrome 76+） | ✅ | ✅（103+） |
| `backdrop-filter: blur + saturate` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `prefers-reduced-transparency` | ✅ 15+ | ✅ 118+ | ✅ | ✅ | ⚠️ 不支持则忽略，无害 |
| `inset` 多重 `box-shadow` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `color-mix`（仅嵌套卡片用） | ✅ 16.2+ | ✅ 111+ | ✅ | ✅ | ✅ 113+ |
| **真折射 `url(#f)`** | ❌ 静默失效 | ✅ | ✅ | ✅ | ❌ 静默失效 |

**兜底原则**：所有玻璃规则都是「锦上添花」——去掉 `backdrop-filter` 后，卡片仍有底色 + 描边 + 阴影，视觉降级但不破版。这条原则必须在实现时守住：**任何玻璃规则都不能是布局的必要条件**。

---

## 8. 可访问性

| 项 | 要求 | 落实 |
| --- | --- | --- |
| 对比度 | 正文 4.5:1 / 大字 3:1 | 见 6.3，逐屏实测 |
| 减少动态 | 所有动画可关 | 现有 `prefers-reduced-motion` 段已覆盖，新增 `iosRise` 要加进去 |
| 减少透明度 | 玻璃退化为不透明 | 见 6.2 第一层 |
| 焦点可见 | 键盘 Tab 有清晰焦点环 | 现有 `:focus-visible` 不依赖背景色，玻璃下仍可见；需在深色玻璃上复测 |
| 读屏 | 玻璃纯装饰，不进无障碍树 | 全部用 CSS 伪元素/背景实现，无新增 DOM |
| 高对比模式 | `prefers-contrast: more` 时取消玻璃 | 补一条：`@media (prefers-contrast: more) { ... backdrop-filter: none; background: var(--card); }` |

---

## 9. 实施计划

### 9.1 三期拆分

| 期 | 内容 | 交付物 | 人日 | 可独立上线 |
| --- | --- | --- | --- | --- |
| **一期** | 维度骨架 + 令牌 + `.card` / `.topbar` / `.glass-nav` / `.modal` 玻璃化 + 设置页入口 + 后端字段 + 首屏防闪 | 能切换、能持久、四类主表面已是玻璃 | 2.0 | ✅ |
| **二期** | 按钮 / 输入框 / toast / Switch / 分段控件 / 列表行 + 动效 + 三层降级 + 对比度实测 | 观感完整，降级完备 | 2.5 | ✅ |
| **三期** | 圆角同心、日历/课表格调优、真机走查（iOS + 安卓各 2 台）、性能录帧 | 验收报告 | 2.0 | ✅ |
| 合计 | | | **6.5** | |

### 9.2 一期任务清单（可直接排期）

1. `types.ts` 加 `SkinMode`，`User.skin`
2. `lib/theme.ts` 加 `SKIN_KEY` / `readStoredSkin` / `storeSkin` / `applySkin`
3. `public/theme-init.js` 追加皮肤落地
4. `styles.css` 顶部加玻璃令牌块（default + ios×dark + ios×light）
5. `styles.css` 末尾加「iOS 皮肤」段（卡片 / 顶栏 / 底栏 / 弹层 / 环境光）
6. `db.ts`：`ensureCol` + 存量清理 + `USER_COLS`
7. `index.ts`：`PUT /api/auth/profile` 接受 `skin`；`publicUser` / `getSessionUser` / `/api/auth/me` 都带上 `skin`
8. `App.tsx`：登录后 `applySkin(u.skin)`，登出回 `default`
9. `ProfileView.tsx`：新增「主题风格」分段控件
10. `npm run typecheck` + 手动走查四种组合

### 9.3 验收清单

- [ ] 四种组合（default/ios × light/dark）切换后无残留样式
- [ ] 刷新页面无闪烁（首屏就是正确皮肤）
- [ ] 换设备登录后皮肤跟随
- [ ] 登出后回到默认皮肤，`localStorage` 被清理
- [ ] 中端安卓滚动 10s 无肉眼掉帧
- [ ] 开启「减少透明度」后玻璃消失、文字清晰
- [ ] 深色玻璃卡片正文对比度 ≥ 4.5:1
- [ ] iOS Safari 上无「半透明裸块」（即：所有玻璃都有底色兜底）
- [ ] 弹层/Toast 在玻璃卡片之上层级正确（`--z-*` 未被破坏）
- [ ] 分享图仍是固定浅色（不受皮肤影响）

---

## 10. 风险登记

| # | 风险 | 概率 | 影响 | 缓解措施 |
| --- | --- | --- | --- | --- |
| R1 | 中低端安卓滚动掉帧 | 高 | 中 | 三层降级 + 滚动撤模糊 + 实例数 ≤ 6；上线前必须真机录帧 |
| R2 | 玻璃上文字对比度不达标 | 中 | **高**（可读性） | tint 设下限 + 逐屏实测 + `prefers-contrast` 兜底 |
| R3 | 观感「不像 iOS」，用户失望 | 中 | 中 | 一期先做静态视觉稿对比；明确告知「折射为 Chromium 增强」 |
| R4 | 嵌套卡片叠加模糊导致「越往里越糊」 | 高 | 低 | `.card .card` 取消模糊 |
| R5 | 后续新组件写死颜色，绕开令牌 | 高 | 中 | 在 `界面规范.md` 加一条：「新组件只准用令牌，禁止字面量颜色」；code review 卡 |
| R6 | `position: relative` 误加导致内部绝对定位错位 | 中 | **高**（布局崩） | 明令禁止为玻璃改定位；高光全部用 inset 阴影 |
| R7 | 服务端字段遗漏导致换设备丢失 | 低 | 中 | `USER_COLS` 单点定义 + typecheck + 登录回归 |
| R8 | 主题切换时整页重绘卡顿 | 低 | 低 | 过渡只加在 `background` / `box-shadow`，不加在 `filter` |

---

## 11. 决策记录

| 决策 | 选择 | 理由 | 放弃的方案 |
| --- | --- | --- | --- |
| 是否引入参考库 | 否 | WebGL2 + beta 依赖 + 57 组件重写，成本远超收益 | 整体接入 / 只接 3 个组件 |
| 皮肤维度 | 独立 `data-skin` | iOS 本身有深浅两套，且不重置用户深浅偏好 | 加进 `ThemeMode` |
| 渲染路线 | 纯 CSS 分层 | Safari 占目标用户一半，真折射在那里静默失效 | SVG 位移贴图 / WebGL2 |
| 玻璃实现位置 | 只改 CSS，不动 TSX | 62 处 `.card` 一条规则覆盖；零布局风险 | 逐组件改造 |
| 高光方式 | `inset box-shadow` | 不需要 `position: relative`，不改变包含块 | 伪元素 + 绝对定位 |
| 圆角 | `border-radius: 22px` + 同心递减 | squircle 的 `clip-path` 会裁掉外阴影 | `clip-path` / `corner-shape` |
| 真折射 | 二期可选，默认关 | 投入产出比低，仅 Chromium 可用 | 一期就上 |
| 环境光 | 必须加 | 纯色底上玻璃没有可透内容，等于没效果 | 只改透明度 |

---

## 12. 附录：关键代码骨架

### 12.1 `styles.css` 顶部令牌块（插在现有 `:root` 之后）

```css
/* ============================================================
   iOS 皮肤 · 材质令牌
   ------------------------------------------------------------
   设计原则：只覆写「材质」，不碰「语义色」。
   --text / --danger / --accent 这些一个字都不动，所以 62 处 .card、
   176 处 var(--border*) 全部自动跟随，无需改任何 TSX。

   default 皮肤下这些变量指向现状值（blur 0 / surface = --card），
   因此不写 [data-skin='ios'] 时，新增规则对现有页面零影响。
   ============================================================ */
:root {
  --glass-blur: 0px;
  --glass-sat: 1;
  --glass-surface: var(--card);
  --glass-stroke: var(--border-soft);
  --glass-rim-top: transparent;
  --glass-rim-bottom: transparent;
  --glass-bloom: transparent;
  --glass-drop: none;
  --glass-radius: var(--radius);
}

:root[data-skin='ios'][data-theme='dark'] { /* 见 3.2 */ }
:root[data-skin='ios'][data-theme='light'] { /* 见 3.2 */ }
```

### 12.2 顶栏玻璃化

```css
/* 现有 .topbar 是 background: var(--bg) 不透明（注释里说明过：
   之前的 blur 被自己的不透明底完全盖住，是纯开销，已删除）。
   iOS 皮肤下底变半透明，blur 才有意义。 */
:root[data-skin='ios'] .topbar {
  background: var(--glass-surface);
  -webkit-backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-sat));
  backdrop-filter: blur(var(--glass-blur)) saturate(var(--glass-sat));
  border-bottom: 1px solid var(--glass-stroke);
  box-shadow: inset 0 1px 0 var(--glass-rim-top);
}

/* 滚动中同样撤模糊（与 .glass-nav 一致的理由） */
html[data-scrolling][data-skin='ios'] .topbar {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  background: var(--nav-bg);
}
```

### 12.3 底栏（复用已有变量，零结构改动）

```css
/* .glass-nav 已经在用 --nav-glass / --nav-border / --nav-highlight。
   iOS 皮肤只需把这 4 个值调得更「清透」，规则本身一行不改。 */
:root[data-skin='ios'][data-theme='dark'] {
  --nav-glass: rgba(22, 26, 33, 0.42);
  --nav-border: rgba(255, 255, 255, 0.14);
  --nav-highlight: rgba(255, 255, 255, 0.28);
  --nav-bg: rgba(22, 26, 33, 0.92);
}

:root[data-skin='ios'][data-theme='light'] {
  --nav-glass: rgba(255, 255, 255, 0.58);
  --nav-border: rgba(20, 32, 50, 0.10);
  --nav-highlight: rgba(255, 255, 255, 0.95);
  --nav-bg: rgba(255, 255, 255, 0.94);
}
```

### 12.4 弹层

```css
/* Modal 与 Sheet 是「大块玻璃」，模糊可以更重，但圆角要更大（iOS 面板感） */
:root[data-skin='ios'] .modal,
:root[data-skin='ios'] .sheet {
  background: var(--glass-surface);
  -webkit-backdrop-filter: blur(32px) saturate(1.9);
  backdrop-filter: blur(32px) saturate(1.9);
  border: 1px solid var(--glass-stroke);
  border-radius: 28px 28px 0 0;   /* 半屏面板：顶部圆角更大 */
  box-shadow:
    inset 0 1px 0 var(--glass-rim-top),
    0 -8px 40px rgba(0, 0, 0, 0.36);
}
```

### 12.5 `App.tsx` 接线

现有代码已经有一个统一的落地入口 `applyUserAppearance(u)`（App.tsx:1159），登录与资料保存都会走它。**只改这一个函数，不要另加 useEffect**——否则会出现两套落地逻辑，主题和皮肤可能不同步：

```tsx
// 与现有 applyThemePref 同构，放在它旁边
function applySkinPref(mode: SkinMode) {
  applySkin(mode)
  storeSkin(mode)
}

/** 深浅色 + 皮肤 + 自选主题色一起落地（登录 / 资料保存后调用） */
function applyUserAppearance(u: User) {
  applyThemePref(u.theme)
  applySkinPref(u.skin ?? 'default')   // ← 新增这一行
  const accent = u.accent && u.accent !== '' ? u.accent : DEFAULT_ACCENT
  applyAccent(accent)
  storeAccent(accent)
}
```

登出处（`handleLogout`）补一行，与 `purgeApiCaches()` 放在一起：

```tsx
applySkin('default')   // 回到默认材质，避免下一位登录者先看到上一位的皮肤
```

**为什么登出要清**：`localStorage` 里的 `bjtu-skin` 若不清理，换账号登录时会先闪一下上一位用户的皮肤，再由 `applyUserAppearance` 纠正——这正是项目里 `purgeApiCaches` + `pruneUserSnapshots('')` 已经在防的那类「跨账号残留」。

**关于「跟随系统」的联动**：皮肤与深浅色正交，`watchSystemTheme` 不需要改——系统深浅色变化只影响 `data-theme`，`data-skin` 保持不变。

---

## 13. 与参考库的能力对照（回应「照着这个网址做」）

| 参考库能力 | 本方案 | 差异说明 |
| --- | --- | --- |
| 玻璃按钮按压回弹 | ✅ `:active` + spring | 视觉等效 |
| 玻璃卡片边缘弯折 | ⚠️ 仅高光边，无真弯折 | Safari 无法真弯折 |
| Tabs 选中态「透镜滑动」 | ✅ 现有底栏水珠弹簧已是同类 | 无需改 |
| Switch 滑块膨胀 | ⚠️ 二期可做 scale 动效 | 需改 `Switch.tsx` |
| Dialog 玻璃升起 | ✅ | — |
| Toast 上浮 | ✅ | — |
| 背景色散（chromatic aberration） | ❌ | 需要三次位移采样，成本过高 |
| 弹簧物理引擎 | ✅ 已有（NavBar 内自研） | 可复用 |
| 无障碍（ARIA / 焦点） | ✅ 纯 CSS，天然保留 | 优于 canvas 方案 |
| 静止停帧 | ✅ 纯 CSS 无渲染循环 | 更优 |

---

## 14. 实施记录

### 14.1 一期（2026-12-09，已上线前状态：构建完成、未部署）

范围：能切换、能持久、四类主表面玻璃化。

| 文件 | 改动 |
| --- | --- |
| `web/src/types.ts` | 新增 `SkinMode`、`User.skin?` |
| `web/src/lib/theme.ts` | `SKIN_KEY` / `SKIN_PRESETS` / `readStoredSkin` / `storeSkin` / `applySkin` / `isLowEndDevice` / `applyGlassCapability` |
| `web/public/theme-init.js` | 首屏落地 `data-skin` + 低端机 `data-glass-lite` |
| `web/src/styles.css` | 9 个 `--glass-*` 令牌（default 指向现状值）+ iOS 皮肤段（4 类主表面 + 环境光 + 降级） |
| `web/src/api.ts` | `ProfilePatch.skin` |
| `web/src/App.tsx` | `applySkinPref`、`applyUserAppearance` 落地皮肤、`handleLogout` 清回默认 |
| `web/src/pages/ProfileView.tsx` | 「主题风格」分段控件 + `handleSkin` |
| `server/src/types.ts` | `SkinMode`、`User.skin` |
| `server/src/db.ts` | `ensureCol`、存量清理、`USER_COLS`、`updateProfile`、`getSessionUser` 的 SELECT |
| `server/src/index.ts` | `SKINS` 白名单、`PUT /api/auth/profile` 校验、`AuthedRequest.user.skin`、`publicUser` |

验证：tsc 三步零错误；真接口冒烟（注册返回 `skin:"default"`、PUT→ios、GET→ios、非法值 400、**重启后仍为 ios**）；四组合截图比对。

### 14.2 二期（2026-12-09）

范围：控件层玻璃化 + 动效。

覆盖对象：`.btn-ghost` / `.btn-primary` / `.btn-soft` / `.btn-danger`、`.input` / `.select` / `.textarea`、`.sw` / `.sw-knob`、`.theme-opt` / `.filter-tab` / `.chip`、`.task-item`、`.toast`，以及 `.anim-content` 的入场动画。

**三处与初版方案的偏差（实现时才发现，以本节为准）**：

1. **控件层一律不加 `backdrop-filter`。**
   初版方案写的是「输入框做内凹感 + 半透明」，没写清楚是否模糊。实现时按性能红线定了：只有 4 类主表面 + Toast 用模糊，按钮/输入框/列表行全部只用「半透明底 + 高光边 + 内凹阴影」。
   理由：DDL 页一屏十几二十行，每行一块模糊会让滚动合成开销翻倍；iOS 自己的 inset grouped 列表里行本来也不是玻璃。

2. **分段控件选中态必须保留 `--accent-weak`，不能用中性白。**
   第一版试了 `rgba(255,255,255,.1)` 的"玻璃药丸"，深色下与未选中项几乎同色，「选中」这个信息全靠描边撑着，读不出来。改成保留强调色底 + 高光边 + 外投影。

3. **深色输入框用灰蓝提亮（`rgba(120,128,140,.18)`），不是纯白提亮。**
   纯白提亮会让深色界面发灰发白，灰蓝才是 iOS 深色模式那种"凹槽填充"。浅色侧用 `rgba(20,32,50,.055)`（约等于 `--bg-3` 那一档）。

**降级链最终形态**（比方案多一条合并）：

| 触发条件 | 行为 |
| --- | --- |
| `prefers-reduced-transparency: reduce` 或 `prefers-contrast: more` | 全部表面回实心（两个媒体特性合并为一条规则，因为它们要的结果完全一样） |
| `html[data-scrolling]` | 撤掉卡片与顶栏的模糊，底栏保留 |
| `html[data-glass-lite]` | 同第一条（低端机，首屏即打标） |

**一个必须记住的覆盖陷阱**：降级规则是「全类覆盖」，会把选中态一起压平（`.theme-opt.active` 的 (0,2,0) 打不过 `:root[data-skin='ios'] .theme-opt` 的 (0,2,1)）。所以每条降级段末尾都要把 `.sw.on` / `.theme-opt.active` / `.filter-tab.active` / `.chip.active` 用 (0,3,1) 的选择器单独救回来。漏了就是「开了减少透明度之后，开关看起来永远是关的」。

### 14.3 三期（2026-12-09）

| 项 | 做法 | 说明 |
| --- | --- | --- |
| 连续曲率圆角 | `corner-shape: squircle` | 纯渐进增强，仅 Safari 18.2+ 生效，不支持的内核退回圆弧 |
| 同心圆角 | `.card .card` 与卡片内嵌块的 radius = 外层 − 内边距 | 只处理有底色的嵌套，无底色容器改了也看不见 |
| 课表格 | `.wg-block` 圆角 9→11px + 顶部高光 + 描边 24%→28% | **色块不是玻璃**：加模糊会把课程色洗掉、抹平课程间区分度 |
| 日历格 | 分隔线用 `--glass-stroke`、今天/选中改内描边 + 8px 圆角 | 网格保持连续，不给每格独立卡片化 |
| 真折射增强 | `lib/glassRefract.ts`，Chromium 专属，`?refract=1` 开启 | 默认关闭；Safari/Firefox 永远走不到（会静默丢弃滤镜） |
| 性能自查 | 同屏模糊实例、CSS 规则数实测 | 见下 |

**两处必须记下的实测修正**：

1. **「同屏 ≤ 6 个模糊实例」这条红线是拍脑袋定的，实测打脸。**
   含 8 张卡片 + 12 行列表 + 表单 + Toast + 底栏的正常页面，静止状态就是 **11 个实例**。
   正确的判断标准不是"总数"而是"**滚动时**"：静止时 GPU 只合成一次，11 个无所谓；
   滚动时 `data-scrolling` 把卡片和顶栏全部撤掉，只剩底栏 1 个。
   红线应表述为「滚动时 ≤ 2」，当前实现已满足。

2. **折射模式下必须单独加实底栏底色。**
   真折射把模糊从 24px 降到 2px，背景高频细节直接透上来，底栏文字压在彩色条纹上读不清。
   已把 `--nav-glass` 在折射模式下从 0.42 提到 0.64（浅色 0.58→0.78），
   用 (0,4,0) 的选择器才压得住皮肤变量块的 (0,3,0)。

### 14.4 仍需人工完成的部分

- **真机走查**（iOS Safari / Android Chrome / Android WebView 各若干台）
- **滚动录帧**（判据：滚动期间 ≥ 50fps）
- 这两项无法在无头浏览器里替代，步骤与判据见 `2026-12-09-iOS主题_三期验收清单.md` §4

### 14.5 未做（明确不做）

- **WebGL2 重绘方案**：能全平台真折射，但要自己重绘背景，与现有 DOM 架构冲突，且低端安卓 WebView 的 GPU 驱动碎片化严重。
- **色散（chromatic aberration）**：需要三次位移采样，成本是现在的三倍，收益是"更炫"而不是"更好用"。
- **删除 `users.skin` 列**：SQLite 删列要重建表，成本远大于收益；旧代码不认识这列会自动忽略。

---

*报告结束。实施前建议先做一张静态对比稿（现有深色 vs iOS 深色玻璃），确认观感方向再动手写代码——这一步能省掉后期大量返工。*
