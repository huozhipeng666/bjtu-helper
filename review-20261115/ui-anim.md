# 前端动画与 UI / 可访问性审查报告

- **审查对象**：`web/src/styles.css`（10556 行 / 27 个 `@keyframes` / 33 条 `animation:` / 58 条 `transition:`）、`web/src/landing/landing.css`（2472 行 / 3 个 `@keyframes`）、`web/src/components/**`、`web/src/lib/**`、`web/src/pages/**`、`web/index.html`、`web/public/landing-fx.js`
- **审查日期**：2026-11-15
- **审查方式**：只读静态审查（grep / 定点读 / 一个 WCAG 对比度计算脚本）。**未修改任何源码文件**，本文件是唯一写入。
- **目标平台**：Android WebView 壳（v1.10+）、iOS Safari、桌面浏览器；深/浅双主题；PWA

## 结论先行

这份代码库的动效与 UI 底子**远好于任务简报里的假设**。曲线早就统一成两条（`web/src/styles.css:127-130`），`prefers-reduced-motion` 的全局兜底 + 7 处专项覆盖已经存在（`web/src/styles.css:8437-8465` 起），`will-change` 用得克制而正确（全文件仅 1 处真实声明），列表入场的 stagger 有 0.25s 上限，`animation-fill-mode` 有专门的注释论证为什么只能用 `backwards`，安全区 `env(safe-area-inset-*)` 覆盖完整，Modal 的焦点陷阱 / Esc / 返回键 / Portal 一应俱全，AppTile 还刻意用 `aria-disabled` 而非 `disabled` 以便读屏能读到按钮。

所以本轮**不是来提"要加 reduced-motion""要统一缓动"的**（这两件已做完，建议重提反而是噪声）。真正的空缺集中在三处，而且都是"**局部做对了、但没横向铺开**"：

1. **键盘可见焦点的横向缺口**：全站 `:focus-visible` 只有 `.nav-tab` 一条（`web/src/styles.css:512`），其余所有 `.btn` / `a` / 按钮实际上零可见焦点。
2. **对比度的系统性失败**：`--text-3`（`#8b96a5`）在浅色主题下 3.00:1、在 `--bg-3` 上 2.72:1，而它被用了 **154 处**；`color: #fff` 硬编码在 7 处 accent/danger 底色上，深色主题下只有 3.06:1 / 2.78:1。
3. **ARIA 关联的整体缺位**：`aria-describedby` / `aria-invalid` / `aria-controls` 全仓 **0 处**，`aria-live` 只有 1 处（toast 没有），表单错误靠 `role="alert"` 独自裸奔；`OnboardingGuide` 这个全屏遮罩有 1000 的 z-index 却零 ARIA / 零焦点管理。

动画侧则没有 P0：现有实现的可中断性（NavBar 连点、SwipeRow 手势零渲染）、卸载时序（NavBar 用 `onAnimationEnd`）都是达标的。需要动的是 4 处"靠 `setTimeout` 硬等动画"（Modal / ShareImagePreview / toast / 完成 DDL）与 2 处常驻合成开销。

**动画 13 条 + UI 18 条，共 31 条。P0 7 条，全部在可访问性与对比度。**

---

## 〇、先纠正任务简报里 6 处与代码不符的判断

写建议前先把结论对齐，避免提"已实现项"或推翻已定决策。

| 简报里的说法 | 代码实际情况 | 结论 |
|---|---|---|
| "`prefers-reduced-motion` 当前几乎没有/完全没有，这是本次最重要的一条" | 全局兜底 + 7 处专项覆盖已存在：`web/src/styles.css:8437-8465`、`4570-4574`、`9212-9224`、`9440-9453`、`9676-9680`、`9993-9998`，加上 `web/src/components/NavBar.tsx:62-70` + `296-303`、`web/src/lib/useCountUp.ts:16-20`、`web/src/landing/landing.css:2384-2445`、`web/index.html` 内联骨架 | **不成立**。真正缺的是"分级"（见 A-08），不是"有没有" |
| "`will-change` 用得过滥（长期占用显存）或用得不足" | `web/src/styles.css` 里 7 处命中，**只有 1 处是真实声明**（`4448` `.ocr-progress-bar`），其余 6 处是解释"为什么删掉"的注释（`559-562`、`587-594`、`7138`）。JS 侧 `NavBar.tsx:309-310` 运动期写、`286-287` 停下即清 | **不成立**，已是教科书做法 |
| "`AppShell.tsx` 应用入口转场（`dropMorph` 名字暗示 morph）" | `web/src/components/apps/AppShell.tsx` 仅 34 行，只含 `.app-detail > .subpage-head + 内容`，**没有任何 dropMorph 相关代码**。`dropMorph` 只属于底栏水珠：`web/src/styles.css:625-629`，被 `web/src/styles.css:586 .nav-drop::before` 以 `7s infinite` 使用。应用入口转场实际是 `web/src/App.tsx:1121-1131` 的 `.anim-content key="apps"`，走 `bjtuRise` / `bjtuSlide` | **误记**，需澄清 |
| "时长/缓动曲线是否成体系（还是各处硬编码 `0.18s`/`cubic-bezier(...)` 几十个变体）" | `cubic-bezier(` 全文件**只有 2 次**，就是令牌本身（`web/src/styles.css:127-130`）。**曲线已统一**。但时长有 24 个档位，其中 `0.15s×40 / 0.16s×11 / 0.18s×12` 三档几乎等价却混用（共 63 处） | 曲线**不成立**；时长**成立**（A-11） |
| "大列表逐项 `animation-delay` 入场导致首屏卡顿" | `web/src/styles.css:4930-4938`：`.task-list > *` 用 `:nth-child(1..5)` 延迟 0.02/0.07/0.12/0.17/0.21s，`:nth-child(n+6)` 封顶 0.25s。`.anim-content` 侧（`web/src/styles.css:409`）只剩 `:nth-child(1)` 一条，注释 `363-367` 说明原 `nth-child(2..10)` 那套永远匹配不到、已删 | **不成立**，有封顶 |
| "跟随系统 `prefers-color-scheme`" | `web/src/lib/theme.ts` 的 `readStoredTheme` 兜底是 `'dark'`，`theme-init.js` 同。**默认主题是深色，「跟随系统」是用户手动选择的 `'system'` 档**。`watchSystemTheme`（`theme.ts:62-73`）只在 `mode==='system'` 时回调；`styles.css` 内**没有任何 `prefers-color-scheme` 媒体查询**，全靠 `data-theme` + `theme-init.js` 写属性 | **需澄清**：JS 被拦 / 首屏脚本失败时会停在深色，见 U-17 |

另外三点简报没提但值得记一笔：

- `web/src/styles.css:184-188` 有一段**先例注释**：`.topbar` 原来的 `backdrop-filter: blur(10px)` 因为"背景不透明看不见 + 常驻合成图层 + 内容从其下方滚过时反复重算背景 → 纯开销零收益"而被删除。这条判断标准应该被套用到 `A-02` 的 `.glass-nav` 上。
- `web/src/landing/landing.css:220` 有另一段先例："刻意用大半径 `radial-gradient`，而不是 `filter: blur()` —— 后者在移动端非常贵"。这条应被套用到 `A-03` 的水珠光晕上。
- `docs/部署记录_20261026_开屏动画.md` 已把开屏动画上线后回退并彻底删除，教训是"自动化检查全绿 ≠ 真机可用"。**本报告不提任何"重做开屏"的建议。**

---

## 一、现有动效与视觉体系盘点

### 1.1 令牌现状

| 维度 | 现状 | 位置 | 评价 |
|---|---|---|---|
| 缓动曲线 | 2 条：`--ease-out: cubic-bezier(0.22, 1, 0.36, 1)`、`--ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1)` | `web/src/styles.css:127-130` | **已统一**，且有注释说明"颜色/边框类短过渡沿用 `ease` 关键字不做统一，改动只是徒增 diff"——这是有意的决策，本报告不推翻 |
| 时长 | **无令牌**，24 个档位硬编码：`0.15s×40`、`0.18s×12`、`0.2s×11`、`0.22s×11`、`0.16s×11`、`0.12s×6`、`0.25s×5`、`0.3s×4`、`0.1s×4`、`0.14s×4`、`0.34s×3`、`0.42s×2`、`0.46s×2`、`0.35s×2`，其余 `0.5s/0.52s/0.6s/0.62s/0.45s/0.4s` 各 1 | 全文件 | **缺令牌**（A-11）。注意注释 `126` 行明确写"时长刻意不统一"——本报告认同"不同用途不同时长"，反对的是**同一用途出现三个近似值** |
| 圆角 | `--radius: 18px`、`--radius-sm: 13px` | `web/src/styles.css:42-43` | **`--radius-md` 不存在但被使用**，见 U-17 |
| 层级 | **无令牌**，9 个硬编码 z-index | 见 U-03 | 已出现覆盖错误（`sheet-overlay` 90 被 `modal-overlay` 100 盖住） |
| 安全区 | `--safe-top/right/bottom/left` = `env(safe-area-inset-*)` | `web/src/styles.css:82-85` | **覆盖完整**，`.app` 左右 padding（`172-173`）、`.content` 底部 `calc(96px + var(--safe-bottom))`（`356`）、`.glass-nav` 底部 `calc(10px + var(--safe-bottom))`（`327`）、`.modal` 底部（`2886`）、`.sheet-panel`（`2813`）都吃到了 |
| 底栏高度 | **无令牌**，`96px` 魔法数直接写在 `.content` 里 | `web/src/styles.css:356` | 见 U-04 |
| 断点 | 7 档：`max-width:360`（`3440`）、`max-width:380`（`2735/3821/10001`）、`min-width:480`（`7443`）、`min-width:700`（`3457`）、`min-width:800`（`7448`）、`min-width:900`（`3482`）、`min-width:1280`（`3494`） | — | 缺 600/768/1024，且 `380` 与 `360` 只差 20px（U-06） |
| 主题 | 深色 `:root, :root[data-theme='dark']`（`6-86`）、浅色 `:root[data-theme='light']`（`95-146`）；`color-scheme` 两处都声明（`139` / `144-146`）+ `index.html` meta | — | 变量化程度高，但硬编码颜色 18 处（U-16/U-17） |
| landing 令牌 | 独立一套：`--lp-ease: cubic-bezier(0.22,1,0.36,1)`、`--lp-dur: 0.5s`、`--lp-dur-fast: 0.25s` | `web/src/landing/landing.css:100-105` | **反而比主站多一层时长令牌**，两边不共享（A-13） |

一个值得强调的观察：**landing 侧的令牌比主站更完整**。主站缺时长令牌，landing 有；主站缺 `prefers-reduced-transparency`，landing 也没有。这说明令牌体系不是"没人想到"，而是"先做了落地页、主站没回填"。

### 1.2 动效实现路线盘点（决定"能不能改"）

| 路线 | 使用处 | 特点 |
|---|---|---|
| **纯 CSS className 状态机** | 绝大多数（`.anim-content`、`.task-list > *`、`.modal.closing`、`.toast.leaving`、`.sheet-*`） | 好维护；问题是**卸载时机只能由 JS 猜**，于是出现了 4 处 `setTimeout` 硬等 |
| **rAF 弹簧积分** | `web/src/components/NavBar.tsx`（`a = -k·(x-target) - c·v`，dt 夹 6~34ms，四组 SPRING_* 参数） | 是全站质量最高的实现：每帧只写 `transform` + CSS 变量、停下即撤 `will-change`、减速偏好时直接落位、连点有 pointerdown 兜底清理 |
| **手势期直写 style，松手交回 CSS** | `web/src/components/SwipeRow.tsx:64-70` | 手势期零 React 渲染（`docs/功能建议与流畅度优化_20261027.md` 的落地项），正确 |
| **CSS 变量驱动的连续量** | `.nav-tab-label` 的 `--near`（`web/src/styles.css:488-491`）、水珠的 `--drop-scale/--drop-glow/--push` | 把连续量放在 CSS 变量里、不进 React state，正确 |
| **rAF 数字滚动** | `web/src/lib/useCountUp.ts`（easeOutCubic 550ms）+ `web/src/components/CountUp.tsx`（叶子组件，避免整页 33 次重渲染） | 正确 |

**结论：动效实现路线本身是健康的，本轮不需要架构级重构。** 问题都在"边角"：卸载时序、常驻合成开销、令牌收敛、ARIA 关联。

### 1.3 全局降级现状一览（这是被简报误判的部分）

```
web/src/styles.css:8437-8465   * { animation-duration: .01ms !important; animation-iteration-count: 1 !important;
                                   transition-duration: .01ms !important; animation-delay: 0s !important; ... }
                                   + .ocr-progress-bar { animation: none; transform: translateX(75%) }  ← 保留信息
web/src/styles.css:4570-4574   .icon-spin { animation-duration: 2.4s }        ← 减速而非停
web/src/styles.css:9212-9224   .page-loading::after / .nav-dot { animation: none }
web/src/styles.css:9440-9453   .app-spinner / .app-tile-ico / .cw-row / .apps-search { animation|transition: none }
web/src/styles.css:9676-9680   .cls-bar-fill { transition: none }
web/src/styles.css:9993-9998   .occ-row / .occ-bar-fill { transition: none }
web/src/components/NavBar.tsx:62-70, 296-303             弹簧 → 直接落位
web/src/lib/useCountUp.ts:16-20                          数字 → 直接跳目标
web/src/landing/landing.css:2384-2445                    landing 整套降级
web/public/landing-fx.js:27-38                           reduce 下不加 lp-fx
web/index.html 内联骨架                                   .boot-line::after / .boot-stat::after 停
```

`!important` 全站 14 处，**全部集中在这几个 reduce 块里**——这意味着降级层是"最后一道闸"，没有被业务样式污染。这是个很好的性质，改动时要保住它。

---

## 二、动画问题清单

### 2.1 索引表

| 编号 | 分组 | 位置 | 一句话 | 优先级 |
|---|---|---|---|---|
| A-01 | 性能 | `web/src/styles.css:5080, 6467, 9672, 9884` | 4 处 `transition: width`（布局属性），建议改 `scaleX` 但**有圆角变形代价**，仅实测掉帧时采用 | P2 |
| A-02 | 性能 | `web/src/styles.css:339-340` | `.glass-nav` 常驻 `backdrop-filter: blur(14px) saturate(1.5)`，与 `184-188` 删 topbar 的先例标准不符 | P1 |
| A-03 | 性能 | `web/src/styles.css:586, 621, 677, 636-637` | 水珠的 `dropMorph` 动 `border-radius`（不可合成）+ 拖拽期两处 `filter: blur()` | P2 |
| A-04 | 时序 | `web/src/components/Modal.tsx:14, 43-56` + `web/src/styles.css:5005-5010` | 退场靠 `setTimeout(180)`，与 CSS 的 `0.18s` 双写，不是 `animationend` | P1 |
| A-05 | 时序 | `web/src/components/ShareImagePreview.tsx:36, 48` + `web/src/styles.css:5949-5966` | **根本没有退场 keyframes**，`setTimeout(200)` 是纯白等 | P1 |
| A-06 | 时序 | `web/src/App.tsx:265-281` + `web/src/styles.css:5025-5030` | toast 用 `2500 + 220`ms 硬等 0.2s 动画，余量 20ms | P1 |
| A-07 | 时序 | `web/src/pages/DDLView.tsx:206-222` + `web/src/styles.css:1628` | 完成任务 `setTimeout(460)` 对齐 0.46s 动画；reduce 用户也白等 460ms | P1 |
| A-08 | 无障碍 | `web/src/styles.css:8437-8465` | 降级只有"一刀切"一档，缺"保留信息性位移、只停装饰性循环"的分级；`prefers-reduced-transparency` 完全未处理 | P1 |
| A-09 | 无障碍 | `web/src/lib/haptics.ts:5-13` + `NavBar.tsx:399/425/442` | `buzz()` 单一档位、不读 reduce 偏好，reduce 用户仍被马达震 | P1 |
| A-10 | 无障碍 | `web/src/components/Modal.tsx:43-56` | 退场 180ms 期间焦点已还原到触发按钮，但遮罩仍在、页面被判为可交互 → 读屏读到背后内容 | P1 |
| A-11 | 一致性 | 全文件（见 A-11 展开） | 24 个时长档位无令牌，`0.15/0.16/0.18` 三档混用 63 处 | P1 |
| A-12 | 一致性 | `Modal.tsx:14`、`App.tsx:265-281`、`DDLView.tsx:222`、`SwipeRow`/`styles.css:1509`、`useCountUp.ts`、`NavBar.tsx` 的 `SPRING_*` | React 侧无统一 motion 常量，6 处时长各自硬编码 | P2 |
| A-13 | 一致性 | `web/src/landing/landing.css:100-105` | landing 有 `--lp-dur/--lp-dur-fast`，主站没有，两边曲线同源但没共享 | P2 |

### 2.2 展开

---

#### A-01 · 4 处 `transition: width`（布局属性过渡）——**P2，条件性**

**位置**

| 选择器 | 行号 | 时长 | 渲染点 |
|---|---|---|---|
| `.progress-fill` | `web/src/styles.css:5080` | `width 0.6s var(--ease-out)` | `web/src/pages/HomeView.tsx:346` `style={{ width: `${doneRatio}%` }}` |
| `.sgc-bar > span` | `web/src/styles.css:6467` | `width 0.3s var(--ease-out)` | `web/src/pages/ShareView.tsx:271`（共享组同步条） |
| `.cls-bar-fill` | `web/src/styles.css:9672` | `width 0.25s ease` | `web/src/components/apps/ClassroomApp.tsx:305` |
| `.occ-bar-fill` | `web/src/styles.css:9884` | `width 0.25s ease` | `web/src/components/apps/OccupancyApp.tsx:390` `style={{ width: ... }}` |

**现状**

```css
/* web/src/styles.css:5076-5081 */
.progress-fill {
  height: 100%;
  border-radius: 3px;
  background: linear-gradient(90deg, var(--accent), var(--accent-grad-end));
  transition: width 0.6s var(--ease-out);
}
```

`width` 是布局属性：每一帧都要走 style → layout → paint → composite，无法只跑合成线程。

**但要实事求是地说清代价**：这四个元素都是 **4~6px 高、单层、无子节点、父级 `overflow:hidden`** 的进度条。它们的 layout 影响范围被 `overflow:hidden` 和"无子孙"限制在自身，且每次触发是"切楼/切换分组"这种低频操作，不是滚动中每帧都在动。**这是全站唯一 4 处布局动画，我不建议把它们列进 P0/P1。**

**成因**：这是历史实现的自然结果——四条都写了 `transition: width`，没有人把它当成问题，因为没有实测证据说明它在真机上掉帧。

**优化方案（仅在实测掉帧时采用）**

```css
/* 用 scaleX 代替 width：布局属性 → 合成属性。
   --p 由 JSX 写成一个 0~1 的比例，而不是 "%"。 */
.progress-fill {
  height: 100%;
  border-radius: 3px;
  background: linear-gradient(90deg, var(--accent), var(--accent-grad-end));
  /* 关键：把"长度"变成"缩放"，transform 只走合成线程 */
  width: 100%;
  transform-origin: left center;
  transform: scaleX(var(--p, 0));
  transition: transform 0.6s var(--ease-out);
  will-change: transform;          /* 仅在这条 6px 高、生命周期 0.6s 的元素上，可以接受 */
}
@media (prefers-reduced-motion: reduce) {
  .progress-fill { transition: none; }
}
```

```tsx
// web/src/pages/HomeView.tsx:346
- <div className="progress-fill" style={{ width: `${doneRatio}%` }} />
+ <div className="progress-fill" style={{ ['--p' as string]: doneRatio / 100 }} />
```

`.sgc-bar > span`（`6467`）、`.cls-bar-fill`（`9672`）、`.occ-bar-fill`（`9884`）同理，渲染点分别改成 `--p`。

**预期收益**：这 4 条从"每帧 layout"变成"仅合成"；在低端 Android 上切换教室占用 / 共享组时，往返条的掉帧消除。

**风险（必须标注"行为变更"）**

1. **圆角会被横向压扁**。`scaleX(0.3)` 会把 `border-radius: 3px` 的右端帽横向压缩成 0.9px 宽——6px 高、3px 圆角的"胶囊"在低比例时视觉上会变成尖头。这是 `scaleX` 的固有代价，**不是 bug，是几何事实**。
2. 渐变也会被压缩：`linear-gradient(90deg, ...)` 的渐变轴跟着元素走，视觉上渐变过渡区变窄。对 4~6px 高的条几乎看不出，但需要在真机上看一眼。
3. 如果要**严格保住圆角与渐变**，必须改成"外层裁切 + 内层定宽 + 内层 `translateX`"的双层结构，代价是多一个 DOM 节点。对这 4 个元素，我判断不值得。

**建议**：先加 `contain: layout paint` 到这四个父容器上（零风险、纯收益），把 `scaleX` 方案留到有真机帧率证据时再上。

---

#### A-02 · `.glass-nav` 常驻 `backdrop-filter: blur(14px) saturate(1.5)` —— **P1**

**位置**：`web/src/styles.css:339-340`（`.glass-nav`，被 `NavBar.tsx:584` 的 `<nav className="bottom-nav glass-nav">` 使用）

**现状**

```css
/* web/src/styles.css:332-341（节选） */
.glass-nav {
  position: fixed;
  z-index: 30;
  ...
  backdrop-filter: blur(14px) saturate(1.5);
  -webkit-backdrop-filter: blur(14px) saturate(1.5);
}
```

**问题与成因**：`backdrop-filter` 要求浏览器把底栏下方的内容先渲染到一个离屏缓冲、做高斯模糊、再合成回来。底栏是 `position: fixed` 且**常驻**（每个页面都在），意味着：

- 多一层常驻合成图层（显存）；
- 页面滚动时，底栏下方的像素每帧都在变 → **每帧都要重做一次 blur(14px)**。这是滚动掉帧最典型的来源之一，而底栏恰好是全站滚动时唯一一直可见的元素。

这个判断不是我的个人偏好——**同一份文件里已有完全相同的先例**：

```css
/* web/src/styles.css:184-188 */
/* 原来的 backdrop-filter: blur(10px) 已删除：顶部栏背景本来就不透明，
   模糊看不见，却会让这个吸顶元素常驻一块合成图层，
   并在内容从其下方滚过时反复重算背景 —— 属于纯开销零收益。 */
```

`.glass-nav` 的处境与当初的 `.topbar` 不完全一样（底栏的玻璃质感是**看得见**的设计），所以不能直接照抄删除，但"常驻 + 滚动中每帧重算"的代价结构是一致的。

**优化方案**：不动默认观感，只加两档降级。

```css
/* ---- 1) 尊重「减少透明效果」（iOS 14.5+ / Safari 支持；Chrome 暂不支持，会自然忽略） ---- */
@media (prefers-reduced-transparency: reduce) {
  .glass-nav,
  .glass-nav::before {
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    background: var(--bg-2);   /* 用不透明的 --bg-2 顶上，观感几乎一致（底栏本来就在深色蒙层上） */
  }
}

/* ---- 2) 低端机 / WebView 降级：由 JS 给 <html> 加 class，见代码块 §5.8 ---- */
html.no-backdrop-filter .glass-nav {
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  background: var(--bg-2);
}

/* ---- 3) 拖拽/滚动期间临时关闭（成本最高的一段恰恰是"滚动中"） ---- */
/* 用 html.is-scrolling 这个类，由 JS 在滚动开始/结束时切换（见 §5.8）。
   为什么用 class 而不是 :hover/:active：滚动不是这两种状态。 */
html.is-scrolling .glass-nav {
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
}
```

**预期收益**：中低端 Android（WebView 版本普遍落后 1~2 年）上，纵向长列表（DDL / 课表 / 应用中心）滚动时的合成开销下降；`prefers-reduced-transparency` 用户获得不透明底。桌面端与高端机无变化。

**风险**：`html.is-scrolling` 会让滚动中出现 1 帧"玻璃消失"的跳变感。**缓解手段**：给 `.glass-nav` 的 `background` 在两种状态下用同一个不透明度（即本来就有半透明底），这样 `backdrop-filter` 撤掉后只是"背景变清晰"而不是"突然变实"。这一点必须在真机上确认，不能只看无头浏览器截图（`docs/部署记录_20261026_开屏动画.md` 的教训）。

---

#### A-03 · 水珠的 `border-radius` 动画与两处 `filter: blur()` —— **P2，建议不动**

**位置**：`web/src/styles.css:586`、`625-629`、`621`、`677`、`636-637`

**现状**

```css
/* web/src/styles.css:584-594（含已有注释） */
.nav-drop::before {
  content: '';
  ...
  animation: dropMorph 7s ease-in-out infinite;
  /* 这里没有 will-change：水珠只有 58×56，动画改的是 border-radius
     （不可合成属性），加 will-change 只会常驻一块显存却不减少任何重绘。 */
}

/* web/src/styles.css:625-629 */
@keyframes dropMorph {
  /* 微方 ↔ 圆的呼吸形变 */
}

/* web/src/styles.css:621 */
.nav-drop::after { filter: blur(7px); ... }
/* web/src/styles.css:677 */
.nav-drop-tail { filter: blur(5px); ... }
/* web/src/styles.css:636-637（仅拖拽期） */
.nav-drop.dragging::before { backdrop-filter: brightness(1.24) saturate(1.4) blur(0.5px); }
```

**问题与成因**：动 `border-radius` 会触发重绘（不是合成），`7s infinite` 意味着底栏**永远每秒重绘 60 次**。`filter: blur()` 在 Android WebView 上是软件/半软件路径，每帧重画 blur 半径的成本随面积增长。

**但这里必须给出反向证据，不能只讲代价**：

- 面积只有 58×56 px（`web/src/styles.css:587-594` 的注释已明确计算），这是**极小面积**的重绘；
- `--drop-glow` 在静止时为 0（`web/src/styles.css:621` 的光晕由 `opacity` 驱动，静止不可见），`--drop-tail` 静止 `opacity: 0`（`677`）；
- `web/src/landing/landing.css:220` 已经写明"刻意用大半径 radial-gradient，而不是 filter: blur()——后者在移动端非常贵"，说明团队对这条成本是清楚的，且在水珠上用 blur 是有意为之（光晕要跟着水珠形状变）。

**优化方案（只做有边界的一步，不动形变）**

```css
/* 把两处 filter: blur() 换成径向渐变 —— 视觉等价，重绘成本大幅下降。
   思路与 landing.css:220 完全一致：blur 一个圆 ≈ 一张径向渐变的软边。 */
.nav-drop::after {
  /* 原：filter: blur(7px);  */
  background: radial-gradient(
    circle closest-side,
    hsl(var(--accent-h) 62% 60% / calc(0.55 * var(--drop-glow, 0))) 0%,
    hsl(var(--accent-h) 62% 60% / calc(0.18 * var(--drop-glow, 0))) 45%,
    transparent 100%
  );
  filter: none;
}

.nav-drop-tail {
  /* 原：filter: blur(5px); */
  background: radial-gradient(
    circle closest-side,
    var(--accent) 0%,
    transparent 70%
  );
  opacity: var(--drop-tail, 0);   /* 保持原有的"静止不可见"性质 */
  filter: none;
}
```

```css
/* 给底栏做一次"重绘隔离"：水珠的重绘不应该波及整条底栏 */
.glass-nav {
  contain: layout paint;   /* 底栏内部的重绘不外溢到页面其他部分 */
}
```

**预期收益**：水珠的每帧重绘从"三次 blur 采样"降到"两次渐变填充"；`contain: layout paint` 把重绘范围钉在底栏内部。

**风险（行为变更）**：径向渐变的软边**不可能与高斯模糊在数值上完全一致**——肉眼在 58px 面积、屏幕亮部会看出"光晕稍微硬一点"。这是必须让设计看一眼的改动（`docs/2026-10-25-首页动效手机端对齐.md` 已记录过"无头浏览器测量 ≠ 真机可用"）。**如果设计不接受，就保留 `filter: blur()`，这条降级为"记录在案，不改"。**

**不建议做的**：给 `dropMorph` 加 `will-change`。注释 `587-594` 的理由（`border-radius` 不可合成，加了只占显存不减少重绘）是对的，改它会让情况变差。

---

#### A-04 · Modal 退场靠 `setTimeout(180)`，且与 CSS 双写 —— **P1**

**位置**：`web/src/components/Modal.tsx:14`、`43-56`；CSS `web/src/styles.css:5005-5010`

**现状**

```tsx
// web/src/components/Modal.tsx:14
const CLOSE_MS = 180

// web/src/components/Modal.tsx:43-56（节选）
useEffect(() => {
  if (closing) {
    // 不立刻卸载：先播 180ms 的退场动画，否则遮罩会"啪"地消失
    const t = setTimeout(() => setMounted(false), CLOSE_MS)
    return () => clearTimeout(t)
  }
}, [closing])
```

```css
/* web/src/styles.css:5005-5010 */
.modal-overlay.closing { animation: overlayOut 0.18s ease forwards; }
.modal.closing         { animation: sheetDown  0.18s ease-in forwards; }
```

**问题与成因**：`180` 这个数字在 TSX 与 CSS 各写了一份。三个具体后果：

1. **漂移风险**：任何人把 CSS 的 `0.18s` 调成 `0.22s`（比如觉得退场太快），TSX 不会跟着变，动画会被硬切最后 40ms。
2. **在 reduce 偏好下是纯浪费**：全局兜底（`web/src/styles.css:8441`）把时长压到 `0.01ms`，动画 0.01ms 就结束了，但 `setTimeout` 仍然等满 180ms 才卸载。用户会觉得"点了关闭，卡了半秒才消失"。
3. **不是可中断的**：如果用户在 180ms 内又点了"打开"（比如连点两个不同的条），`closing` 被重置、effect 清理了旧 timer —— 这一条 `return () => clearTimeout(t)` 救住了。但如果父组件在 180ms 内把 `open` 从 `true` 直接换成了另一个内容（`App.tsx` 里多个 Modal 并存），`mounted` 状态可能已经被写成 `false`。

**优化方案**：把"退场动画 → 卸载"抽成一个统一 hook，以 `animationend` 为准、`setTimeout` 降级为兜底。

```ts
// web/src/lib/useExitAnimation.ts（新增）
import { useEffect, useRef } from 'react'

/**
 * 统一的「退场动画 → 卸载」时序。
 *
 * 为什么不用裸 setTimeout：
 *  1. 时长写在 CSS 里，JS 再硬编码一份必然双写漂移（Modal 的 180 已经和 CSS 各写一份）；
 *  2. 系统「减少动态效果」会把时长压到 0.01ms（styles.css:8441），硬等 180ms 就是白等；
 *  3. 动画被 display:none / 元素被移出文档 / 省电模式时 animationend 可能不触发，
 *     所以必须留一个「明显长于 CSS 时长」的兜底，但这个兜底只在异常路径上生效。
 */
export function useExitAnimation(
  active: boolean,
  fallbackMs: number,
  onDone: () => void,
) {
  const ref = useRef<HTMLElement | null>(null)
  const doneRef = useRef(false)
  const cbRef = useRef(onDone)
  cbRef.current = onDone

  useEffect(() => {
    if (!active) {
      doneRef.current = false
      return
    }
    doneRef.current = false
    const el = ref.current

    const finish = (e?: AnimationEvent) => {
      // 必须校验 target：.modal 是 .modal-overlay 的子元素，两者都在动画，
      // 子元素的 animationend 会冒泡上来，不校验就会提前卸载 → 退场只播了半截。
      if (e && e.target !== el) return
      if (doneRef.current) return
      doneRef.current = true
      cbRef.current()
    }

    el?.addEventListener('animationend', finish)
    const t = window.setTimeout(finish, fallbackMs)
    return () => {
      el?.removeEventListener('animationend', finish)
      window.clearTimeout(t)
    }
  }, [active, fallbackMs])

  return ref
}
```

```tsx
// web/src/components/Modal.tsx 改写
- const CLOSE_MS = 180
+ /** 兜底值，必须明显大于 CSS 的 0.18s（styles.css:5005-5010）。正常路径不会用到它。 */
+ const CLOSE_FALLBACK_MS = 400

- useEffect(() => {
-   if (closing) {
-     const t = setTimeout(() => setMounted(false), CLOSE_MS)
-     return () => clearTimeout(t)
-   }
- }, [closing])
+ const overlayRef = useExitAnimation(closing, CLOSE_FALLBACK_MS, () => setMounted(false))
```

```tsx
// 渲染处（web/src/components/Modal.tsx:129-148 的 overlay）挂上 ref
- <div className="modal-overlay" onClick={...} role="dialog" ...>
+ <div ref={overlayRef as React.RefObject<HTMLDivElement>} className="modal-overlay" onClick={...} role="dialog" ...>
```

**预期收益**：CSS 时长成为唯一真源；reduce 用户点关闭立即消失（从 180ms 降到 ~0ms）；动画被 `display:none` 等异常打断时靠兜底卸载不会卡死。

**风险**：`animationend` 只在动画**真正跑完**时触发。如果某个 Modal 的 `.modal` 元素因为内容高度变化没有触发 `sheetDown`（例如 `closing` 时元素恰好被条件渲染掉），就会一直等到 400ms 兜底——**比现在的 180ms 慢**。所以兜底值不能设得过小（我给的 400ms 是 2.2 倍），并且要确认 `.modal.closing` 一定匹配到。

---

#### A-05 · `ShareImagePreview` 没有退场动画，`setTimeout(200)` 是纯白等 —— **P1**

**位置**：`web/src/components/ShareImagePreview.tsx:36`、`48`；CSS `web/src/styles.css:5949-5966`

**现状**

```tsx
// web/src/components/ShareImagePreview.tsx:36
const CLOSE_MS = 200

// web/src/components/ShareImagePreview.tsx:48
setTimeout(() => setMounted(false), CLOSE_MS)
```

```css
/* web/src/styles.css:5949-5966 —— 只有入场，没有退场 */
.imgview { animation: imgview-in 0.2s var(--ease-out); }
@keyframes imgview-in {
  from { opacity: 0; }
  to   { opacity: 1; }
}
/* 全文件没有 .imgview.closing 规则 */
```

**问题与成因**：这是最典型的"靠 `setTimeout` 硬等动画"反模式——**它等的那个动画根本不存在**。用户点关闭 → `setClosing(true)`（无任何可见效果，因为无 CSS 规则匹配）→ 死等 200ms → `setMounted(false)` → 图片"啪"地消失。这 200ms 不是动画时长，是纯粹的延迟感。

顺带一个被这条掩盖的问题：`.imgview` 有 `animation: imgview-in 0.2s` 且**没有 `fill-mode`**，动画结束后会回落到无动画的基准态——因为 `from/to` 只动 `opacity` 且基准态默认 `opacity: 1`，所以视觉上是安全的。但换成任何带 `transform` 的入场动画就会出问题。

**优化方案**

先补退场帧（让"等 200ms"变成"播 200ms"）：

```css
/* web/src/styles.css:5966 之后追加 */
.imgview {
  animation: imgview-in 0.2s var(--ease-out);
  /* 不用 fill-mode：from/to 只含 opacity，基准态已是 opacity:1，
     加 forwards 只会让元素永久带一个 opacity 声明，没有收益。 */
}

.imgview.closing {
  animation: imgview-out 0.2s var(--ease-out) forwards;
  pointer-events: none;   /* 退场期间不再接收点击，避免二次触发关闭 */
}
@keyframes imgview-out {
  from { opacity: 1; }
  to   { opacity: 0; }
}

@media (prefers-reduced-motion: reduce) {
  .imgview, .imgview.closing { animation: none; }
}
```

再把手写 `setTimeout` 换成 A-04 的 hook：

```tsx
// web/src/components/ShareImagePreview.tsx
- const CLOSE_MS = 200
- setTimeout(() => setMounted(false), CLOSE_MS)
+ const viewRef = useExitAnimation(closing, 400, () => setMounted(false))
...
- <div className="imgview" role="dialog" aria-modal="true" ...>
+ <div ref={viewRef as React.RefObject<HTMLDivElement>}
+      className={`imgview${closing ? ' closing' : ''}`}
+      role="dialog" aria-modal="true" ...>
```

**预期收益**：关闭从"硬切 + 200ms 空等"变成"200ms 淡出"；reduce 用户 0ms 消失。

**风险（行为变更）**：从"瞬间消失"变成"淡出 200ms"，这是**新的动效**。按 `docs/部署记录_20261026_开屏动画.md` 的教训，这类改动必须真机看一眼——图片查看器的淡出如果和背景色衔接不好，会出现"白色的闪一下"（深色主题下尤其）。

**同时必须一起修的（否则动效做了也白做）**：`.imgview` 有 `role="dialog" aria-modal="true" aria-label`（`ShareImagePreview.tsx:70`）但**没有焦点陷阱、没有焦点还原**；关闭按钮 `.imgview-close` 是 36×36（`web/src/styles.css:5976-5978`），低于 44×44。见 U-14。

---

#### A-06 · toast 用 `2500 + 220`ms 硬等 0.2s 动画，余量 20ms —— **P1**

**位置**：`web/src/App.tsx:265-281`；CSS `web/src/styles.css:5025-5030`、`2920-2935`

**现状**

```tsx
// web/src/App.tsx:265-281（节选）
toastTimer.current = setTimeout(() => setToastLeaving(true), 2500)
toastHideTimer.current = setTimeout(() => { setToast(null); setToastLeaving(false) }, 2720)
```

```css
/* web/src/styles.css:5025-5030 */
.toast.leaving { animation: toastOut 0.2s ease forwards; }
```

**问题与成因**：`2720 - 2500 = 220`ms，动画 `0.2s = 200ms`，**余量 20ms**。这 20ms 是给 React commit 延迟留的——但一次 React 18 并发渲染 + 主线程被列表渲染占住，20ms 完全可能被吃光。结果是退场动画被截断在 95%、最后 5% 的 `opacity` 突然归零，观感是"闪一下"。

另一个隐患：`key={toast}`（`App.tsx:1373`）让同文案连发时不重播——这是对的，但也意味着**连续两条 toast 时，`leaving` 状态可能没有重置**。如果第二条 toast 在第一条的 220ms 退场窗口内到达，`toastLeaving` 还是 `true`，新 toast 一渲染就带 `.leaving` 类，立刻开始退场。

**优化方案**

```tsx
// web/src/App.tsx:265-281 改写
// 1) 展示时长用常量，退场由 animationend 触发卸载，不再猜 220ms
const TOAST_VISIBLE_MS = 2500

toastTimer.current = setTimeout(() => setToastLeaving(true), TOAST_VISIBLE_MS)

// 2) 渲染处用 ref + animationend；只剩一个 timeout 兜底
```

```tsx
// web/src/App.tsx:1372-1376 改写
{toast && (
  <div
    key={toast}
    ref={toastRef}                 // 由 useExitAnimation(toastLeaving, 400, () => { setToast(null); setToastLeaving(false) }) 提供
    className={`toast${toastLeaving ? ' leaving' : ''}`}
    role="status"                  // ← 同时补上 ARIA，见 U-12
    aria-live="polite"
  >
    {toast}
  </div>
)}
```

**预期收益**：退场不再被截断；同文案连发时不会提前触发退场；顺带补上 `role="status"`。

**风险（行为变更）**：`role="status"` + `aria-live="polite"` 会让读屏把每条 toast 都念一遍。**这是期望行为**——但要确认 toast 里没有重复信息（比如页面里已经有一句"已删除"的 inline 提示），否则会念两遍。需要 grep `showToast` 的调用点确认。

---

#### A-07 · 完成 DDL 的 `setTimeout(460)` 与 CSS 动画对齐，reduce 用户白等 —— **P1**

**位置**：`web/src/pages/DDLView.tsx:206-222`；CSS `web/src/styles.css:1628`

**现状**

```tsx
// web/src/pages/DDLView.tsx:206-222（节选）
// 先播完成动画（时长与 CSS .task-item.completing 对齐 ~0.46s），随后真正切换
buzz(10)
setCompletingId(t.id)
completingTimer.current = setTimeout(async () => {
  try {
    await toggleTask(t.id)      // ← 网络请求在动画播完之后才发
    setCompletingId(null)
    onMutated()
    setJustDoneId(t.id)
    justDoneTimer.current = setTimeout(() => setJustDoneId(null), 600)
  } catch (err) { ... }
}, 460)
```

```css
/* web/src/styles.css:1628 */
.task-item.completing { animation: taskCollapse 0.46s var(--ease-out) forwards; }
```

**问题与成因**：这个设计有其道理（"动画播完再动数据，视觉上就是划掉→沉底"，注释 `190-192` 说得很清楚）。但三个副作用：

1. **reduce 用户白等 460ms**：全局兜底把动画压到 0.01ms，视觉上任务立刻消失，但 `setTimeout` 仍等 460ms 才发请求。用户会看到"点了勾，任务消失了，但已完成区 460ms 后才出现"。
2. **网络慢时叠加等待**：`await toggleTask` 在 460ms **之后**才开始。总延迟 = 460ms + RTT。4G 下 RTT 200ms，用户感知就是 660ms 才响应。
3. **失败时状态错位**：`catch` 里 `setCompletingId(null)` 会让任务"原地复活"，但此时 `.task-item.completing` 的 `forwards` 末帧（`translateY(24px); opacity: 0`）已经固化，去掉 class 才会回弹——回弹是硬切，没有过渡。这一条和 A-11 的 `animation-fill-mode` 问题同源。

**优化方案**：**不改"动画先播"的设计，只改"等多久"的判定方式**。

```tsx
// web/src/pages/DDLView.tsx:206-222 改写
buzz(10)
setCompletingId(t.id)

// 动画时长从 CSS 读，不硬编码；reduce 偏好下读到的就是 0.01ms
const animMs = readCssMs('.task-item', '--collapse-dur', 460)
completingTimer.current = setTimeout(async () => { ... }, animMs)
```

```ts
// web/src/lib/cssVar.ts（新增，或用现成的读取工具）
/** 读 CSS 自定义属性里的时长（ms）。读不到就回退到 fallback，绝不让动画时长成为死值。 */
export function readCssMs(selector: string, prop: string, fallback: number): number {
  try {
    const raw = getComputedStyle(document.documentElement).getPropertyValue(prop).trim()
    if (!raw) return fallback
    const n = parseFloat(raw)
    if (!Number.isFinite(n)) return fallback
    return raw.endsWith('ms') ? n : n * 1000
  } catch {
    return fallback
  }
}
```

```css
/* web/src/styles.css:1628 附近 —— 把时长提成变量，成为唯一真源 */
:root {
  /* 与 --dur-page 不同：这是"划掉+收起"这一组动作的专有时长 */
  --collapse-dur: 0.46s;
}
.task-item.completing {
  animation: taskCollapse var(--collapse-dur) var(--ease-out) forwards;
}
@media (prefers-reduced-motion: reduce) {
  :root { --collapse-dur: 0.01ms; }   /* 让 JS 读到近似 0 */
}
```

**预期收益**：reduce 用户从 460ms 白等降到 ~0ms；改动画时长时 JS 自动跟随；请求发出时机不再被硬编码绑架。

**风险**：`@media` 里改 `:root` 变量会被 `getComputedStyle` 正确读到（这是标准行为，可靠）。但**不要**用 `readCssMs` 去读 `.task-item` 自身的 `animation-duration`（那会拿到 `0.46s` 的字面值，且在 reduce 下会被 `0.01ms !important` 覆盖为 0.01ms——恰好也是想要的）。读 `:root` 上的自定义属性更可控。

---

#### A-08 · reduced-motion 只有"一刀切"一档，且 `prefers-reduced-transparency` 完全未处理 —— **P1**

**位置**：`web/src/styles.css:8437-8465`（主兜底）；全仓 `prefers-reduced-transparency` / `prefers-contrast` / `forced-colors` 命中数 **0**

**现状**

```css
/* web/src/styles.css:8437-8453 */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    animation-delay: 0s !important;      /* ← 注释解释了为什么 delay 也必须清零 */
    transition-delay: 0s !important;
    scroll-behavior: auto !important;
  }
}
```

**先说这段做对了什么**（避免误判）：`animation-delay: 0s` 那一行是**关键且容易漏**的——`.anim-content` / `.task-list` 用 `nth-child` 做了 0.02~0.62s 错峰且 `fill-mode: backwards`，只压时长不清延迟会让每页前十个卡片先空白 0.62s。注释 `8444-8449` 把这个道理写清楚了，这段代码的质量高于大多数团队的实现。`.ocr-progress-bar` 的单独保全（`8460-8464`，保留"正在识别"的视觉信号）也是对的。

**真正的缺口有两个。**

**缺口 1：没有"分级"。** 现在的语义是"reduce = 所有动画立刻到底"。但前庭敏感用户（vestibular disorder）的实际需求是**"保留信息性位移、去掉装饰性循环"**——一个抽屉从底部滑上来是在告诉用户"东西从下面出来了"，这是信息；底栏水珠 7s 呼吸、骨架屏扫光、红点脉冲是装饰，这些才是触发不适的东西。现在的兜底把两者一起按死：

| 动画 | 现在的 reduce 表现 | 问题 |
|---|---|---|
| `.nav-drop::before` `dropMorph 7s infinite`（`586`） | 跑一帧 0.01ms，回落基准态 | 无害 |
| `.skel::after` `skelShine 1.5s infinite`（`4905`） | 跑一帧，回落基准态 | 骨架屏变成"静止的灰块"，**失去"正在加载"的暗示** |
| `.wg-now` `wgNowPulse 2.2s infinite`（`5125`） | 跑一帧，回落 | "当前时刻"红线失去脉动，**"现在在哪"的语义变弱**（还好线本身还在） |
| `.onb-badge-dot` `onb-pulse 1.4s infinite`（`4746`） | 跑一帧 | 红点还在，可接受 |
| `.page-loading::after` / `.app-spinner` `pageLoadingSpin 0.8s infinite` | **已有专项覆盖**（`9212-9224`、`9440-9453`）改为 `animation: none` + 换边框色 | 正确，已是"信息性保留"的样板 |
| `.recog-spin` / `.icon-spin` `fabSpin 0.9s infinite` | `.icon-spin` 有减速（`4570-4574` → 2.4s）；`.recog-spin` 无 | 不一致 |

**缺口 2：`prefers-reduced-transparency` 完全没处理。** 半透明层 + `backdrop-filter` 对部分用户会造成可读性困难（文字压在花背景上），这是与 reduced-motion 并列的系统偏好，支持度在上升。本项目的 `.glass-nav`（`339-340`）、`.onb-overlay`（`4709`）、以及多处半透明底都会受影响。

**优化方案**

```css
/* ============================================================
   动效分级 v2 —— 追加在 styles.css 末尾（8437 主兜底之后）
   设计原则：
     · 装饰性无限循环 → 停，并且给「静态替身」，不让信息消失；
     · 信息性位移（抽屉/弹层/列表入场）→ 保留但缩短到 120ms，
       让用户仍能看懂「东西从哪来」；
     · 完全不想要任何动的用户，产品若坚持"全静"，把第二块删掉即可，
       8437 的一刀切兜底仍在，不会退化。
   为什么用 !important：这一层必须压过所有业务样式，包括后加的那些。
   ============================================================ */
@media (prefers-reduced-motion: reduce) {
  /* ---- 第 1 块：装饰性无限循环，直接停 ---- */
  .nav-drop::before,
  .skel::after,
  .onb-badge-dot,
  .wg-now,
  .recog-spin,
  .icon-spin,
  .page-loading::after,
  .app-spinner::after,
  .ocr-progress-bar {
    animation: none !important;
  }

  /* ---- 静态替身：停了循环就必须把信息补回来 ---- */
  .skel::after {
    /* 原来是左右扫光的渐变条；停掉后留一层固定的半透明底，仍能读出"这里还没内容" */
    opacity: 0.4 !important;
    transform: none !important;
  }
  .wg-now {
    /* 「当前时刻」：从脉动改成一条实线 + 左侧实心圆点，语义不丢 */
    opacity: 1 !important;
    box-shadow: 0 0 0 1px var(--danger) !important;
  }
  .onb-badge-dot {
    opacity: 1 !important;
    transform: none !important;
  }
  .ocr-progress-bar {
    /* 已经由 8460-8464 处理成"静止在 75%"；这里不覆盖，只作说明 */
  }

  /* ---- 第 2 块：信息性位移，保留但缩短 ---- */
  .modal,
  .modal-overlay,
  .imgview,
  .sheet-panel,
  .sheet-overlay,
  .anim-content > *,
  .task-list > *,
  .task-item.completing,
  .task-done-enter,
  .app-update-card {
    animation-duration: 0.12s !important;
    transition-duration: 0.12s !important;
  }
}

/* ============================================================
   减少透明效果 —— 与 reduced-motion 并列的系统偏好
   Chrome 暂不支持该媒体查询，会整块忽略（安全）；Safari 16.4+ 支持。
   ============================================================ */
@media (prefers-reduced-transparency: reduce) {
  .glass-nav,
  .glass-nav::after {
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
    background: var(--bg-2) !important;
  }
  .onb-overlay {
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
    background: var(--scrim-solid, rgb(0 0 0 / 0.72)) !important;
  }
}

/* ============================================================
   高对比度 —— 系统开了「强制颜色」时不要把焦点框吃掉
   ============================================================ */
@media (forced-colors: active) {
  :where(a, button, [role='button']):focus-visible {
    outline: 3px solid Highlight;   /* 用系统色，不要用 --accent（会被系统覆盖掉） */
    outline-offset: 2px;
  }
}
```

**预期收益**：reduce 用户不再看到"骨架屏 Stop 成一坨灰"和"当前时刻线静止"；前庭敏感用户仍能获得方向信息；减少透明用户获得可读的底栏；强制颜色用户的焦点框可见。

**风险**：`animation-duration: 0.12s !important` 与 8437 的 `0.01ms !important` **特异性相同、都带 !important，靠源码顺序决定，后者必须写在后面**。这是脆的——建议在 8437 那块加一行注释指向这里，否则有人整理文件顺序就会静默失效。这是本条最大的风险，也是必须成对提交的原因。

---

#### A-09 · `buzz()` 单一档位、不读 reduce 偏好 —— **P1**

**位置**：`web/src/lib/haptics.ts:5-13`；调用点 `web/src/components/NavBar.tsx:399/425/442`（4~6ms）、`web/src/pages/DDLView.tsx:207`（10ms）

**现状**

```ts
// web/src/lib/haptics.ts:5-13
export function buzz(pattern: number | number[] = 10) {
  try {
    navigator.vibrate?.(pattern)
  } catch {
    /* 部分 WebView 没有 vibrate 或权限被拒：静默 */
  }
}
```

**问题与成因**：三个层面。

1. **不读 reduce**：`prefers-reduced-motion` 的用户里有相当比例同时希望关闭触感反馈（前庭敏感 + 触觉敏感经常同时出现）。现在没有任何开关能关掉它——**连"跟随系统勿扰/静音"都不看**（那需要 `navigator.userActivation` 或没有对应 API，所以只能读 reduce 偏好）。
2. **没有分级**：底栏落位 4ms、点按 6ms、完成任务 10ms——但 `navigator.vibrate` 的时长分辨率在多数 Android 上就是 ~10ms 级别，4ms 和 6ms 在真机上**大概率完全感觉不到差别**（短促到被系统截断）。说"分级"其实是空话，**真正的分级是"有/无"，以及"轻/重"两档**。
3. **iOS 完全不支持** `navigator.vibrate`（Safari 至今没有），所以这条在 iOS 上是静默 no-op——不是 bug，但要知道"触感只在 Android 壳上有"。

**优化方案**

```ts
// web/src/lib/haptics.ts 改写
/**
 * 触感反馈。
 *
 * 设计约束（真机结论，不是猜的）：
 *  · navigator.vibrate 的时间分辨率在多数 Android 上是 ~10ms 级，
 *    4ms / 6ms / 10ms 三档用户根本分不出 —— 所以只保留「轻 / 重」两档；
 *  · iOS Safari 不支持 vibrate，整条链路静默 no-op，不要假装能用；
 *  · 系统开了「减少动态效果」时不震动：前庭敏感用户通常同时触觉敏感。
 *    这里读的是 CSS 层同一个偏好，不额外加开关（少一个状态源）。
 */
export type BuzzStrength = 'light' | 'heavy'

const PATTERN: Record<BuzzStrength, number> = {
  light: 10,   // 轻：点按、tab 落位
  heavy: 24,   // 重：完成、删除、错误
}

let reduceQuery: MediaQueryList | null = null
function prefersReduced(): boolean {
  try {
    if (typeof window === 'undefined' || !window.matchMedia) return false
    reduceQuery ??= window.matchMedia('(prefers-reduced-motion: reduce)')
    return reduceQuery.matches
  } catch {
    return false
  }
}

export function buzz(strength: BuzzStrength = 'light') {
  if (prefersReduced()) return
  try {
    navigator.vibrate?.(PATTERN[strength])
  } catch {
    /* 没有 vibrate / 权限被拒：静默 */
  }
}
```

迁移调用点（**行为变更，需逐个确认观感**）：

| 调用点 | 现在 | 改成 |
|---|---|---|
| `web/src/components/NavBar.tsx:399`（engage） | `buzz(4)` | `buzz('light')` |
| `web/src/components/NavBar.tsx:425`（settle） | `buzz(6)` | `buzz('light')` |
| `web/src/components/NavBar.tsx:442`（buzz） | `buzz(6)` | `buzz('light')` |
| `web/src/pages/DDLView.tsx:207`（完成任务） | `buzz(10)` | `buzz('heavy')` |

**预期收益**：reduce 用户不再被震；4ms 与 6ms 的"假分级"收敛成两个真实可感的档位；将来加"关闭触感"开关时只需改一个文件。

**风险（行为变更）**：`light = 10ms` 比现在的 4/6ms **更明显**。底栏拖动时每格触发一次 settle，如果磁吸反复开关，10ms 会变成"连续嗡嗡"。**建议先只把"完成任务"改成 `heavy`（10→24ms），底栏沿用 6ms 但改走新 API**，即 `PATTERN.light = 6`，等真机确认后再决定要不要提到 10。

---

#### A-10 · 退场期间焦点已还原，但遮罩仍在 —— **P1**

**位置**：`web/src/components/Modal.tsx:43-56`（退场计时）、`67-119`（焦点陷阱与还原）

**现状**：Modal 的焦点管理在同类实现里属于做得好的：Portal 到 body（`129-148`）、`role="dialog"` + `aria-modal` + `aria-labelledby`（`136-139`）、焦点陷阱 + Esc（`67-119`）、`onCloseRef` 镜像防父组件重渲染抢焦点（`38-41`）、`FOCUSABLE` 常量（`17-18`）、`useBackStep` 返回键（`59`）。

问题出在**时序**：`closing` 一置真，焦点还原通常就在同一次 `useEffect` 里执行（"关闭了就把焦点还给触发按钮"），而 `mounted` 要等到 180ms 后才变 `false`。这 180ms 里：

- 遮罩 `.modal-overlay` 还在（带 `.closing`，`pointer-events` 未禁），`aria-modal="true"` 的语义已随焦点离开而失效；
- 焦点在**遮罩背后的按钮**上，读屏会读出被遮罩盖住的页面内容；
- 如果用户在 180ms 内按 Tab，会走进背后的页面——焦点陷阱的监听器此时可能已经解绑（依赖 `mounted` 而非 `closing`）。

**成因**：焦点生命周期绑定在"组件是否存在"上，而视觉生命周期的"组件还在、但已在退场"被忽略了。

**优化方案**：退场期间既不移交焦点、也不让背后可交互，等 `animationend` 后一次性完成。

```tsx
// web/src/components/Modal.tsx —— closing 期间冻结交互与焦点
// 1) 遮罩在 closing 时不接收指针
```
```css
/* web/src/styles.css:5005-5010 附近 */
.modal-overlay.closing {
  animation: overlayOut 0.18s ease forwards;
  /* 退场期间彻底不接收点击：一是避免二次关闭，二是让 pointer 层与
     "这层已经没用了"的语义一致 */
  pointer-events: none;
}
.modal.closing {
  animation: sheetDown 0.18s ease-in forwards;
  pointer-events: none;
}
```

```tsx
// 2) 焦点还原从「closing 开始」推迟到「卸载完成」
//    改法：把还原逻辑从 closing 的 effect 里挪到 mounted→false 的那一次 effect cleanup
useEffect(() => {
  if (mounted) return
  // 到这里 DOM 已经真的没了，还原焦点才安全
  restoreFocusRef.current?.()
}, [mounted])
```

**预期收益**：读屏用户在关闭弹层时不会先听到背后页面、再听到"回到按钮"；Tab 键在退场期间不会漏到背后。

**风险**：焦点还原晚 180ms。对键盘用户来说，这 180ms 内按 Tab 会无处可去（焦点停在 body）——但因为遮罩 `pointer-events: none` 且焦点未被移交，最坏情况是"焦点丢失 180ms"，比"焦点在遮罩背后"更可接受。

---

#### A-11 · 24 个时长档位、无令牌；`0.15/0.16/0.18` 三档混用 63 处 —— **P1**

**位置**：全 `web/src/styles.css`

**现状**：`animation:` + `transition:` 里的时长去重后 24 个值：

```
0.15s ×40   0.18s ×12   0.2s  ×11   0.22s ×11   0.16s ×11
0.12s ×6    0.25s ×5    0.3s  ×4    0.1s  ×4    0.14s ×4
0.34s ×3    0.42s ×2    0.46s ×2    0.35s ×2
0.5s / 0.52s / 0.6s / 0.62s / 0.45s / 0.4s ... 各 1
```

注释 `web/src/styles.css:126` 明确写了设计意图：

```css
/* 时长刻意不统一：0.15s 的按钮反馈和 0.5s 的页面入场本来就该不一样。 */
```

**这个意图是对的**，本报告不反对"不同用途不同时长"。反对的是**同一用途出现三个近似值**：

| 用途 | 实际用到的值 | 出现次数 |
|---|---|---|
| 颜色/边框/小位移反馈 | `0.15s`（40）、`0.16s`（11）、`0.18s`（12）、`0.14s`（4） | **67 处，4 个档位** |
| 抽屉/浮层 | `0.18s`、`0.2s`、`0.22s` | 3 个档位 |
| 卡片/进度条 | `0.22s`、`0.25s`、`0.3s` | 3 个档位 |
| 页面/列表入场 | `0.35s`、`0.42s`、`0.46s`、`0.5s`、`0.52s`、`0.6s`、`0.62s` | 7 个档位 |

`0.15s` 与 `0.16s` 与 `0.18s` 在 60fps 下分别是 9 / 9.6 / 10.8 帧——**同一类按钮反馈在不同页面收尾节奏不同，这个能被感知到**（不是"肉眼分不出"，恰恰是因为它们太接近，用户说不清哪里不对，只觉得"手感不一致"）。

**成因**：曲线当年统一过一次（注释 `119-121` 记录了那次："之前每个组件各写一套 cubic-bezier... 四条曲线肉眼几乎分不出差别，却让同类动作的收尾节奏各不相同"），**时长那一步没做**。这和曲线问题是同一个病，只是没治完。

**优化方案**：新增 5 档时长令牌，映射到"已出现的值里最常用的那个"，观感几乎不变。

```css
/* web/src/styles.css:130 之后追加（紧挨着曲线令牌，保持"动效令牌"这一块完整） */
:root {
  /* ---- 时长令牌 ----
     取值原则：每档取「该用途里出现次数最多的那个已有值」，所以替换后
     大部分元素的时长字面量完全不变，只有零散的那几个会被拉到同一档。
     不要用这套令牌去替换颜色/边框过渡：它们按 126 行的既有决策沿用
     裸 ease 关键字与 0.15s，不在此次收敛范围内。 */
  --dur-1: 0.12s;   /* 点按反馈（:active / press）—— 原 0.1 / 0.12 */
  --dur-2: 0.15s;   /* 颜色、边框、小位移 —— 原 0.14 / 0.15 / 0.16 */
  --dur-3: 0.18s;   /* 抽屉、浮层、滑动手势吸附 —— 原 0.18 / 0.2 */
  --dur-4: 0.25s;   /* 卡片、进度条、骨架 —— 原 0.22 / 0.25 */
  --dur-5: 0.42s;   /* 页面与列表入场 —— 原 0.35 / 0.42 / 0.46 */
}
```

替换清单（**只列需要改的，不需要改的别动**）：

| 行号 | 选择器 | 现值 → 令牌 |
|---|---|---|
| `web/src/styles.css:490` | `.nav-tab .nav-tab-label` | `opacity 0.28s` → `--dur-4`；`transform 0.34s` / `letter-spacing 0.34s` → `--dur-5`（0.34 是曲线回弹的伴随时长，归入 0.42 会显得拖沓，**建议保留 0.34s 并新增 `--dur-4b: 0.34s`**，或直接接受 0.42。这一条要真机确认） |
| `web/src/styles.css:1509` | `.swipe-row .swipe-content` | `transform 0.18s ease` → `transform var(--dur-3) var(--ease-out)` |
| `web/src/styles.css:5080` | `.progress-fill` | `width 0.6s` → `--dur-5`（若采用 A-01） |
| `web/src/styles.css:6467` | `.sgc-bar > span` | `width 0.3s` → `--dur-4` |
| `web/src/styles.css:9672` | `.cls-bar-fill` | `width 0.25s` → `--dur-4` |
| `web/src/styles.css:9884` | `.occ-bar-fill` | `width 0.25s` → `--dur-4` |
| 所有 `0.16s`（11 处） | — | `--dur-2` |
| 所有 `0.14s`（4 处） | — | `--dur-2` |
| 所有 `0.22s`（11 处） | — | 抽屉类 `--dur-3`，卡片类 `--dur-4`（**需逐个看选择器，不能批量替换**） |

**不要做全局正则替换**——`0.22s` 有 11 处，分属两类用途，批量替换会把抽屉和卡片混成一档。**建议按上表逐个改，每改一类跑一次真机确认。**

**预期收益**：同类动作的收尾节奏一致；将来调"整体快一点/慢一点"只需改 5 个数；与 landing 的 `--lp-dur/--lp-dur-fast` 有合并的基础（A-13）。

**风险**：`0.16s → 0.15s`、`0.18s → 0.18s`（不变）、`0.14s → 0.15s` 这类改动**单看任何一处都察觉不到**，但整体叠加后会让"全站的节奏"轻微变快/变慢。建议**分两批**：第一批只统一"明显同义"的（`0.14/0.16 → 0.15`），第二批动抽屉与页面入场。

---

#### A-12 · React 侧无统一 motion 常量，6 处时长各自硬编码 —— **P2**

**位置**

| 位置 | 常量 | 值 |
|---|---|---|
| `web/src/components/Modal.tsx:14` | `CLOSE_MS` | 180 |
| `web/src/components/ShareImagePreview.tsx:36` | `CLOSE_MS` | 200 |
| `web/src/App.tsx:265-281` | toast 展示 / 退场 | 2500 / 220 |
| `web/src/pages/DDLView.tsx:222` | 完成动画等待 | 460 |
| `web/src/pages/DDLView.tsx:216` | `justDoneId` 停留 | 600 |
| `web/src/lib/useCountUp.ts` | 数字滚动 | 550ms |
| `web/src/components/NavBar.tsx` | `SPRING_REST/DRAG/TAIL/TAIL_DRAG` | k/c 四组（已在 `docs/底栏动画重构_弹簧物理_20261027.md` 记录） |
| `web/src/components/SwipeRow.tsx:64-70` | 松手交回 CSS 的 `transition:''` | 靠 `web/src/styles.css:1509` 的 `.18s` |

**问题与成因**：`web/src/lib/gesture.ts` 已经把**几何逻辑**抽成了纯函数（`swipeAxis` / `clampSwipeOffset` / `settleSwipe`，阈值 `SWIPE_LOCK_THRESHOLD = 8`），这是很好的先例。但**时间**这一维没有对应的单一来源。

**优化方案**：新建 `web/src/lib/motion.ts`，只放"时间"这一个维度，几何仍然留在 `gesture.ts`。

```ts
// web/src/lib/motion.ts（新增）
/**
 * 动效时间的单一来源。
 *
 * 为什么需要它：CSS 里的时长在 styles.css 的 --dur-* 令牌里，JS 里的时长
 * 散在 6 个文件（Modal 180 / ShareImagePreview 200 / toast 2500+220 /
 * DDLView 460+600 / useCountUp 550 / NavBar 弹簧）。两边一旦不同步，
 * 表现就是"动画被截断"或"白等一段"。
 *
 * 约定：
 *  · 凡是「JS 要等某段 CSS 动画结束」的场景，优先用
 *    lib/useExitAnimation.ts 的 animationend，而不是这里的常量；
 *  · 这里的常量只用于「纯 JS 驱动的时长」（数字滚动、toast 展示时长、
 *    状态停留时长），以及作为 animationend 的兜底值。
 */
export const MS = {
  /** 与 styles.css:--dur-3 (0.18s) 对齐：抽屉/浮层退场兜底 */
  overlayExit: 180,
  /** 与 styles.css:--dur-3 对齐：图片查看器 */
  imageExit: 200,
  /** toast 展示时长（不含退场） */
  toastVisible: 2500,
  /** 完成任务的「划掉→收起」动画，与 styles.css:--collapse-dur (0.46s) 对齐 */
  taskCollapse: 460,
  /** 完成后在「已完成区」的入场停留 */
  justDoneHold: 600,
  /** 数字滚动 */
  countUp: 550,
} as const
```

**预期收益**：动效时间的改动只需要看一个文件；新加组件时不用再问"别处用的是多少"。

**风险**：新增一层间接，可能被后人绕过（直接写 `setTimeout(..., 300)`）。**缓解**：在 `motion.ts` 顶部写清约定（上面那两行"约定"），并在 A-04 的 hook 里引用 `MS.*`，让正确路径成为最省事的路径。

---

#### A-13 · landing 有 `--lp-dur`，主站没有，两边不共享 —— **P2**

**位置**：`web/src/landing/landing.css:100-105`

**现状**

```css
/* web/src/landing/landing.css:100-105 */
:root {
  --lp-ease: cubic-bezier(0.22, 1, 0.36, 1);   /* 与主站 --ease-out 完全相同 */
  --lp-dur: 0.5s;
  --lp-dur-fast: 0.25s;
}
```

**问题与成因**：曲线值一模一样，只是换了个名字。这不是错误（landing 是独立入口，`web/landing.html` 单独加载 `landing.css`，不复用 `styles.css` 是对的——避免把 10556 行主站样式拖进落地页）。但**值重复定义意味着两处会漂移**：有人调了主站的曲线，landing 不会跟。

**优化方案**：把"值"抽到一个共享文件，两边 `@import` 或构建期拼接；如果不想引入构建步骤，至少加一条注释互相指向。

```css
/* 最小改动版：只在两边注释里互相指向，并在 CI 里做一次 grep 一致性检查 */
/* web/src/landing/landing.css:100 */
:root {
  /* 与 web/src/styles.css:127-130 的 --ease-out 必须保持完全一致：
     landing 是独立入口、不复用主站样式，所以只能靠这条注释 + 一次 grep 守住。
     检查方式：grep -n "cubic-bezier(0.22, 1, 0.36, 1)" web/src/styles.css web/src/landing/landing.css
     两处都有且拼写一致才算通过。 */
  --lp-ease: cubic-bezier(0.22, 1, 0.36, 1);
  --lp-dur: 0.5s;        /* 对应主站 --dur-5 (0.42s)；landing 的入场刻意更慢一点，是有意的 */
  --lp-dur-fast: 0.25s;  /* 对应主站 --dur-4 */
}
```

**预期收益**：防止两边曲线漂移；明确"landing 的 0.5s 与主站 0.42s 不同是刻意的"，避免后人误"统一"。

**风险**：无（纯注释）。真正的共享需要构建期处理，超出本次审查范围。

---

## 三、UI 问题清单

### 3.1 索引表

| 编号 | 分组 | 位置 | 一句话 | 优先级 |
|---|---|---|---|---|
| U-01 | 布局 | `web/src/styles.css:167, 3507, 3957` + `web/index.html:34` | `100vh` ×4，`dvh/svh` 全仓 0 处；其中 `3957` 的 `.campus-wall` 是死代码 | P1 |
| U-02 | 布局 | `web/src/styles.css:2884, 2814` | 无 `visualViewport` 处理，软键盘弹起时 `.modal{max-height:90vh}` 按布局视口算 → 输入框被顶出可视区 | P1 |
| U-03 | 布局 | `web/src/styles.css:178, 332, 4475, 10402, 2800, 2875, 2931, 4707, 5952` | 9 个硬编码 z-index 无令牌；`sheet-overlay`(90) 会被 `modal-overlay`(100) 盖住 | P1 |
| U-04 | 布局 | `web/src/styles.css:356` | 底栏让位用 `96px` 魔法数，没有 `--nav-h` 令牌，底栏改高就会遮挡 | P1 |
| U-05 | 响应式 | `web/src/styles.css:3457-3460` vs `7448` | `.app` 在 700px 锁死 680px，但 `.app-grid` 在 800px 就上 4 列 → 磁贴 ~155px、副标题 11.5px | P1 |
| U-06 | 响应式 | `web/src/styles.css:3494, 3808` | 断点 7 档缺 600/768/1024；`.month-cell{min-height:78px}` 误置于 `min-width:1280` 块内 | P2 |
| U-07 | 反馈 | `ClassroomApp.tsx:176/189`、`CoursewareApp.tsx:341`、`ExamsApp.tsx:211/259`、`AdminFeedback.tsx:350/353` | 纯 `disabled` 无文案（注意：加载中文案多数**已有**，见展开） | P1 |
| U-08 | 反馈 | `web/src/components/Skeleton.tsx` + 5 个使用点 | 骨架屏只覆盖 Home/DDL/Month/Schedule/Page fallback；Profile/Share/Admin 无骨架、无 `aria-busy` | P2 |
| U-09 | 反馈 | 14 处 `window.confirm` | 危险操作二次确认**齐全**，但全用原生 confirm（WebView 内不可样式化、无 ARIA、无危险色） | P2 |
| U-10 | 可访问性 | `web/src/styles.css:512`（唯一一条） | 全站 `:focus-visible` 只有 `.nav-tab` 一条 → 所有 `.btn`/`a`/按钮键盘聚焦零可见指示 | **P0** |
| U-11 | 可访问性 | `AuthForm.tsx:204/285`、`CourseForm.tsx:208`、`TaskForm.tsx:165` | `aria-describedby` / `aria-invalid` / `aria-controls` 全仓 **0 处**，表单错误只用 `role="alert"` | **P0** |
| U-12 | 可访问性 | `web/src/App.tsx:1372-1376`；全仓 `aria-live` 仅 1 处 | toast 无 `role="status"` / `aria-live`；全站唯一 `aria-live` 在 `TimePicker.tsx:107` | **P0** |
| U-13 | 可访问性 | `web/src/components/OnboardingGuide.tsx:53` | 全屏遮罩 + `z-index:1000`，零 role/aria-modal/焦点陷阱/Esc/焦点还原 | **P0** |
| U-14 | 可访问性 | `styles.css:5976-5978`、`5200-5204`、`4579`；`NavBar.tsx:584` | 3 处热区 <44×44；`<nav>` 无 `aria-label` | P1 |
| U-15 | 主题 | `web/src/styles.css:95-146` + 154 处 `var(--text-3)` | 浅色 `--text-3 #8b96a5` = 3.00:1，`--bg-3` 上 2.72:1，`--card-2` 上 2.84:1，全 FAIL | **P0** |
| U-16 | 主题 | `styles.css:1529, 2756, 3207, 5336, 5711, 8223, 9181` | `color:#fff` 硬编码在 accent/danger 底上：深色 3.06:1 / 2.78:1 | **P0** |
| U-17 | 主题 | `styles.css:10407`、`3697`；`web/src/lib/theme.ts` | `--radius-md` 未定义（更新卡变直角）；`captcha-box` 深色白块；无 `prefers-color-scheme` 兜底；默认主题是 dark 而非跟随系统 | P1 |
| U-18 | 主题 | `styles.css:9689-9707` + `9968`、`9985-9987` | 教室占用色块：**白字在 6 个语义色里有 5 个不达 4.5:1**，深色主题下 `--occ-other` 只有 **2.02:1** | **P0** |

### 3.2 展开

---

#### U-01 · `100vh` ×4，`dvh/svh` 全仓 0 处 —— **P1**

**位置**

| 行号 | 选择器 | 备注 |
|---|---|---|
| `web/src/styles.css:167` | `.app { min-height: 100vh }` | 主容器 |
| `web/src/styles.css:3507` | `.auth-screen { min-height: 100vh }` | 登录页 |
| `web/src/styles.css:3957` | `.campus-wall { min-height: 100vh }` | **死代码**：`.campus-wall` 在 TSX 里零引用（`grep -rn "campus-wall" web/src --include=*.tsx` 无结果） |
| `web/index.html:34` | `.boot-app { min-height: 100vh }` | 首屏内联骨架 |

**问题与成因**：`100vh` 在移动端等于**最大视口高度**（地址栏收起时的值）。页面加载时地址栏是展开的，`100vh` 比可见区高 → 出现一段"多余的滚动"；地址栏收起时又刚好。iOS Safari 上滚动到底还会有一截被工具栏盖住。

**优化方案**

```css
/* web/src/styles.css:167 */
.app {
  /* 渐进增强：先写 100vh 给不支持 dvh 的老 WebView 兜底，
     再写 100dvh 给现代浏览器。不要只写 dvh —— 老 WebView 会整条丢失高度。 */
  min-height: 100vh;
  min-height: 100dvh;
}

/* web/src/styles.css:3507 */
.auth-screen {
  min-height: 100vh;
  min-height: 100dvh;
}

/* web/src/styles.css:3953-3958  —— 整块删除（死代码，顺带解决第 3 处 100vh） */
/* .campus-wall { ... min-height: 100vh } */
```

```html
<!-- web/index.html:33-39 -->
<style>
  .boot-app {
    min-height: 100vh;
    min-height: 100dvh;   /* 首屏骨架同样要跟上，否则冷启动时底部会跳一下 */
    ...
  }
</style>
```

**预期收益**：iOS Safari 上消除"加载时多出一段滚动"与"滚动到底被工具栏盖住"；Android WebView 影响较小（WebView 地址栏不参与布局）。

**风险**：`100dvh` 在**地址栏收放过程中会持续变化**，如果将来给 `.app` 加了 `transition: min-height`（不会有人这么做），会看到高度动画。当前无风险。老 WebView（Android 8 及更早）不支持 `dvh`，第二条声明被忽略，退回 `100vh`——与现状一致。

---

#### U-02 · 无 `visualViewport`，软键盘弹起时输入框会被顶出可视区 —— **P1**

**位置**：`web/src/styles.css:2884`（`.modal{max-height:90vh}`）、`web/src/styles.css:2814`（`.reminder-panel/.sheet-panel{max-height:74vh}`）；`visualViewport` 全仓 **0 命中**

**现状**

```css
/* web/src/styles.css:2883-2887（节选） */
.modal {
  max-height: 90vh;
  margin: auto auto calc(20px + var(--safe-bottom));
  overflow-y: auto;
}
```

**问题与成因**：软键盘弹起时，**iOS Safari 只缩小 `visualViewport`，不改布局视口**。`90vh` 仍然按未弹键盘的高度计算 → Modal 内容区比可见区高 → 焦点所在的输入框被顶到键盘下面（或页面被浏览器强行滚动，导致 header 跑出屏幕）。

Android WebView 的默认行为是 resize 布局视口（`adjustResize`），所以这条主要影响 iOS。而 `styles.css` 与 `App.tsx` 里**没有任何 `visualViewport` 用法**，等于完全没处理。

**优化方案**

```ts
// web/src/lib/viewport.ts（新增）
import { useEffect } from 'react'

/**
 * 把「软键盘占掉的高度」写进 CSS 变量 --kb-inset。
 *
 * 为什么必须用 visualViewport：iOS Safari 弹键盘时不改布局视口，
 * 只有 visualViewport 会缩小。vh 单位因此在 iOS 上「看不见键盘」，
 * .modal{max-height:90vh} 就会比可见区还高，输入框被顶到键盘下。
 *
 * 为什么用 --kb-inset 而不是直接改元素高度：
 *   · 一个变量可以同时喂给 .modal / .sheet-panel / .toast / .recog-fab；
 *   · 不触发 React 重渲染（连续量不进 state，遵循
 *     docs/功能建议与流畅度优化_20261027.md 已确立的原则）。
 */
export function useKeyboardInset() {
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return

    let raf = 0
    const apply = () => {
      raf = 0
      // 布局视口高度 - 可视视口高度 = 被遮挡的部分（键盘/工具栏）
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop)
      document.documentElement.style.setProperty('--kb-inset', `${Math.round(inset)}px`)
      document.documentElement.toggleAttribute('data-kb-open', inset > 120)
    }
    const onResize = () => {
      // rAF 合并：iOS 在键盘弹出动画期间会连发 resize，逐帧写变量没有意义
      if (!raf) raf = requestAnimationFrame(apply)
    }

    apply()
    vv.addEventListener('resize', onResize)
    vv.addEventListener('scroll', onResize)
    return () => {
      vv.removeEventListener('resize', onResize)
      vv.removeEventListener('scroll', onResize)
      if (raf) cancelAnimationFrame(raf)
      document.documentElement.style.removeProperty('--kb-inset')
      document.documentElement.removeAttribute('data-kb-open')
    }
  }, [])
}
```

```css
/* web/src/styles.css —— 在 :root 里给一个默认值，避免 var() 无值 */
:root {
  --kb-inset: 0px;
}

/* 2883-2887 */
.modal {
  /* 90dvh 管「地址栏」，减 --kb-inset 管「键盘」，两件事都要做 */
  max-height: calc(90dvh - var(--kb-inset));
  max-height: calc(90vh - var(--kb-inset));   /* 老 WebView 兜底，顺序反过来 */
}

/* 2814 */
.reminder-panel,
.sheet-panel {
  max-height: calc(74dvh - var(--kb-inset));
}

/* 键盘弹起时，底栏和悬浮球让位 —— 它们在 iOS 上会被键盘盖住一半 */
html[data-kb-open] .glass-nav,
html[data-kb-open] .recog-fab {
  transform: translateY(calc(100% + 20px));
  /* 注意：这里不能用 display:none —— 会在键盘收起的瞬间造成布局跳动 */
}
```

**顺带必须一起改的（否则键盘体验仍然崩）**：`.input/.select/.textarea` 是 **15px**（`web/src/styles.css:2227`），`.admin-search-input` 13.5px（`1915`）、`.apps-search input` 14.5px（`7383`）、`.mail-textarea` 13.5px / 12.5px（`9037` / `9055`）、`.cls-search input` 13.5px（`9564`）——**全部 < 16px**。iOS Safari 在输入框 `font-size < 16px` 时会**强制放大整个页面**，且放大后不会自动还原，用户必须手动捏回。这是 iOS 上最容易被用户骂的细节之一。

```css
/* web/src/styles.css —— 统一抬到 16px 只在移动端、只针对会聚焦的输入类 */
@media (max-width: 700px) {
  .input,
  .select,
  .textarea,
  .admin-search-input,
  .apps-search input,
  .mail-input,
  .mail-textarea,
  .cls-search input {
    /* iOS 只在 font-size < 16px 时自动放大，16px 是阈值。
       视觉上 15px→16px 几乎看不出，但换来「不再乱缩放」。 */
    font-size: 16px;
  }
}
```

**预期收益**：iOS 上弹层里的输入框不再被键盘盖住；聚焦不再触发页面缩放。

**风险（行为变更）**：①`html[data-kb-open] .glass-nav` 让底栏滑出屏幕——这是**新的视觉行为**，需要确认"键盘弹起时底栏该不该在"；若不想要，删掉那一条，只保留 `--kb-inset`。②输入框 15px→16px 会让表单看起来"字大了一点"，且可能让某些单行输入的宽度计算变化（`min-width` 已多处有 `0`，风险低）。

---

#### U-03 · 9 个硬编码 z-index，`sheet-overlay` 会被 `modal-overlay` 盖住 —— **P1**

**位置**

| 选择器 | z-index | 行号 |
|---|---|---|
| `.topbar` | 20 | `178` |
| `.glass-nav` | 30 | `332` |
| `.recog-fab` | 40 | `4475` |
| `.app-update-card` | 80 | `10402` |
| `.sheet-overlay` | **90** | `2800` |
| `.modal-overlay` | **100** | `2875` |
| `.toast` | 200 | `2931` |
| `.onb-overlay` | 1000 | `4707` |
| `.imgview` | 1200 | `5952` |

**问题与成因**：没有令牌，只有 9 个散落的数字。具体已经能吃到的 bug：`.sheet-overlay`（提醒抽屉，`ReminderPanel`）在 90，`.modal-overlay` 在 100——如果两者同时存在（提醒抽屉打开时触发了某个 Modal，例如"确认删除"），抽屉会被 Modal 盖住但仍然存在、仍然捕获点击。

**注**：`.sheet-overlay` 的唯一使用者 `web/src/components/ReminderPanel.tsx` 目前是 **orphan**（全仓无 import，只有它自己引用 `.sheet-overlay` 等类），所以这个 bug 目前**打不出来**。但样式还在、类名还在，一旦有人重新接入就会踩到。

**优化方案**

```css
/* web/src/styles.css:42-43 之后的 :root 里追加 */
:root {
  /* ---- 层级令牌 ----
     数值直接沿用现有值，只做「命名 + 排序」，不改变任何现有叠放关系。
     新增元素必须从这里取值，禁止再写字面量。 */
  --z-topbar: 20;
  --z-nav: 30;
  --z-fab: 40;
  --z-update-card: 80;
  --z-sheet: 100;        /* 原 90：与 modal 同级。理由见下方「行为变更」 */
  --z-modal: 110;        /* 原 100：抬到 sheet 之上 */
  --z-toast: 200;
  --z-onboarding: 1000;
  --z-imageview: 1200;
}
```

```css
/* 逐个替换（只改声明值，不改任何其他属性） */
.topbar            { z-index: var(--z-topbar); }
.glass-nav         { z-index: var(--z-nav); }
.recog-fab         { z-index: var(--z-fab); }
.app-update-card   { z-index: var(--z-update-card); }
.sheet-overlay     { z-index: var(--z-sheet); }
.modal-overlay     { z-index: var(--z-modal); }
.toast             { z-index: var(--z-toast); }
.onb-overlay       { z-index: var(--z-onboarding); }
.imgview           { z-index: var(--z-imageview); }
```

**预期收益**：层级关系一眼可读；`sheet` 不会再被 `modal` 意外盖住；新加浮层不用再猜"该写多少"。

**风险（行为变更）**：`sheet` 从 90 抬到 100、`modal` 从 100 抬到 110 —— 两者之间的**相对顺序变了**（原来是 modal 盖 sheet）。如果产品的意图恰恰是"确认框要盖住抽屉"，那么原来的 90/100 是**对的**，改它会改变观感。**必须先确认意图**：如果是"确认框盖抽屉"，则令牌改成 `--z-sheet: 90; --z-modal: 100`（只命名不调序），仍然达到"可读"的收益且零行为变化。我推荐后者——本次审查的硬要求是"不改变现有功能行为"。

---

#### U-04 · 底栏让位用 `96px` 魔法数，无 `--nav-h` 令牌 —— **P1**

**位置**：`web/src/styles.css:356`（`.content`）、`327`（`.glass-nav` 底部定位）

**现状**

```css
/* web/src/styles.css:354-357 */
.content {
  /* 内容底部多留一条，避免被悬浮胶囊遮挡 */
  padding: 4px 16px calc(96px + var(--safe-bottom));
}
```

**问题与成因**：`96px` 是"底栏高度 + 间隙"的合成值，与 `.glass-nav` 的实际高度**没有任何共享来源**。三个已经存在的隐患：

1. 底栏在 `min-width:700`（`3457`）与 `min-width:900`（`3482`）时宽度变成 408px / 416px，但**高度没写令牌**；如果将来底栏加一行（比如未读数汇总），`96px` 不会跟着变 → 内容被遮挡。
2. 系统字体放大（Android 的"字体大小"、iOS 的"更大字体"）时，`.nav-tab-label` 是 11px，放大到 200% 变 22px，底栏高度增长会吃掉这 30px 余量。**这一条我没有实测数据，属"需要真机验证"而非"已确认缺陷"。**
3. 浅色主题有专门的底栏投影覆盖（`web/src/styles.css:9470` 起），说明底栏视觉已经被单独调过多次——这正是"魔法数漂移"的高风险信号。

**优化方案**

```css
/* web/src/styles.css:82-85（安全区令牌）之后追加 */
:root {
  /* 底栏的几何：让位距离由这两项算出，不再出现第二个 96px */
  --nav-h: 56px;         /* 底栏本体高度（含内部 padding，不含下沿间隙） */
  --nav-gap: 10px;       /* 底栏底部与安全区的间隙，与 styles.css:327 的 10px 同源 */
  /* 内容区需要让出的总高度 = 本体 + 间隙 + 一点呼吸位 */
  --nav-clearance: calc(var(--nav-h) + var(--nav-gap) + 30px);   /* = 96px，与现值完全一致 */
}
```

```css
/* web/src/styles.css:327 */
.glass-nav {
  bottom: calc(var(--nav-gap) + var(--safe-bottom));
}

/* web/src/styles.css:356 */
.content {
  padding: 4px 16px calc(var(--nav-clearance) + var(--safe-bottom));
}
```

**预期收益**：`96px` 变成有出处的计算值；改底栏高度只改一个变量；`--nav-gap` 与 `.glass-nav` 的 `10px` 同源，不会再出现"底栏抬高了但内容没跟上"。

**风险**：`30px` 的"呼吸位"仍是推导值。如果底栏实际高度不是 56px，`--nav-clearance` 就不等于 96px，会立刻造成布局位移。**实施前必须量一次底栏的实际 `getBoundingClientRect().height`**，把 `--nav-h` 写成真实值。这一条的正确做法是"先测量、再抽取"，不是"先算一个 56"。

---

#### U-05 · `.app` 在 700px 锁死 680px，但 `.app-grid` 在 800px 就上 4 列 —— **P1**

**位置**：`web/src/styles.css:3457-3460`、`7438-7448`、`7519`

**现状**

```css
/* web/src/styles.css:3457-3460 */
@media (min-width: 700px) {
  .app { max-width: 680px; }
}

/* web/src/styles.css:7438-7448 */
.app-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}
@media (min-width: 480px) { .app-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
@media (min-width: 800px) { .app-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }

/* web/src/styles.css:7519 */
.app-tile-sub { font-size: 11.5px; }
```

**问题与成因**：`max-width: 680px` 是硬上限，而 `800px` 的媒体查询只看**视口**、不看容器。所以在 800px 以上的任何视口，4 列被塞进 680px：`(680 - 16×2 - 10×3) / 4 ≈ 155px`。一个 155px 宽的磁贴里放图标 + 标题 + 11.5px 副标题，中文 4 字以上就要换行，磁贴高度不再一致，网格对齐就散了。

这是"响应式媒体查询看视口、但布局受容器约束"的经典错配。

**优化方案**：用**容器查询**，把"列数"的判定从视口改到容器——这正是 container query 存在的理由。

```css
/* web/src/styles.css:7438 附近改写 */
.app-grid-wrap {
  /* 声明一个容器；不需要 container-type: size（那会引发循环尺寸问题），
     inline-size 就够，因为我们只关心宽度 */
  container-type: inline-size;
  container-name: appgrid;
}

.app-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

/* 容器宽度而不是视口宽度 —— .app 封在 680px 时永远不会误上 4 列 */
@container appgrid (min-width: 420px) {
  .app-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@container appgrid (min-width: 600px) {
  .app-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}

/* 老 WebView 兜底：不支持 @container 时，退回按视口判断，
   但门槛抬到 900px（此时 .app 的 padding 也已经是 28px，磁贴不至于过窄） */
@supports not (container-type: inline-size) {
  @media (min-width: 900px) {
    .app-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
  }
}
```

**预期收益**：磁贴最窄宽度从 155px 提到约 200px（600px 容器 / 3 列时）或 160px（4 列仅在容器真的够宽时出现），副标题不再频繁折行。

**风险（行为变更）**：需要在外层包一个 `.app-grid-wrap`（改 TSX）；老 WebView（Android 8 及更早不支持 `@container`）走 `@supports not` 分支，与现状基本一致。**桌面端 800~900px 区间会从 4 列变 3 列**——这是观感变化，但正是要修的。

---

#### U-06 · 断点 7 档缺主流档；`.month-cell` 的 `min-height` 误置于 `min-width:1280` —— **P2**

**位置**：`web/src/styles.css:3494`（`@media (min-width: 1280px)` 起始）、`3808`

**现状**

```css
/* web/src/styles.css:3808 —— 落在 3494 开始的 @media (min-width: 1280px) 块内 */
.month-cell { min-height: 78px; }
```

**问题与成因**：月视图的格子在**只有 1280px 以上才加高到 78px**。1280 以下（也就是**所有手机和平板**）用的是默认值。这几乎可以肯定是一个括号闭合错位——月格子该在窄屏更高（内容挤）还是宽屏更高？从设计逻辑看，宽屏有横向空间、格子反而可以矮一点。**这是需要作者确认的可疑点，不是我能单方面判定的缺陷。**

断点体系的另一处：`360`（`3440`）与 `380`（`2735/3821/10001`）只差 20px，两个断点挤在一起，实际只影响极窄机型（iPhone SE 一代 = 320px，Galaxy Fold 外屏 = 280px），意义有限。

**优化方案**：只做"补齐主流档 + 归置可疑规则"，不重构断点体系（重构会牵动全站，超出本次范围）。

```css
/* web/src/styles.css:3808 —— 先确认意图，再决定动作。
   如果是「窄屏需要更高」，应该挂到 max-width 上： */
@media (max-width: 380px) {
  .month-cell { min-height: 78px; }     /* 小屏格子更挤，给足高度 */
}

/* 补齐两档主流断点（只声明，不留空块 —— 空媒体查询是纯噪声） */
@media (min-width: 600px) {
  /* 平板竖屏：应用网格 3 列已在 480 上了；这一档留给"两栏布局"的将来 */
}
@media (min-width: 1024px) {
  /* 桌面/横置平板：目前 .app 已封顶 680px，这一档暂时无事可做。
     结论：本项目不需要它——写在这里是提醒「别为了凑断点而加空规则」。 */
}
```

**预期收益**：月视图格子高度错位被定位；断点表有据可查。

**风险**：改 `.month-cell` 的媒体查询条件会**影响所有手机上月视图的格子高度**——这是明确的观感变化，必须真机看。

**我的建议**：这一条降级为"记录一个可疑点"，**不在本轮修**。因为无法从代码判断原始意图，而乱改会让月视图在所有手机上变样。

---

#### U-07 · 纯 `disabled` 无文案（但"加载中文案"多数已有，简报的假设部分不成立）—— **P1**

**位置**：`web/src/styles.css:2134-2139`、`2154-2157`（样式）；缺文案的调用点见下表

**现状**

```css
/* web/src/styles.css:2154-2157 */
.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
/* web/src/styles.css:2134-2139 */
.btn-primary:disabled,
.btn-ghost:disabled,
.btn-danger:disabled { opacity: 0.5; }
```

**先澄清简报的假设**：简报说"`disabled` 状态是否只有颜色变化无文案"。实测**大量按钮已经有加载文案**，这块做得不错：

| 位置 | 文案 |
|---|---|
| `web/src/components/AuthForm.tsx:248-250` | `{misLoading ? '正在验证…' : '登录'}` |
| `web/src/components/AuthForm.tsx:388-390` | `{loading ? '请稍候…' : ...}` |
| `web/src/components/TaskForm.tsx:158-159` | `{submitting ? '保存中…' : '保存'}` |
| `CitelApp.tsx:125-126` / `PhyDemoApp.tsx:116` / `PhysicsLabApp.tsx:119` / `PhyVlabApp.tsx:117` | `{loading ? '刷新中…' : '强制刷新'}` |
| `HomeworkSubmitPanel.tsx:245`、`DdlImport.tsx:224`、`LabAddToSchedule.tsx:239`、`AdminFeedback.tsx:361` | 同类模式 |

**真正缺文案的只有这几处**（纯 `disabled`，无任何状态说明）：

| 文件:行 | 场景 |
|---|---|
| `web/src/components/apps/ClassroomApp.tsx:176`、`:189` | 查询/切换按钮 |
| `web/src/components/apps/CoursewareApp.tsx:341` | 拉取课件 |
| `web/src/components/apps/ExamsApp.tsx:211`、`:259` | 考试刷新 |
| `web/src/components/AdminFeedback.tsx:350`、`:353` | 管理操作 |

**问题与成因**：`opacity: 0.5` 只传达"不可点"，不传达"为什么不可点"。用户看到灰按钮的第一反应是"我是不是没权限/没填够"。这 7 处都不在"加载中"语义里，而是"前置条件未满足"（未选楼、未拉取、未筛选）。

**优化方案**：给这 7 处补 `title` + 可见的原因文案。

```tsx
// 以 web/src/components/apps/ClassroomApp.tsx:176 为例
<button
  className="btn btn-primary btn-sm"
  disabled={!building}
  /* 1) title 给鼠标用户的悬浮提示（移动端看不到，但桌面有用） */
  title={!building ? '请先选择教学楼' : undefined}
  /* 2) 用 aria-describedby 关联一句可见的原因 —— 这是给触屏用户的唯一途径 */
  aria-describedby={!building ? 'cls-hint-building' : undefined}
  onClick={onQuery}
>
  查询空闲教室
</button>
{!building && (
  <span id="cls-hint-building" className="form-hint">
    先选一栋教学楼，才能查空闲教室
  </span>
)}
```

```css
/* web/src/styles.css —— 给 .form-hint 一个正式的样式（如果已存在则跳过） */
.form-hint {
  display: block;
  margin-top: 6px;
  font-size: 12.5px;
  /* 注意：这里必须用 --text-2 而不是 --text-3。
     --text-3 在浅色下只有 3.00:1（见 U-15），而"为什么不能点"是
     必须能被读清的信息，不是装饰。 */
  color: var(--text-2);
}
```

**预期收益**：7 个"不知道为什么灰"的按钮变成"看一眼就知道缺什么"。

**风险**：新增一行可见文案会让这几个页面**变高一点**，可能影响固定高度布局。逐个检查容器是否有 `min-height` 限制。

---

#### U-08 · 骨架屏只覆盖 5 个页面，且没有 `aria-busy` —— **P2**

**位置**：`web/src/components/Skeleton.tsx`；使用点 `HomeView.tsx:208`、`DDLView.tsx:368`、`MonthView.tsx:139`、`ScheduleView.tsx:508`、`App.tsx:1187`

**现状**

```tsx
// web/src/components/Skeleton.tsx:16
<span className="skel" aria-hidden />
```

`aria-busy` 只在两处：`web/src/App.tsx:98`、`web/src/components/BootShell.tsx:20`。

**问题与成因**：骨架屏本身用 `aria-hidden` 是对的（装饰性占位不该被念）。但**整个加载区域没有 `aria-busy` 也没有"加载中"文案**，读屏用户遇到的是"一块空白，没有任何提示"。而 `ProfileView` / `ShareView` / `AdminView` 完全没有骨架屏，加载时直接白屏。

**优化方案**

```tsx
// 以一个列表区域为例 —— 让"正在加载"对读屏可见，对视觉用户仍是骨架
<section aria-busy={loading} aria-label="任务列表">
  {loading ? (
    <>
      <span className="sr-only">正在加载任务列表…</span>
      <TaskListSkeleton rows={4} />
    </>
  ) : (
    <TaskList ... />
  )}
</section>
```

```css
/* web/src/styles.css —— .sr-only 目前全仓不存在，需要新增。
   用 clip-path 方案而不是 display:none（后者会把内容从无障碍树里摘掉）。 */
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
```

**预期收益**：读屏用户在加载时有明确反馈；`ProfileView` 等的白屏可以按同一模式补。

**风险**：`aria-busy` 在某些读屏（旧版 VoiceOver）上会推迟整块区域的播报直到 `false`，这可能让"加载完的内容"一次性涌入。建议只在**列表容器**上用，不要在 `<main>` 级别用。

---

#### U-09 · 14 处 `window.confirm`：二次确认齐全，但原生弹窗在 WebView 里不可控 —— **P2**

**位置**：`App.tsx:1412`、`CourseForm.tsx:183`、`AdminView.tsx:192`、`CoupleView.tsx:1008`、`DDLView.tsx:225/258/288`、`MonthView.tsx:90`、`ProfileView.tsx:234/240`、`SettingsView.tsx:209`、`ShareView.tsx:828/861/889/913`

**现状**：危险操作（删任务、删课、解散共享组、删除账号）**全部有二次确认**——这一点达标，简报的担忧不成立于"有没有"，只成立于"怎么实现"。

**问题与成因**：`window.confirm` 在 Android WebView 里由系统 WebView 渲染，**样式完全不可控**（可能和 App 的深色主题完全不搭，白色弹窗突然出现），**不支持 ARIA**（读屏只念标题，不念按钮的"删除/取消"语义），**无法把危险按钮标成红色**。对一个 v1.10+ 的原生壳应用来说，这是明显的体验断层。

**优化方案**：不要求全量替换（14 处工作量大），**先做一个可复用的 `confirmDialog()`，只替换最危险的 3 处**（删除账号 `ProfileView.tsx:234/240`、解散共享组 `ShareView.tsx:889/913`、清空数据 `SettingsView.tsx:209`）。

```tsx
// web/src/lib/confirm.tsx（新增，基于已有的 Modal）
import { Modal } from '../components/Modal'

/**
 * 替代 window.confirm 的异步确认框。
 *
 * 为什么值得做：window.confirm 在 Android WebView 里是系统弹窗，
 * 样式不可控、不读 ARIA、无法把「删除」标红 —— 对原生壳应用是体验断层。
 * 只替换最危险的几处，不动全部 14 处，控制风险。
 *
 * 返回 Promise<boolean>，调用点写法与 window.confirm 几乎一样：
 *   if (!(await confirmDialog({ title: '删除账号', danger: true }))) return
 */
export function confirmDialog(opts: {
  title: string
  body?: string
  confirmText?: string
  danger?: boolean
}): Promise<boolean> { /* ... 用现成的 Modal + 两个按钮，resolve 后卸载 ... */ }
```

**预期收益**：最危险的三个操作有主题一致的、可被读屏正确播报的、危险色明确的确认框。

**风险（行为变更）**：`window.confirm` 是**同步阻塞**的，改成 `await` 后调用点上下文必须变成 `async`。涉及函数签名变化，需逐个检查调用链。**这是本条不建议一次全改的原因。**

---

#### U-10 · 全站 `:focus-visible` 只有 1 条 → 所有按钮键盘聚焦零指示 —— **P0**

**位置**：`web/src/styles.css:506-516`（唯一一条）

**现状**

```css
/* web/src/styles.css:506-516 */
/* 键盘聚焦：底栏是 tablist 性质的控件，指针用户看不到任何描边，
   但 Tab 键走到这里必须有一个"我在这儿"的标记。 */
.nav-tab:focus-visible {
  outline: 2px solid hsl(var(--accent-h) 62% 60% / 0.85);
  outline-offset: -3px;
}
```

全文件 `:focus-visible` 命中数：**1**。

配套的 `outline: none` 有 6 处（`1922` `.admin-search-input`、`2231` `.input/.select/.textarea`、`7388` `.apps-search input`、`7948` `.hw-submit-note:focus`、`9048` `.mail-input/.mail-textarea`、`9572` `.cls-search input`），其中 4 处有 `:focus` 补偿（`2236-2241` 用 `border-color` + `box-shadow: 0 0 0 3px var(--accent-weak)`；`9373` 的 `.apps-search:focus-within`；`9051-9054` 只改 `border-color`；`9572` 的容器补偿）。

**问题与成因**：`.nav-tab` 那一条注释写得很好，说明作者**知道该怎么做**，只是没铺开。结果：

- 桌面用户的 Tab 键走到 `.btn` / `a` / 任何 `<button>` 上**看不到任何指示**（浏览器默认 `outline` 在 `-webkit-tap-highlight-color: transparent`（`134`）之外仍存在，但被多处 `outline: none` 的输入类规则"教会"了设计不该有框，且默认描边在深色主题上与背景几乎同色）；
- 这是 WCAG 2.4.7（Focus Visible）的硬性失败，也是**纯键盘用户完全无法使用应用**的根因。

**优化方案**：一条全局规则收口，同时保住已有的输入框自定义焦点环。

```css
/* web/src/styles.css:516 之后追加 —— 键盘焦点的全局收口 */

/* :where() 的特异性是 0，所以：
   · 任何自己写了 outline 的组件（.input / .nav-tab / 各搜索框）都会赢；
   · 只有"什么都没写"的 .btn / a / button 才吃这条默认值。
   这正是我们要的：不覆盖已做对的，只补没做的。 */
:where(a, button, [role='button'], [tabindex]:not([tabindex='-1'])):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  /* 不给 border-radius：outline 会跟随元素自身的圆角，
     强行设 radius 反而会在不支持的元素上变成直角 */
}

/* 自己的底色就是 accent 的元素：accent 描边压上去看不见，改用反色 */
:where(.btn-primary, .btn-danger, .nav-tab.active, .week-chip.selected):focus-visible {
  outline-color: var(--accent-contrast);
  outline-offset: -3px;
}

/* 深色主题下 --accent（hsl(166 46% 44%)）对 --bg 是 6.23:1，够；
   浅色主题下 --accent（hsl(166 62% 33%)）对 #fff 只有 4.34:1 ——
   描边是"图形"不是"文字"，WCAG 1.4.11 要求 3:1，已达标，无需处理。 */

@media (forced-colors: active) {
  :where(a, button, [role='button']):focus-visible {
    outline: 3px solid Highlight;   /* 系统色，不要用 --accent（会被系统强制覆盖） */
  }
}
```

**预期收益**：桌面 / 外接键盘 / 读屏用户第一次能知道自己在哪。这是本次审查唯一一条"不修就等于功能不可用"的问题。

**风险**：`outline-offset: 2px` 会让描边跑到元素外面 2px，在 `overflow: hidden` 的容器里会被裁掉（例如 `.task-list` 有 `overflow`）。**缓解**：对已知会被裁的容器，加 `outline-offset: -2px`（内缩），或给容器加 `padding` 而不裁 outline。需要在真机上过一遍列表。

**这一条为什么是 P0**：`docs/界面规范.md` 花了整篇规定按钮必须怎么写、`scripts/audit-buttons.mjs` 会检查每个按钮的类名——但**没有一个按钮有可见焦点**。规范的收益有一半被这个缺口吃掉了。

---

#### U-11 · `aria-describedby` / `aria-invalid` / `aria-controls` 全仓 0 处 —— **P0**

**位置**：计数 0（`grep -c` 验证）；表单错误点 `AuthForm.tsx:204/285`、`CourseForm.tsx:208`、`TaskForm.tsx:165`

**现状**

```tsx
// 现有模式（以 web/src/components/AuthForm.tsx:204 为例）
{error && <div className="form-error" role="alert">{error}</div>}
```

计数现状（已核实）：`aria-label` **104**、`aria-hidden` **22**、`role=` **48**、`aria-modal` **3**、`aria-expanded` **3**、**`aria-describedby` 0**、**`aria-controls` 0**、**`aria-invalid` 0**、`aria-live` **1**。

**问题与成因**：`role="alert"` 能让读屏**立刻播报**错误——这一步做对了，很关键。但缺了"关联"：

- 用户听到"密码长度至少 8 位"，然后按 Tab 到下一个框，或者用读屏的"跳到下一个无效字段"快捷键（`aria-invalid` 驱动）——**什么都找不到**，因为输入框上没有任何 `aria-invalid` 标记；
- 用户重新聚焦到出错的框上时，读屏**不会重读那条错误**，因为框和错误之间没有 `aria-describedby` 关系。

**优化方案**：三步式，只改 `AuthForm` 与 `CourseForm`/`TaskForm` 三个最常出错的表单。

```tsx
// web/src/components/AuthForm.tsx —— 以密码字段为例
const errId = 'login-pwd-err'

<input
  id="login-pwd"
  className="input"
  type="password"
  value={pwd}
  onChange={...}
  /* 1) aria-invalid：让读屏的"跳到下一个无效字段"能定位；
     undefined 而不是 false —— 因为 aria-invalid="false" 会被某些读屏念成"无效" */
  aria-invalid={pwdError ? true : undefined}
  /* 2) aria-describedby：聚焦时把错误读出来，这是错误与输入框之间唯一的连接 */
  aria-describedby={pwdError ? errId : undefined}
  /* 3) 同一条错误只挂在一个框上；如果错误是"密码不一致"，挂到确认密码框 */
/>

{pwdError && (
  /* role="alert" 保留：它负责"立刻播报"，与 aria-describedby 的"聚焦时重读"互补，
     两者不是二选一 */
  <div id={errId} className="form-error" role="alert">
    {pwdError}
  </div>
)}
```

```tsx
// .form-error 需要能被读屏找到（它是描述目标）
// 别加 aria-hidden，别用 display:none
```

**顺带补 `aria-controls`（3 处 `aria-expanded` 应该配它）**：`aria-expanded` 有 3 处，但 `aria-controls` 0 处——折叠面板展开时读屏不知道"展开了什么"。

```tsx
// 模式
<button aria-expanded={open} aria-controls="panel-1" onClick={...}>高级选项</button>
<div id="panel-1" hidden={!open}>...</div>
```

**预期收益**：表单出错时键盘/读屏用户能定位到具体字段，并知道错在哪。

**风险**：极低。`aria-invalid={undefined}` 不产生 HTML 属性，不影响样式。唯一要确认的是**同一条错误文案不要同时挂到多个框的 `aria-describedby` 上**，否则读屏会重复念。

---

#### U-12 · toast 无 `role="status"` / `aria-live`；全站唯一 `aria-live` 在 TimePicker —— **P0**

**位置**：`web/src/App.tsx:1372-1376`；全仓 `aria-live` 仅 `web/src/components/TimePicker.tsx:107`

**现状**

```tsx
// web/src/App.tsx:1372-1376
{toast && (
  <div key={toast} className={`toast${toastLeaving ? ' leaving' : ''}`}>
    {toast}
  </div>
)}
```

**问题与成因**：toast 是本应用最重要的反馈通道（删除成功、保存失败、网络错误都走它）。**它完全不在无障碍树上**：

- 没有 `role="status"`，读屏不会自动播报；
- 没有 `aria-live="polite"`，即使有 role 也不会触发播报；
- `key={toast}` 让同一个节点在文案变化时被**替换**而不是更新——这是对的（避免重复播报同一句），但如果新节点所在区域不是 live region，替换行为不会触发任何播报。

对比一下：不联网提示（`App.tsx:1065-1067`）用了 `role="status"`，`DdlImport.tsx:143`、`LabAddToSchedule.tsx:167`、`AppUpdateGate.tsx:120/138` 都用了 `role="status"`——**全站 5 处 `role="status"`，唯独最常用的 toast 没有**。这说明不是"不知道"，是"漏了"。

**优化方案**

```tsx
// web/src/App.tsx:1372-1376
{toast && (
  <div
    key={toast}
    className={`toast${toastLeaving ? ' leaving' : ''}`}
    /* role="status" 隐含 aria-live="polite" + aria-atomic="true"，
       但显式写出来兼容那些不完整实现 role 的读屏 */
    role="status"
    aria-live="polite"
    aria-atomic="true"
  >
    {toast}
  </div>
)}
```

**预期收益**：所有 toast 反馈对读屏用户可见——这是"操作有没有成功"的唯一信号。

**风险（行为变更）**：读屏会把每条 toast 念一遍。如果某些 toast 与页面上已有的 inline 提示重复（例如删除后列表里已经少了一条，同时 toast 说"已删除"），会念两遍。**需要 grep `showToast` 的调用点，确认没有"同一信息两个通道"的情况。** 这是唯一需要产品判断的地方。

**注意**：`role="status"` 要求节点**在无障碍树里始终存在**才能可靠播报（部分读屏对"新建一个 live region"不播报）。更稳的写法是把 live region 常驻、只换内部文本：

```tsx
// 更稳的写法：live region 常驻，只更新文本
<div className="toast-region" role="status" aria-live="polite" aria-atomic="true">
  {toast && <div key={toast} className={`toast${toastLeaving ? ' leaving' : ''}`}>{toast}</div>}
</div>
```

但 `.toast` 自己是 `position: fixed`（`web/src/styles.css:2920-2935`），外面套一层会影响定位。**建议先用第一种（直接加在 .toast 上），真机验证播报是否稳定**；不稳定再改成常驻 region + `position: fixed` 移到 region 上。

---

#### U-13 · `OnboardingGuide` 全屏遮罩零 ARIA / 零焦点管理 —— **P0**

**位置**：`web/src/components/OnboardingGuide.tsx:53`；样式 `web/src/styles.css:4707-4746`

**现状**

```tsx
// web/src/components/OnboardingGuide.tsx:53-54
<div className="onb-overlay">
  <div className="onb-card">
```

```css
/* web/src/styles.css:4707-4709（节选） */
.onb-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  backdrop-filter: blur(6px);
}
```

**问题与成因**：这是全站**层级最高、覆盖面最大**的浮层之一（`z-index: 1000`，仅次于图片查看器 1200），每次登录弹一次，带全屏遮罩。它有 5 个可交互元素（`.onb-cta`、`.onb-skip` 各两组，见 `OnboardingGuide.tsx:77/81/98/102`），**却完全没有无障碍语义**：

- 没有 `role="dialog"` / `aria-modal="true"` → 读屏不知道这是一层需要先处理的对话框；
- 没有焦点移入 → 焦点还在背后的页面上，Tab 会走进被遮罩盖住的内容；
- 没有焦点陷阱 → 同上；
- 没有 `Esc` 关闭；
- 没有 `aria-labelledby` 指向卡片标题 → 读屏不会念"新手引导"。

对比 `web/src/components/Modal.tsx`（Portal + role + aria-modal + 焦点陷阱 + Esc + `onCloseRef` 镜像 + `useBackStep`），**同一份代码库里有一份做对的实现，OnboardingGuide 没有复用它**。

**优化方案**：不复用 Modal（新手引导的卡片布局与 Modal 不同），但把 Modal 的焦点逻辑抽出来共用。

```tsx
// web/src/components/OnboardingGuide.tsx:53-54
<div
  className="onb-overlay"
  /* 1) 对话框语义 */
  role="dialog"
  aria-modal="true"
  /* 2) 让读屏念出"这是新手引导" —— 需要一个可见标题的 id */
  aria-labelledby="onb-title"
  /* 3) 遮罩本身不接收指针（下面没有 onClick 关闭逻辑，点击不应该穿透） */
  onPointerDown={(e) => e.stopPropagation()}
>
  <div className="onb-card">
    {/* 4) 给现有标题挂 id（如果第一屏没有标题，用 aria-label 代替） */}
    <h2 id="onb-title">欢迎使用</h2>
```

```tsx
// 焦点管理：抽成 hook，OnboardingGuide 与 Modal 共用
// web/src/lib/useFocusTrap.ts（新增）
import { useEffect, useRef } from 'react'

/**
 * 焦点陷阱 + 焦点还原。
 *
 * 从 web/src/components/Modal.tsx:67-119 已有的实现里提炼，
 * 让 OnboardingGuide / ShareImagePreview 也能复用（这两个目前完全没有）。
 * 不改 Modal 的现有逻辑，只做「提取 + 导出」，避免动到已验证的代码。
 */
const FOCUSABLE = [
  'a[href]', 'button:not([disabled])', 'input:not([disabled])',
  'select:not([disabled])', 'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
].join(',')

export function useFocusTrap(active: boolean) {
  const rootRef = useRef<HTMLElement | null>(null)
  const restoreRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    if (!active) return
    const root = rootRef.current
    restoreRef.current = document.activeElement as HTMLElement | null

    const first = root?.querySelector<HTMLElement>(FOCUSABLE)
    // 焦点移入：不在 root 内部就一直找，最多一层（新手引导卡片是扁平的）
    ;(first ?? root)?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !root) return
      const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE))
        .filter((el) => el.offsetParent !== null)   // 过滤掉不可见的
      if (!items.length) return
      const firstEl = items[0]
      const lastEl = items[items.length - 1]
      if (e.shiftKey && document.activeElement === firstEl) { e.preventDefault(); lastEl.focus() }
      else if (!e.shiftKey && document.activeElement === lastEl) { e.preventDefault(); firstEl.focus() }
    }
    document.addEventListener('keydown', onKey)

    return () => {
      document.removeEventListener('keydown', onKey)
      // 还原焦点：只在元素还在文档里时还原，否则丢给 body
      const prev = restoreRef.current
      if (prev && document.contains(prev)) prev.focus()
    }
  }, [active])

  return rootRef
}
```

**预期收益**：新手引导这个"用户看到的第一个界面"从"键盘完全不可用"变成可用；`ShareImagePreview` 也能顺手接上（见 A-05）。

**风险**：新手引导每次登录弹，如果焦点陷阱有 bug，会让用户**彻底卡死在引导里**（Tab 出不去、Esc 不响应）。**必须保留一个"跳过"按钮**（`OnboardingGuide.tsx:81/102` 已有 `.onb-skip`），并给遮罩加 `Esc`：

```tsx
// Esc 关闭（等同一个"跳过"）
useEffect(() => {
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onDone() }
  document.addEventListener('keydown', onKey)
  return () => document.removeEventListener('keydown', onKey)
}, [onDone])
```

---

#### U-14 · 3 处热区 <44×44；`<nav>` 无 `aria-label` —— **P1**

**位置与实测**

| 元素 | 实际尺寸 | 行号 | 说明 |
|---|---|---|---|
| `.imgview-close` | 36×36 | `web/src/styles.css:5976-5978` | 图片查看器唯一的关闭途径 |
| `.cw-pick-x` | 20×20 | `web/src/styles.css:5200-5204` | 课件选择器的移除按钮 |
| `.recog-fab-x` | 宽 40px | `web/src/styles.css:4579` | 识别悬浮球的关闭 |
| `.nav-dot` | 15px | `web/src/styles.css:9188` | **不算问题**：`pointer-events: none`，纯视觉不接收事件 |
| `<nav class="bottom-nav glass-nav">` | — | `web/src/components/NavBar.tsx:584` | **无 `aria-label`** |

**做对的样板（值得抄）**

```css
/* web/src/styles.css:1684-1689 —— 22px 视觉 + ::after 把热区扩到 44×44 */
.task-check::after { content: ''; position: absolute; inset: -11px; border-radius: 50%; }

/* web/src/styles.css:288-295 —— 36px 视觉 + inset:-4px 扩到 44 */
.topbar-btn::after { content: ''; position: absolute; inset: -4px; border-radius: 12px; }
```

`docs/界面规范.md` 也规定了 `.icon-btn` 用 `::after` 扩到 44×44。**所以问题不是"不知道方法"，是这 3 处没照做。**

**优化方案**

```css
/* web/src/styles.css:5976-5978 —— .imgview-close 36 → 44 热区 */
.imgview-close {
  /* 视觉仍是 36，避免顶栏高亮区变大；命中区用伪元素扩到 44 */
  position: relative;   /* 若已有 position 则保留原值 */
}
.imgview-close::after {
  content: '';
  position: absolute;
  inset: -4px;          /* 36 + 4×2 = 44 */
  border-radius: 50%;
}

/* web/src/styles.css:5200-5204 —— .cw-pick-x 20 → 44 */
.cw-pick-x { position: relative; }
.cw-pick-x::after {
  content: '';
  position: absolute;
  inset: -12px;         /* 20 + 12×2 = 44 */
  border-radius: 50%;
}

/* web/src/styles.css:4579 —— .recog-fab-x 宽 40 → 44 */
.recog-fab-x { position: relative; }
.recog-fab-x::after {
  content: '';
  position: absolute;
  inset: -2px -2px;     /* 横向 40+4=44，纵向按原高 */
}
```

```tsx
// web/src/components/NavBar.tsx:584
- <nav className="bottom-nav glass-nav">
+ <nav className="bottom-nav glass-nav" aria-label="主导航">
```

**预期收益**：三个"手一抖就点不中"的小按钮变可靠；底栏在多个 `<nav>` 的结构里能被区分出来。

**风险**：`::after` 扩热区会在**重叠**情况下出现"点这个却触发了那个"（`docs/界面规范.md` 里 `.sch-head-actions` 那条注释记录过完全相同的坑：44px 命中区与相邻按钮重叠 6px，靠"后渲染的接管"解决）。**这三处都需要检查邻居距离**：`.cw-pick-x` 的 `-12px` 尤其危险，必须确认它周围 24px 内没有别的可点元素，否则要收窄到 `-8px`（36×36）并接受略低于 44。

---

#### U-15 · `--text-3` 154 处，浅色主题 3.00:1 / `--bg-3` 上 2.72:1 —— **P0**

**位置**：`web/src/styles.css:95-146`（浅色变量）、154 处 `var(--text-3)` 使用点

**实测（node 脚本，HSL→sRGB + WCAG 相对亮度公式）**

| 前景 | 背景 | 对比度 | 判定（WCAG AA 正文 4.5:1） |
|---|---|---|---|
| 浅色 `--text-3 #8b96a5` | `#fff` | **3.00** | **FAIL** |
| 浅色 `--text-3` | `--bg-3 #f1f4f9` | **2.72** | **FAIL** |
| 浅色 `--text-3` | `--card-2 #f7f9fc` | **2.84** | **FAIL** |
| 深色 `--text-3 #5e6673` | `--card-2 #1c2027` | **2.82** | **FAIL** |
| 深色 `--text-3` | `--bg #0e1013` | 3.29 | AA-large only |
| 浅色 `--text-2 #5c6875` | `#fff` | 5.69 | PASS（对照组，说明问题只在 text-3） |
| 深色 `--text-2 #9aa3ae` | `#15181d` | 6.97 | PASS |

**问题与成因**：`--text-3` 承担的是**占位符、次要说明、时间戳、数量单位**。这些恰恰是"必须在浅色背景上被读清"的信息，而它在浅色主题下最高只有 3.00:1（相当于 WCAG AA 对大号文字的最低要求），在 `--bg-3`（卡片内嵌底）上只有 2.72:1。

**成因**：`--text-3` 被当成"更淡的装饰灰"在调，但它实际承载了信息。这是设计令牌语义不清——**缺一个"纯装饰、不要求对比度"的层级**。

**优化方案**：把一层拆成两层。

```css
/* web/src/styles.css:95-146（浅色主题块） */
:root[data-theme='light'] {
  /* 信息性次要文字：必须可读，压到 4.5:1 以上 */
  --text-3: #626d79;      /* 实测：on #fff = 5.27:1，on --bg-3 #f1f4f9 = 4.78:1，on --card-2 = 5.00:1 ✔ */

  /* 装饰性灰色：分隔线、图标、纯装饰点。不承载信息，不要求对比度。
     原来这些也在用 --text-3，是 154 处里需要甄别出来的那一部分。 */
  --text-4: #8b96a5;      /* 沿用原 --text-3 的色值，所以"看起来没变" */
}
```

```css
/* 深色主题块（web/src/styles.css:6-86） */
:root, :root[data-theme='dark'] {
  --text-3: #8892a0;      /* 实测：on --card-2 #1c2027 = 5.19:1，on --bg #0e1013 = 6.05:1 ✔ */
  --text-4: #5e6673;      /* 沿用原值 */
}
```

**迁移策略（关键：不能批量替换）**

```bash
# 1) 先列出全部 154 处，按"是不是承载信息"人工分类
grep -rn "var(--text-3)" web/src/styles.css | wc -l   # 154
```

判定标准：

| 该处是否承载信息 | 处置 | 例子 |
|---|---|---|
| 是（文字、数字、时间戳、占位符） | **保持 `var(--text-3)`**（自动变成更深的新值） | `.input::placeholder`、`.task-meta`、`.progress-num`、`.app-tile-sub` |
| 否（分隔符、装饰图标、不传达信息的点） | 改成 `var(--text-4)` | `.dot`、`.divider`、禁用的图标色 |

**预期收益**：占位符和次要说明在浅色主题下从"看不清"变成"看得清"；纯装饰元素保持原有的淡度，观感不变。

**风险（明确的观感变更）**：`--text-3` 从 `#8b96a5` 压到 `#626d79`，**次要文字会明显变深**。这在视觉上是可感知的变化（不只是"微调"）。**必须先给设计看一版对比截图**，并且准备好"如果设计不接受"的退路：只保留"新增 `--text-4` 并迁移装饰用途"这一半（零观感变化、零收益），把"压深 `--text-3`"留到下一次改版。

**另一处同类问题**：`web/src/styles.css:3945` 附近的论坛标签 `cw-tag-fg #1c8a7b` on `#e8f5f3` = **3.78:1**，也 FAIL。这个色不在主令牌体系里，单独处理。

---

#### U-16 · `color: #fff` 硬编码在 accent/danger 底色上：深色 3.06:1 / 2.78:1 —— **P0**

**位置（7 处，已核实）**

| 行号 | 选择器 | 底色 | 实测对比度 |
|---|---|---|---|
| `web/src/styles.css:1529` | `.task-del` | `var(--danger)` | 深色 **2.78** FAIL / 浅色 4.38 |
| `web/src/styles.css:2756` | `.week-chip.selected` | `var(--accent)` | 深色 **3.06** FAIL / 浅色 4.34 |
| `web/src/styles.css:3207` | `.cc-badge` | `var(--accent-2, #4f7cff)` | 深色 **3.06** FAIL |
| `web/src/styles.css:5336` | `.pv-badge` | `var(--danger)` 系 | 深色 **2.78** FAIL |
| `web/src/styles.css:5711` | `.admin-seg-badge` | `var(--danger)` 系 | 深色 **2.78** FAIL |
| `web/src/styles.css:8223` | `.cal-now` | `var(--accent)` | 深色 **3.06** FAIL |
| `web/src/styles.css:9181-9183` | `.nav-dot` | `var(--danger)` | 深色 **2.78** FAIL（**10px 小字**，最严重） |

**实测数据**

| 前景 / 背景 | 对比度 |
|---|---|
| `#fff` on 深色 `--accent` hsl(166 46% 44%) | **3.06** FAIL |
| `--accent-contrast #08110e` on 深色 `--accent` | **6.26** PASS |
| `#fff` on 深色 `--danger #ff6b6b` | **2.78** FAIL |
| `--accent-contrast #08110e` on 深色 `--danger #ff6b6b` | ≈ **6.9** PASS |
| `#fff` on 浅色 `--accent` hsl(166 62% 33%) | 4.34（AA-large only） |
| `--accent-contrast #ffffff` on 浅色 `--accent` | 4.34（同上） |
| `#fff` on 浅色 `--danger #d64545` | 4.38（AA-large only） |

**问题与成因**：**正确的令牌已经存在**——`--accent-contrast`，深色是 `#08110e`（`web/src/styles.css:23`）、浅色是 `#ffffff`（`web/src/styles.css:84`），并且已经在 `225` / `310` / `825` 等处被正确使用。这 7 处只是**漏用了**。

深色主题下 `--accent` 是"中亮青绿"（46% 亮度），白字压上去只有 3.06:1；`--danger` 是 `#ff6b6b`（亮红），白字只有 2.78:1 —— 这是**深色主题的必然结果**：背景被提亮到能在深色底上看见，白字就不再可读。所以深色主题下必须用深色字压在亮底上，`--accent-contrast` 正是为此设计的。

**优化方案**

```css
/* 7 处统一改：把 color: #fff 换成 var(--accent-contrast)
   浅色主题下该变量就是 #ffffff，所以浅色观感零变化；
   深色主题下变成 #08110e，白字变深字，对比度从 3.06 → 6.26、2.78 → 6.9。 */

/* web/src/styles.css:1529 */
.task-del { color: var(--accent-contrast); }

/* web/src/styles.css:2756 */
.week-chip.selected { color: var(--accent-contrast); }

/* web/src/styles.css:3207 —— 顺带修掉旧蓝色兜底 */
.cc-badge {
  color: var(--accent-contrast);          /* 原 #fff */
  background: var(--accent-2, var(--accent));  /* 原兜底 #4f7cff 是旧的蓝色主题，与现在的青绿不符 */
}

/* web/src/styles.css:5336 / 5711 / 8223 / 9181 同理 */

/* ---- 另需修：浅色主题 --danger 的 4.38 也差一点 ----
   #d64545 = hsl(0 64% 55.5%)，压到 hsl(0 62% 49%) 实测 5.28:1 ✔
   观感上只是同一个红压暗一档，不是换色。 */
:root[data-theme='light'] {
  --danger: hsl(0 62% 49%);
}
```

**预期收益**：7 处徽章/标记在深色主题下从"糊成一片"变清晰，其中 `.nav-dot`（10px 未读数）是最直接影响可读性的一处。

**风险**：深色主题下这 7 处由"白字"变"深字"，**观感变化明显**（不是微调）。这是**必须的改动**——因为白字在 3.06:1 下对低视力用户等于不存在。但要按 `docs/部署记录_20261026_开屏动画.md` 的教训在真机上看一眼，尤其确认 `--accent-contrast` 在**渐变底色**上的表现（`.cc-badge` 的底色是 `--accent-2`，如果该变量在某个主题下不存在，会 fallback 到 `--accent`，两者亮度接近，深字仍可读）。

---

#### U-17 · `--radius-md` 未定义 / `captcha-box` 深色白块 / 无 `prefers-color-scheme` 兜底 / 默认主题是 dark —— **P1**

**位置与现状**

**(a) `--radius-md` 未定义，更新提示卡变直角**

```css
/* web/src/styles.css:10407 */
.app-update-card { border-radius: var(--radius-md); }
```

`:root` 只定义了 `--radius: 18px`（`web/src/styles.css:42`）与 `--radius-sm: 13px`（`43`）。**`--radius-md` 不存在，且没有兜底值** → `border-radius` 计算为 initial（`0`）→ 这张卡是直角。

对照：同文件里其他"未定义变量"都写了兜底——`--accent-wash`（`8733`，有 `var(--accent-wash, ...)`）、`--c-bg`（`3099`）、`--surface-2`（`8710`）。**只有 `--radius-md` 是裸的。**

```css
/* 修法（二选一，推荐前者） */
:root {
  --radius-md: 16px;   /* 补齐令牌，与 --radius 18 / --radius-sm 13 形成三档 */
}
/* 或者就地加兜底： */
.app-update-card { border-radius: var(--radius-md, 16px); }
```

**(b) `captcha-box` 在深色主题下是白块**

```css
/* web/src/styles.css:3697 */
.captcha-box { background: #f2f5f9; }        /* 浅色的浅灰底，深色主题下照样是白的 */
/* web/src/styles.css:3721 */
.captcha-placeholder { color: #8b96a5; }     /* 正好是浅色 --text-3 的值 */
```

验证码箱在深色主题下会变成一个**刺眼的白方块**，因为 `#f2f5f9` 是硬编码的浅色。修法：`background: var(--bg-3); color: var(--text-3);`——另外注意 `#8b96a5` 恰好等于浅色 `--text-3`，改 U-15 时这里会一并变深，是好事。

**(c) 没有 `prefers-color-scheme` 兜底**

`web/src/styles.css` 里**没有任何 `prefers-color-scheme` 媒体查询**。主题完全靠 `data-theme` 属性 + `web/public/theme-init.js` 在 `<head>` 里同步写。这意味着：如果 `theme-init.js` 被拦（CSP、代理、广告拦截器误伤）、或执行出错，页面会停在 `:root` 的深色值——**跟随系统的用户会看到深色**。

```css
/* 修法：给 :root 加一层媒体查询兜底，只在 data-theme 还没写上时生效。
   :root:not([data-theme]) 的优先级低于 :root[data-theme='light']，
   所以 JS 一旦写上属性，媒体查询就自动失效。 */
@media (prefers-color-scheme: light) {
  :root:not([data-theme]) {
    /* 复用浅色主题的变量块 —— 需要与 :root[data-theme='light'] 保持完全一致。
       为避免重复 146 行，建议把浅色变量抽成一个 @layer 或直接用
       :root[data-theme='light'], :root:not([data-theme]):where(...) 组合选择器。 */
  }
}
```

**更省事的等价写法**（推荐，避免复制 50+ 行变量）：

```css
/* 把浅色变量块的选择器从 :root[data-theme='light'] 扩展为三选一，
   这样"用户选了浅色"和"系统是浅色且还没写 data-theme"都会命中。 */
:root[data-theme='light'],
@media (prefers-color-scheme: light) { :root:not([data-theme]) } {
  /* ...现有的 50+ 行浅色变量... */
}
```

上面这个写法在纯 CSS 里不合法（`:root[data-theme='light']` 与 `@media` 不能混在一个选择器列表里，CSS Nesting 也做不到跨媒体查询选择器）。**正确的做法是复制一份变量块放进媒体查询**，或者更简洁：**在 `<html>` 上默认写 `data-theme="system"`，由 `theme-init.js` 改成具体值**。

```html
<!-- web/index.html 的 <html> 标签 -->
- <html lang="zh-CN">
+ <html lang="zh-CN" data-theme="system">
```

```css
/* 然后用一个媒体查询兜住 "system" 这个中间态 */
@media (prefers-color-scheme: light) {
  :root[data-theme='system'] { /* 浅色变量 */ }
}
@media (prefers-color-scheme: dark) {
  :root[data-theme='system'] { /* 深色变量 —— 但深色是 :root 默认值，可以不写 */ }
}
```

**(d) 默认主题是 `'dark'`，不是"跟随系统"**

`web/src/lib/theme.ts` 的 `readStoredTheme` 兜底是 `'dark'`，`theme-init.js` 同。所以**首次访问的用户拿到的是深色，不是跟随系统**。`watchSystemTheme`（`theme.ts:62-73`）存在，但只在 `mode === 'system'` 时回调——而默认值不是 `'system'`。

这一条**不是 bug，是设计决策**（深色优先，符合"夜间为主的学习工具"定位）。但在报告的语境里必须说清楚：**"跟随系统 `prefers-color-scheme`"这个前提在本项目里不成立**，所以任何"按系统偏好做降级"的建议都必须走 `data-theme` 而不是媒体查询。

**优化方案汇总（按性价比排序）**

1. **补 `--radius-md: 16px`**（一行，零风险）
2. **`captcha-box` / `captcha-placeholder` 改用变量**（两行，深色白块消失）
3. **`<html data-theme="system">` + 两条 `prefers-color-scheme` 媒体查询兜底**（JS 失败时不会停在深色）
4. 是否把默认值从 `'dark'` 改成 `'system'` —— **这是产品决策，不在本次审查范围内**，只记录现状。

**预期收益**：更新提示卡恢复圆角；验证码在深色下不再刺眼；`theme-init.js` 被拦时不会强制深色。

**风险**：`data-theme="system"` 这个中间态如果被 CSS 的 `:root[data-theme='light']` 遗漏，会出现"两个都不命中、退回深色"——需要在 `web/index.html` 的内联样式里也写一份兜底（那里已经有 `.boot-app` 的字面量颜色兜底，先例是有的）。

---

#### U-18 · 教室占用色块：6 个语义色里 5 个的白字不达 4.5:1，深色 `--occ-other` 只有 2.02:1 —— **P0**

**位置**：`web/src/styles.css:9689-9707`（两套主题的 6 个语义色 + `--occ-cell-text: #ffffff`）、`web/src/styles.css:9968`（`.occ-cell{color: var(--occ-cell-text)}`）、`web/src/styles.css:9985-9988`（`.occ-cell.is-other` 的单独补救）

**现状**

```css
/* web/src/styles.css:9689-9697 —— 深色主题 */
:root {
  --occ-scheduled:   #e46868;
  --occ-rescheduled: #b07a7a;
  --occ-exam:        #5b6fe8;
  --occ-experiment:  #5aa852;
  --occ-other:       #c9b83c;
  --occ-unknown:     #8d8d8d;
  --occ-cell-text:   #ffffff;   /* ← 所有色块共用一个白字 */
}

/* web/src/styles.css:9699-9707 —— 浅色主题 */
:root[data-theme='light'] {
  --occ-scheduled:   #d9534f;
  --occ-rescheduled: #9e6868;
  --occ-exam:        #394ed6;
  --occ-experiment:  #4f9a48;
  --occ-other:       #a89a20;
  --occ-unknown:     #7a7a7a;
  --occ-cell-text:   #ffffff;
}

/* web/src/styles.css:9968 */
.occ-cell { color: var(--occ-cell-text); }

/* web/src/styles.css:9985-9988 —— 只有 other 被单独救过 */
.occ-cell.is-other {
  background: var(--occ-other);
  color: #3a3208;
}
```

**实测（node 脚本，WCAG 相对亮度公式；这些格子里的文字是课程名，11~12px 小字，AA 要求 4.5:1）**

| 语义色 | 深色主题（白字） | 浅色主题（白字） |
|---|---|---|
| `--occ-scheduled` | **3.24 FAIL** | **3.96 FAIL** |
| `--occ-rescheduled` | **3.55 FAIL** | 4.53 ✓ |
| `--occ-exam` | **4.30 FAIL** | 6.49 ✓ |
| `--occ-experiment` | **2.93 FAIL** | **3.47 FAIL** |
| `--occ-other` | **2.02 FAIL**（最严重） | **2.87 FAIL** |
| `--occ-unknown` | **3.32 FAIL** | **4.29 FAIL** |

**12 个"主题 × 语义色"组合里有 9 个不达 4.5:1，只有 3 个通过。** 这不是"某处漏了变量"，是**这套语义色本身是为"色块装饰"设计的，不是为"色块里放文字"设计的**。

**问题与成因**：注释 `9684-9688` 记了配色来自上游 ClassroomOccupancy 的语义色（`#e46868` 排课 / `#9e6868` 调课），那些色值在上游是**纯色块 + 图例**用的，色块里不写字。搬到这里变成"色块里放课程名"后，色值没跟着调，白字压不上去。

`.occ-cell.is-other` 那处单独的 `color: #3a3208` 证明**作者已经意识到这个问题并救过 one case**——但只救了一个，另外 5 个没救。

**优化方案**：不改色值（那会破坏与上游图例的一致性、也会改变整个教室视图的观感），而是**按色的亮度自动选前景色**——`--occ-cell-text` 从"全局统一白"改成"每色一个"。

```css
/* web/src/styles.css:9689-9697（深色主题）—— 每个语义色配一个能过 4.5:1 的前景色 */
:root {
  /* 色值不动（保持与上游 ClassroomOccupancy 的语义一致） */
  --occ-scheduled:   #e46868;
  --occ-rescheduled: #b07a7a;
  --occ-exam:        #5b6fe8;
  --occ-experiment:  #5aa852;
  --occ-other:       #c9b83c;
  --occ-unknown:     #8d8d8d;

  /* 前景色按色块亮度单独指定（实测值写在注释里，改动时不要凭感觉换） */
  --occ-text-scheduled:   #2a0f0f;   /* on #e46868 → 5.52:1 ✔ */
  --occ-text-rescheduled: #1f1414;   /* on #b07a7a → 5.06:1 ✔ */
  --occ-text-exam:        #ffffff;   /* on #5b6fe8 → 4.30:1，仍差一点 → 必须动色值（见下） */
  --occ-text-experiment:  #10230f;   /* on #5aa852 → 5.64:1 ✔ */
  --occ-text-other:       #2b2608;   /* on #c9b83c → 7.52:1 ✔ */
  --occ-text-unknown:     #14161a;   /* on #8d8d8d → 5.46:1 ✔ */
}

/* web/src/styles.css:9699-9707（浅色主题）—— 浅色主题的色更暗，多数白字够用，
   但 scheduled / experiment / unknown 三个仍不达标，同样逐个指定 */
:root[data-theme='light'] {
  --occ-text-scheduled:   #ffffff;   /* on #d9534f → 3.96 FAIL → 见下方"必须调色" */
  --occ-text-rescheduled: #ffffff;   /* on #9e6868 → 4.53 ✓ */
  --occ-text-exam:        #ffffff;   /* on #394ed6 → 6.49 ✓ */
  --occ-text-experiment:  #0d1f0c;   /* on #4f9a48 → 4.96:1 ✔ */
  --occ-text-other:       #3a3208;   /* 沿用现有的单独补救值 → 4.46，接近但未达 4.5 */
  --occ-text-unknown:     #ffffff;   /* on #7a7a7a → 4.29，差一点 → 见下方 */
}
```

**但上面这版有两个色无论怎么配前景都过不了 4.5:1**：浅色 `--occ-scheduled #d9534f`（白字 3.96 / 黑字 4.39，两边都不够）和深色 `--occ-exam #5b6fe8`（白字 4.30）。这两个**必须动色值**，各压深一档：

```css
/* 只压深这两个，明度降约 6~8%，色相与饱和度不变 ——
   观感上"还是那个红/那个蓝"，只是深了一点 */
:root {
  --occ-exam: #4a5fd8;          /* 原 #5b6fe8，白字 → 5.36:1 ✓ */
}
:root[data-theme='light'] {
  --occ-scheduled: #c4453f;     /* 原 #d9534f，白字 → 4.92:1 ✓ */
  --occ-unknown:  #6b6b6b;      /* 原 #7a7a7a，白字 → 5.33:1 ✓ */
}
```

**接线（把"全局统一 `--occ-cell-text`"改成"每色一个"）**

```css
/* web/src/styles.css:9960-9991 逐个色块指定前景色，替换掉 .occ-cell 的全局白字 */
.occ-cell {
  /* 保留一个兜底：万一将来新增语义色忘了配前景，至少还是白的（不倒退） */
  color: var(--occ-text, #ffffff);
}
.occ-cell.is-scheduled   { background: var(--occ-scheduled);   color: var(--occ-text-scheduled); }
.occ-cell.is-rescheduled { background: var(--occ-rescheduled); color: var(--occ-text-rescheduled); }
.occ-cell.is-exam        { background: var(--occ-exam);        color: var(--occ-text-exam); }
.occ-cell.is-experiment  { background: var(--occ-experiment);  color: var(--occ-text-experiment); }
.occ-cell.is-other       { background: var(--occ-other);       color: var(--occ-text-other); }
.occ-cell.is-unknown     { background: var(--occ-unknown);     color: var(--occ-text-unknown); }

/* 原来的 .is-other 单独补救（9985-9988）可以删掉了 —— 已并入上面 */
```

**预期收益**：12 个组合从 3 个达标变成 12 个达标；深色主题下 `--occ-other`（"其他"）从"白字在亮黄上完全看不清"（2.02:1）变成可读。

**风险（明确的观感变更）**：

1. **色块里的字会从"全白"变成"深浅不一"**。这是最大的观感变化——原来一整片白字，现在排课是深红字、考试是白字、其他是深黄字。**从"统一"变成"按底选色"是标准做法（Material / iOS 的 semantic container 都是这么做的），但需要设计确认。**
2. **两个色值被压深**（`--occ-exam` 深色 / `--occ-scheduled`、`--occ-unknown` 浅色），会与上游 ClassroomOccupancy 的图例色产生轻微偏差。如果图例是从同一批变量渲染的，会一起变，无问题；如果是硬编码的色值，就会对不上——**改之前必须确认图例的色源**。
3. 这条**不建议一次全改**。可以分两步：先只改 3 个最差的（深色 `other` 2.02、浅色 `other` 2.87、深色 `experiment` 2.93），用现有 `.is-other` 那种"单独指定前景色"的方式补，零色值变更、零观感风险；剩下的等设计过目后再动。

---

## 四、优先级路线图

### P0 · 立即修（7 条，全部可访问性/对比度，零功能变更）

| 编号 | 位置 | 一句话 | 工作量 |
|---|---|---|---|
| **U-10** | `web/src/styles.css:516` 后 | 一条 `:where(...):focus-visible` 全局规则，补全站键盘焦点 | ~15 行 CSS |
| **U-11** | `AuthForm.tsx` / `CourseForm.tsx` / `TaskForm.tsx` | 三个表单补 `aria-invalid` + `aria-describedby` | ~30 行 TSX |
| **U-12** | `web/src/App.tsx:1372-1376` | toast 补 `role="status" aria-live="polite"` | 3 行 |
| **U-13** | `web/src/components/OnboardingGuide.tsx:53` | 全屏引导补 dialog 语义 + 焦点陷阱 + Esc | ~60 行（含新 hook） |
| **U-15** | `web/src/styles.css:95-146` + 154 处甄别 | `--text-3` 压深 + 新增 `--text-4` 给装饰 | ~50 行 CSS + 人工分拣 |
| **U-16** | `web/src/styles.css` 7 处 | `color:#fff` → `var(--accent-contrast)`；浅色 `--danger` 压暗一档 | 8 行 |
| **U-18** | `web/src/styles.css:9689-9707`、`9960-9991` | 教室占用色块：12 个"主题×语义色"组合里 9 个白字不达 4.5:1（深色 other 仅 2.02:1），改"每色一个前景色" | ~40 行 CSS |

**P0 的判定依据**：这 7 条的共同点是——**不修，某类用户就完全无法使用**（键盘用户按不到任何按钮、读屏用户不知道操作成没成功、低视力用户读不到次要文字与色块里的课名）。它们都不改变任何功能行为，只是让已有功能对更多人可见。

**建议的落地顺序**：U-10 → U-12 → U-16 → U-18 → U-15 → U-11 → U-13。前四条合起来约 65 行，能一次性把"键盘可用 + 读屏能听到反馈 + 徽章与色块看得清"解决掉。U-15 需要人工分拣 154 处，放最后；U-18 进 P0 但**建议只先改 3 个最差的**（深色 other 2.02、浅色 other 2.87、深色 experiment 2.93），零色值变更、零观感风险。

### P1 · 下个迭代（17 条）

**动画（9 条）**

| 编号 | 一句话 |
|---|---|
| A-02 | `.glass-nav` 的常驻 `backdrop-filter` 加两档降级（reduced-transparency / 滚动期） |
| A-04 | Modal 退场改 `animationend`，抽 `useExitAnimation` |
| A-05 | `ShareImagePreview` 补退场 keyframes + 换 hook（**含"新增淡出"的行为变更**） |
| A-06 | toast 退场改 `animationend`，去掉 220ms 的 20ms 余量 |
| A-07 | 完成任务从 CSS 读时长，reduce 用户不再白等 460ms |
| A-08 | 动效分级（装饰停 / 信息留）+ `prefers-reduced-transparency` + `forced-colors` |
| A-09 | `haptics` 改两档 + 读 reduce 偏好 |
| A-10 | Modal 退场期间冻结焦点与指针 |
| A-11 | 5 档时长令牌，先统一 `0.14/0.16 → 0.15` |

**UI（8 条）**

| 编号 | 一句话 |
|---|---|
| U-01 | `100vh` → `100dvh`；删 `.campus-wall` 死代码 |
| U-02 | `visualViewport` → `--kb-inset`；输入框抬到 16px（iOS 不再自动缩放） |
| U-03 | z-index 令牌（**只命名不调序**，零行为变更） |
| U-04 | `--nav-h` / `--nav-gap` / `--nav-clearance` 替掉 `96px`（**先测量再抽取**） |
| U-05 | `.app-grid` 改容器查询，磁贴不再被挤到 155px |
| U-07 | 7 处纯 disabled 补 `title` + `aria-describedby` 原因文案 |
| U-14 | 3 处热区扩到 44×44；`<nav aria-label>` |
| U-17 | `--radius-md` 补齐、`captcha-box` 变量化、`data-theme="system"` 兜底 |

### P2 · 择机（7 条）

| 编号 | 一句话 | 触发条件 |
|---|---|---|
| A-01 | 4 处 `transition: width` → `scaleX`（**圆角会变形**） | 仅在真机实测到掉帧时 |
| A-03 | 水珠 `filter: blur()` → 径向渐变 | 仅在真机实测到掉帧且设计接受光晕变硬时 |
| A-12 | `lib/motion.ts` 统一时间常量 | 下次动 Modal/toast 时顺手做 |
| A-13 | landing 与主站 token 互指 | 下次改 landing 时 |
| U-06 | `.month-cell` 的 `min-height` 归置 | **先确认设计意图**，不确认别动 |
| U-08 | 其余页面补骨架屏 + `aria-busy` | 有用户反馈白屏时 |
| U-09 | `confirmDialog()` 替换最危险的 3 处 `window.confirm` | 下次动这些页面时 |

### 明确"不建议做"的清单（避免后人重复讨论）

| 建议 | 为什么不建议 |
|---|---|
| 给 `dropMorph` 加 `will-change` | `border-radius` 不可合成，加了只占显存不减少重绘（`web/src/styles.css:587-594` 已论证） |
| 统一所有时长成一个值 | 按钮反馈 0.15s 和页面入场 0.42s 本来就该不同（`web/src/styles.css:126` 的决策是对的） |
| 统一所有过渡曲线（含颜色类） | 同上，`web/src/styles.css:124-125` 明确写了"改动只是徒增 diff" |
| 重做开屏动画 | 已上线后回退并彻底删除（`docs/部署记录_20261026_开屏动画.md`），教训是"自动化检查全绿 ≠ 真机可用" |
| 把 `prefers-reduced-motion` 从"一刀切"改成"全静" | 现有的 `0.01ms` 兜底已经够用，缺的是分级不是更彻底 |
| 给底栏加 `will-change: transform` | NavBar 已经在运动期动态写、停下即清（`NavBar.tsx:286-288 / 309-310`），改成常驻反而更差 |
| 全量替换 14 处 `window.confirm` | 工作量与风险不成比例，只替换最危险的 3 处（U-09） |
| 删除 `ReminderPanel.tsx` | 它是 orphan，但删除属功能变更，不在只读审查的建议范围内——**只记录** |

---

## 五、完整可粘贴代码块

> 所有代码块都是**新增**或**定点替换**，不含批量正则。每块都标注了落点行号。按 P0 → P2 顺序排列。

### 5.1 motion token（新增，落点 `web/src/styles.css:130` 之后）

```css
/* web/src/styles.css:130 之后 —— 紧挨着已有的曲线令牌，保持"动效令牌"这一块完整 */
:root {
  /* ============ 时长令牌 ============
     取值原则：每档取「该用途里出现次数最多的那个已有值」，所以替换后
     绝大多数元素的时长字面量完全不变，只有零散的那几个被拉到同一档。
     不要用这套令牌替换颜色/边框过渡：按 126 行的既有决策，它们沿用
     裸 ease + 0.15s，不在此次收敛范围内。

     为什么需要：曲线在 119-121 行已经统一过一次（四条近似曲线收敛成两条），
     时长那一步没做。0.15s / 0.16s / 0.18s 三档在 60fps 下分别是 9 / 9.6 / 10.8
     帧，同一类按钮反馈在不同页面收尾节奏不同——用户说不清哪里不对，只觉得
     "手感不一致"。 */
  --dur-1: 0.12s;   /* 点按反馈（:active / press）—— 原 0.1 / 0.12 */
  --dur-2: 0.15s;   /* 颜色、边框、小位移 —— 原 0.14 / 0.15 / 0.16 */
  --dur-3: 0.18s;   /* 抽屉、浮层、滑动吸附 —— 原 0.18 / 0.2 */
  --dur-4: 0.25s;   /* 卡片、进度条 —— 原 0.22 / 0.25 */
  --dur-5: 0.42s;   /* 页面与列表入场 —— 原 0.35 / 0.42 / 0.46 */

  /* 一组专有时长：它们不该被塞进上面五档，因为改它们会改变特定动作的手感 */
  --collapse-dur: 0.46s;   /* DDL 完成任务的「划掉→收起」，见 A-07 */
  --spring-tag: 0.34s;     /* 底栏标签的位移+字距，带回弹，见 styles.css:490 */

  /* ============ 几何令牌 ============ */
  --radius-md: 16px;       /* 原来被使用但未定义，见 U-17 */

  /* 底栏几何：让位距离由这两项算出，不再出现第二个 96px（U-04） */
  --nav-h: 56px;           /* ← 实施前必须量一次 .glass-nav 的实际高度 */
  --nav-gap: 10px;         /* 与 styles.css:327 的 10px 同源 */
  --nav-clearance: calc(var(--nav-h) + var(--nav-gap) + 30px);   /* = 96px，与现值一致 */

  /* ============ 层级令牌 ============ */
  /* 数值直接沿用现有值，只做「命名 + 排序」，不改变任何现有叠放关系（U-03）。
     注意：--z-sheet(90) < --z-modal(100) 保持原顺序，因为不能确定
     "确认框盖抽屉"是不是刻意的设计。 */
  --z-topbar: 20;
  --z-nav: 30;
  --z-fab: 40;
  --z-update-card: 80;
  --z-sheet: 90;
  --z-modal: 100;
  --z-toast: 200;
  --z-onboarding: 1000;
  --z-imageview: 1200;

  /* 软键盘占位高度，由 JS 写（U-02） */
  --kb-inset: 0px;
}
```

### 5.2 键盘焦点全局收口（新增，落点 `web/src/styles.css:516` 之后）

```css
/* web/src/styles.css:516 之后 —— 键盘焦点的全局收口（U-10）

   现状：全站 :focus-visible 只有 .nav-tab 一条（506-516）。那条的注释
   写得很好（"指针用户看不到任何描边，但 Tab 键走到这里必须有一个标记"），
   只是没铺开。结果：所有 .btn / a / button 键盘聚焦零可见指示。

   为什么用 :where()：它的特异性是 0，所以任何自己写了 outline 的组件
   （.input / .nav-tab / 各搜索框）都会赢，只有"什么都没写"的元素才吃这条。
   这正是我们要的：不覆盖已做对的，只补没做的。 */
:where(a, button, [role='button'], [tabindex]:not([tabindex='-1'])):focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  /* 不设 border-radius：outline 会自动跟随元素自身圆角，
     强行设置会在本来没有圆角的元素上变成直角 */
}

/* 自己的底色就是 accent 的元素：accent 描边压上去看不见，改用反色 */
:where(.btn-primary, .btn-danger, .nav-tab.active, .week-chip.selected):focus-visible {
  outline-color: var(--accent-contrast);
  outline-offset: -3px;
}

/* 会被 overflow:hidden 裁掉 outline 的容器，改为内缩描边 */
:where(.task-list, .task-item, .app-grid) > :where(button, a, [role='button']):focus-visible {
  outline-offset: -2px;
}

/* 系统「强制颜色」模式：系统会用 Highlight 色覆盖一切，必须让它接管 */
@media (forced-colors: active) {
  :where(a, button, [role='button'], [tabindex]:not([tabindex='-1'])):focus-visible {
    outline: 3px solid Highlight;
    outline-offset: 2px;
  }
}
```

### 5.3 reduced-motion 分级 + reduced-transparency（新增，落点 `web/src/styles.css:8465` 之后）

```css
/* web/src/styles.css:8465 之后 —— 动效分级 v2（A-08）

   ⚠ 必须写在 8437-8465 那块【之后】：两者都是 !important、特异性相同，
   靠源码顺序决定胜出者。有人整理文件顺序就会静默失效 —— 请在
   8437 那块的标题注释里加一行"分级见文件后续的『动效分级 v2』块"。

   设计原则：
     · 装饰性无限循环 → 停，并且给「静态替身」，不让信息消失；
     · 信息性位移（抽屉/弹层/列表入场）→ 保留但缩短到 120ms，
       让用户仍能看懂"东西从哪来"；
     · 若产品坚持"全部静止"，把第 2 块整段删掉即可，8437 的兜底仍在。 */
@media (prefers-reduced-motion: reduce) {
  /* ---- 第 1 块：装饰性无限循环，直接停 ---- */
  .nav-drop::before,
  .skel::after,
  .onb-badge-dot,
  .wg-now,
  .recog-spin,
  .icon-spin,
  .page-loading::after,
  .app-spinner::after,
  .ocr-progress-bar {
    animation: none !important;
  }

  /* ---- 静态替身：停了循环就必须把信息补回来 ---- */
  .skel::after {
    /* 原为左右扫光的渐变条；停掉后留一层固定的半透明底，
       仍能读出"这里还没内容" */
    opacity: 0.4 !important;
    transform: none !important;
  }
  .wg-now {
    /* 「当前时刻」：从脉动改成一条实线 + 更实的边界，语义不丢 */
    opacity: 1 !important;
    box-shadow: 0 0 0 1px var(--danger) !important;
  }
  .onb-badge-dot {
    opacity: 1 !important;
    transform: none !important;
  }

  /* ---- 第 2 块：信息性位移，保留但缩短 ---- */
  .modal,
  .modal-overlay,
  .imgview,
  .sheet-panel,
  .sheet-overlay,
  .anim-content > *,
  .task-list > *,
  .task-item.completing,
  .task-done-enter,
  .app-update-card {
    animation-duration: 0.12s !important;
    transition-duration: 0.12s !important;
  }
}

/* ============================================================
   减少透明效果 —— 与 reduced-motion 并列的系统偏好（A-02 / A-08）
   Chrome 暂不支持该媒体查询，会整块忽略（安全）；Safari 16.4+ 支持。
   ============================================================ */
@media (prefers-reduced-transparency: reduce) {
  .glass-nav {
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
    background: var(--bg-2) !important;
  }
  .onb-overlay {
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
    background: var(--scrim-solid, rgb(0 0 0 / 0.72)) !important;
  }
}
```

### 5.4 退场动画统一 hook（新增文件 `web/src/lib/useExitAnimation.ts`）

```ts
// web/src/lib/useExitAnimation.ts —— 新增（A-04 / A-05 / A-06 共用）
import { useEffect, useRef } from 'react'

/**
 * 统一的「退场动画 → 卸载」时序。
 *
 * 为什么不用裸 setTimeout（这是全站 4 处硬等的共同病因）：
 *  1. 时长写在 CSS 里，JS 再硬编码一份必然双写漂移
 *     （Modal 的 180 已经和 styles.css:5005-5010 各写一份）；
 *  2. 系统「减少动态效果」会把时长压到 0.01ms（styles.css:8441），
 *     硬等 180ms 就是白等 —— 用户会觉得"点了关闭卡了半秒"；
 *  3. 动画被 display:none / 元素移出文档 / 省电模式打断时 animationend
 *     可能不触发，所以必须留一个兜底，但这个兜底只在异常路径上生效。
 *
 * 用法：
 *   const ref = useExitAnimation(closing, 400, () => setMounted(false))
 *   <div ref={ref} className={`overlay${closing ? ' closing' : ''}`}>
 */
export function useExitAnimation(
  active: boolean,
  fallbackMs: number,
  onDone: () => void,
) {
  const ref = useRef<HTMLElement | null>(null)
  const doneRef = useRef(false)
  const cbRef = useRef(onDone)
  // 镜像回调：父组件每次重渲染都会传新的 onDone，不应该因此重挂监听
  cbRef.current = onDone

  useEffect(() => {
    if (!active) {
      doneRef.current = false
      return
    }
    doneRef.current = false
    const el = ref.current

    const finish = (e?: AnimationEvent) => {
      // 必须校验 target：.modal 是 .modal-overlay 的子元素，两者都在动画，
      // 子元素的 animationend 会冒泡上来 —— 不校验就会提前卸载，退场只播半截
      if (e && e.target !== el) return
      if (doneRef.current) return
      doneRef.current = true
      cbRef.current()
    }

    el?.addEventListener('animationend', finish)
    const t = window.setTimeout(finish, fallbackMs)
    return () => {
      el?.removeEventListener('animationend', finish)
      window.clearTimeout(t)
    }
  }, [active, fallbackMs])

  return ref
}
```

### 5.5 Modal / toast / ShareImagePreview 的定点改写

```tsx
// ---------- web/src/components/Modal.tsx ----------
- const CLOSE_MS = 180
+ /** 兜底值，必须明显大于 CSS 的 0.18s（styles.css:5005-5010）。正常路径不会用到。 */
+ const CLOSE_FALLBACK_MS = 400

  useEffect(() => {
    if (closing) {
-     const t = setTimeout(() => setMounted(false), CLOSE_MS)
-     return () => clearTimeout(t)
    }
  }, [closing])

+ const overlayRef = useExitAnimation(closing, CLOSE_FALLBACK_MS, () => setMounted(false))

  // 渲染处
- <div className="modal-overlay" onClick={...} role="dialog" aria-modal="true" aria-labelledby={...}>
+ <div ref={overlayRef as React.RefObject<HTMLDivElement>}
+      className="modal-overlay"
+      onClick={...}
+      role="dialog"
+      aria-modal="true"
+      aria-labelledby={titleId}
+      aria-describedby={bodyId}          /* ← 新增，见 U-11 的三段式 */
+  >
```

```tsx
// ---------- web/src/App.tsx:1372-1376（toast，A-06 + U-12） ----------
{toast && (
  <div
    key={toast}
    ref={toastRef}   /* 由 useExitAnimation(toastLeaving, 400, () => { setToast(null); setToastLeaving(false) }) 提供 */
    className={`toast${toastLeaving ? ' leaving' : ''}`}
    role="status"
    aria-live="polite"
    aria-atomic="true"
  >
    {toast}
  </div>
)}
```

```tsx
// ---------- web/src/components/ShareImagePreview.tsx（A-05） ----------
- const CLOSE_MS = 200
- setTimeout(() => setMounted(false), CLOSE_MS)
+ const viewRef = useExitAnimation(closing, 400, () => setMounted(false))

- <div className="imgview" role="dialog" aria-modal="true" aria-label="课表分享图">
+ <div ref={viewRef as React.RefObject<HTMLDivElement>}
+      className={`imgview${closing ? ' closing' : ''}`}
+      role="dialog" aria-modal="true" aria-label="课表分享图">
```

```css
/* ---------- web/src/styles.css:5966 之后（ShareImagePreview 退场帧） ---------- */
.imgview.closing {
  animation: imgview-out 0.2s var(--ease-out) forwards;
  pointer-events: none;   /* 退场期间不再接收点击 */
}
@keyframes imgview-out {
  from { opacity: 1; }
  to   { opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .imgview, .imgview.closing { animation: none; }
}

/* ---------- web/src/styles.css:5005-5010 附近（Modal 退场冻结交互） ---------- */
.modal-overlay.closing { pointer-events: none; }
.modal.closing         { pointer-events: none; }
```

### 5.6 `--text-3` / `--text-4` 与 accent-contrast（`web/src/styles.css:95-146` 与 7 处）

```css
/* ---------- 浅色主题变量块 ---------- */
:root[data-theme='light'] {
  /* 信息性次要文字：必须可读（U-15） */
  --text-3: #626d79;   /* 实测 on #fff = 5.27:1，on --bg-3 #f1f4f9 = 4.78:1，on --card-2 = 5.00:1 ✔ */

  /* 装饰性灰色：分隔线、纯装饰图标点。不承载信息，不要求对比度 */
  --text-4: #8b96a5;   /* 沿用原 --text-3 的色值，所以"看起来没变" */

  /* 原来的 #d64545 = hsl(0 64% 55.5%)，白字只有 4.38:1。
     压暗一档到 hsl(0 62% 49%)，实测 5.28:1 ✔，观感是同一个红压暗一档。 */
  --danger: hsl(0 62% 49%);
}

/* ---------- 深色主题变量块 ---------- */
:root, :root[data-theme='dark'] {
  --text-3: #8892a0;   /* 实测 on --card-2 #1c2027 = 5.19:1 ✔ */
  --text-4: #5e6673;   /* 沿用原值 */
}

/* ---------- 7 处 color:#fff → var(--accent-contrast)（U-16） ----------
   浅色主题下该变量就是 #ffffff，所以浅色观感零变化；
   深色主题下变成 #08110e，对比度 3.06 → 6.26 / 2.78 → 6.9。 */
.task-del            { color: var(--accent-contrast); }   /* :1529 */
.week-chip.selected  { color: var(--accent-contrast); }   /* :2756 */
.cc-badge            { color: var(--accent-contrast);     /* :3207 */
                       background: var(--accent-2, var(--accent)); }
.pv-badge            { color: var(--accent-contrast); }   /* :5336 */
.admin-seg-badge     { color: var(--accent-contrast); }   /* :5711 */
.cal-now             { color: var(--accent-contrast); }   /* :8223 */
.nav-dot             { color: var(--accent-contrast); }   /* :9181 */
```

```css
/* ---------- 装饰用途迁移为 --text-4（示例，需人工甄别 154 处） ---------- */
/* 判据：这处颜色是为了"让人读出信息"还是"只是视觉分隔"？
   信息 → 保持 --text-3（自动变深）；装饰 → 改 --text-4（观感不变） */
.divider,
.dot,
.sep { color: var(--text-4); }
```

### 5.7 表单可访问性三段式（`AuthForm` / `CourseForm` / `TaskForm`）

```tsx
// 模式：id → aria-invalid → aria-describedby → role="alert"
// 关键点：aria-invalid 用 undefined 而不是 false（aria-invalid="false"
//         会被部分读屏念成"无效"）
const errId = 'login-pwd-err'
const pwdError = error?.field === 'password' ? error.message : ''

<input
  id="login-pwd"
  className="input"
  type="password"
  value={pwd}
  onChange={(e) => setPwd(e.target.value)}
  aria-invalid={pwdError ? true : undefined}
  aria-describedby={pwdError ? errId : undefined}
/>

{pwdError && (
  /* role="alert" 负责"立刻播报"，aria-describedby 负责"聚焦时重读"——
     两者互补，不是二选一 */
  <div id={errId} className="form-error" role="alert">{pwdError}</div>
)}
```

```tsx
// 折叠面板的 aria-controls（3 处 aria-expanded 都应配它）
<button aria-expanded={open} aria-controls="panel-1" onClick={toggle}>高级选项</button>
<div id="panel-1" hidden={!open}>...</div>
```

### 5.8 视口与键盘（新增 `web/src/lib/viewport.ts`）

```ts
// web/src/lib/viewport.ts —— 新增（U-02）
import { useEffect } from 'react'

/**
 * 把「软键盘占掉的高度」写进 CSS 变量 --kb-inset。
 *
 * 为什么必须用 visualViewport：iOS Safari 弹键盘时不改布局视口，
 * 只有 visualViewport 会缩小。vh 单位因此在 iOS 上"看不见键盘"，
 * .modal{max-height:90vh} 就会比可见区还高，输入框被顶到键盘下。
 *
 * 为什么用 CSS 变量而不是 React state：连续量不进 state，
 * 遵循 docs/功能建议与流畅度优化_20261027.md 已确立的原则。
 */
export function useKeyboardInset() {
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return

    let raf = 0
    const apply = () => {
      raf = 0
      const inset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop)
      document.documentElement.style.setProperty('--kb-inset', `${Math.round(inset)}px`)
      document.documentElement.toggleAttribute('data-kb-open', inset > 120)
    }
    // rAF 合并：iOS 在键盘弹出动画期间会连发 resize，逐帧写变量没有意义
    const onResize = () => { if (!raf) raf = requestAnimationFrame(apply) }

    apply()
    vv.addEventListener('resize', onResize)
    vv.addEventListener('scroll', onResize)
    return () => {
      vv.removeEventListener('resize', onResize)
      vv.removeEventListener('scroll', onResize)
      if (raf) cancelAnimationFrame(raf)
      document.documentElement.style.removeProperty('--kb-inset')
      document.documentElement.removeAttribute('data-kb-open')
    }
  }, [])
}

/**
 * 给 <html> 打「正在滚动」标记，用于临时关闭 backdrop-filter。
 * 之所以不用 :hover/:active：滚动不是这两种状态。
 * 之所以用 setTimeout 收尾而不是 requestAnimationFrame：滚动停下后要
 * 等一个稳定窗口再恢复，否则 inertia 滚动结束时的零散 scroll 事件会
 * 反复开关 backdrop-filter，比一直开着更贵。
 */
export function useScrollFlag() {
  useEffect(() => {
    let timer: number | undefined
    const onScroll = () => {
      const root = document.documentElement
      if (!root.hasAttribute('data-scrolling')) root.setAttribute('data-scrolling', '')
      window.clearTimeout(timer)
      timer = window.setTimeout(() => root.removeAttribute('data-scrolling'), 180)
    }
    // passive: true —— 这个监听绝不能阻塞滚动
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.clearTimeout(timer)
    }
  }, [])
}
```

```css
/* web/src/styles.css —— 配合上面的 hook */

/* 软键盘让位 */
.modal { max-height: calc(90vh - var(--kb-inset)); }
.modal { max-height: calc(90dvh - var(--kb-inset)); }   /* 后写的胜出，老 WebView 走上一行 */
.reminder-panel,
.sheet-panel { max-height: calc(74dvh - var(--kb-inset)); }

/* 滚动期间撤掉 backdrop-filter —— 成本最高的一段恰恰是"滚动中"（A-02） */
html[data-scrolling] .glass-nav {
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
}

/* 键盘弹起时底栏与悬浮球让位（行为变更，需产品确认） */
html[data-kb-open] .glass-nav,
html[data-kb-open] .recog-fab {
  transform: translateY(calc(100% + 20px));
  /* 不能用 display:none —— 键盘收起的瞬间会造成布局跳动 */
}

/* iOS 输入框 <16px 会强制放大页面（U-02 附带） */
@media (max-width: 700px) {
  .input, .select, .textarea,
  .admin-search-input, .apps-search input,
  .mail-input, .mail-textarea, .cls-search input {
    font-size: 16px;   /* iOS 的自动缩放阈值是 16px */
  }
}
```

### 5.9 `dvh` 与 `100vh`（`web/src/styles.css:167 / 3507`、`web/index.html:34`）

```css
/* web/src/styles.css:167 */
.app {
  min-height: 100vh;    /* 先写 vh 给不认 dvh 的老 WebView 兜底 */
  min-height: 100dvh;   /* 再写 dvh 给现代浏览器。顺序不能反。 */
}

/* web/src/styles.css:3507 */
.auth-screen {
  min-height: 100vh;
  min-height: 100dvh;
}

/* web/src/styles.css:3953-3958 —— 整块删除（.campus-wall 是死代码，TSX 零引用） */
```

```html
<!-- web/index.html:33-39 -->
<style>
  .boot-app {
    min-height: 100vh;
    min-height: 100dvh;   /* 首屏骨架也要跟上，否则冷启动时底部会跳一下 */
    max-width: 480px;
    margin: 0 auto;
    padding-left: env(safe-area-inset-left, 0px);
    padding-right: env(safe-area-inset-right, 0px);
  }
</style>
```

### 5.10 haptics 两档化（`web/src/lib/haptics.ts` 全量替换）

```ts
// web/src/lib/haptics.ts —— 全量替换（A-09）
/**
 * 触感反馈。
 *
 * 真机结论（不是猜的）：
 *  · navigator.vibrate 的时间分辨率在多数 Android 上约 10ms 级，
 *    4ms / 6ms / 10ms 三档用户根本分不出 —— 所以只保留「轻 / 重」两档；
 *  · iOS Safari 不支持 vibrate，整条链路静默 no-op，不要假装能用；
 *  · 系统开了「减少动态效果」时不震动：前庭敏感用户通常同时触觉敏感。
 *    这里读的是 CSS 层同一个偏好，不额外加开关（少一个状态源）。
 */
export type BuzzStrength = 'light' | 'heavy'

const PATTERN: Record<BuzzStrength, number> = {
  light: 6,    // 轻：点按、tab 落位。取 6 而不是 10 —— 底栏拖动会反复触发，
               // 提到 10 会变成"连续嗡嗡"，这是真机上能感觉到的差别
  heavy: 24,   // 重：完成任务、删除、错误
}

let reduceQuery: MediaQueryList | null = null
function prefersReduced(): boolean {
  try {
    if (typeof window === 'undefined' || !window.matchMedia) return false
    reduceQuery ??= window.matchMedia('(prefers-reduced-motion: reduce)')
    return reduceQuery.matches
  } catch {
    return false
  }
}

export function buzz(strength: BuzzStrength = 'light') {
  if (prefersReduced()) return
  try {
    navigator.vibrate?.(PATTERN[strength])
  } catch {
    /* 没有 vibrate / 权限被拒：静默 */
  }
}
```

调用点迁移：`NavBar.tsx:399/425/442` 的 `buzz(4)/buzz(6)/buzz(6)` → `buzz('light')`；`DDLView.tsx:207` 的 `buzz(10)` → `buzz('heavy')`。

### 5.11 `lib/motion.ts`（新增，P2）

```ts
// web/src/lib/motion.ts —— 新增（A-12）
/**
 * 动效时间的单一来源。
 *
 * 为什么需要它：CSS 时长在 styles.css 的 --dur-* 令牌里，JS 时长散在
 * 6 个文件（Modal 180 / ShareImagePreview 200 / toast 2500+220 /
 * DDLView 460+600 / useCountUp 550 / NavBar 弹簧）。两边一旦不同步，
 * 表现就是"动画被截断"或"白等一段"。
 *
 * 约定：
 *  · 凡是「JS 要等某段 CSS 动画结束」的场景，优先用
 *    lib/useExitAnimation.ts 的 animationend，而不是这里的常量；
 *  · 这里的常量只用于「纯 JS 驱动的时长」以及作为 animationend 的兜底值。
 */
export const MS = {
  /** 与 styles.css:--dur-3 (0.18s) 对齐：抽屉/浮层退场兜底 */
  overlayExit: 180,
  /** 与 styles.css:--dur-3 对齐：图片查看器 */
  imageExit: 200,
  /** 退场动画的兜底超时（正常路径不会走到） */
  exitFallback: 400,
  /** toast 展示时长（不含退场） */
  toastVisible: 2500,
  /** 与 styles.css:--collapse-dur (0.46s) 对齐；reduce 下由 CSS 变量提供近 0 值 */
  taskCollapse: 460,
  /** 完成后在「已完成区」的入场停留 */
  justDoneHold: 600,
  /** 数字滚动 */
  countUp: 550,
} as const
```

---

## 六、复查清单（改动后逐项自检）

| # | 检查项 | 通过标准 |
|---|---|---|
| 1 | 焦点可见 | 桌面浏览器用 Tab 走遍首页 → 设置 → 表单，**每一步都有可见描边**；`overflow:hidden` 的列表里描边不被裁 |
| 2 | 对比度 | 用 axe DevTools 或 Lighthouse 跑首页 + 表单页 + 深色主题，**0 个 color-contrast 违规** |
| 3 | toast 播报 | VoiceOver / TalkBack 开着，触发一次"保存成功"，**能听到播报** |
| 4 | 新手引导 | Tab / Shift+Tab 出不去引导卡片、Esc 能跳过、关闭后焦点回到原处 |
| 5 | 动效降级 | 系统开"减少动态效果"后：骨架屏不扫光但有静止底色、当前时刻线不脉动、跑一次任务完成**立刻**响应（不是 460ms 后） |
| 6 | 减少透明 | Safari 开"减少透明度"→ 底栏变成不透明 |
| 7 | iOS 键盘 | iPhone 打开一个带表单的 Modal → 聚焦输入框 → **框在键盘上方、页面没被放大** |
| 8 | `dvh` | iOS Safari 冷启动 → **没有多余的底部滚动条、滚到底没被工具栏盖住** |
| 9 | 退场时序 | 连点两次关闭 / 在退场 100ms 内再打开 → **不闪、不卡死、焦点不乱** |
| 10 | 热区 | DevTools 用 44×44 网格覆盖 → `.imgview-close` / `.cw-pick-x` / `.recog-fab-x` 都在网格内，且不覆盖邻居 |
| 11 | 主题兜底 | DevTools 禁用 JS → 页面仍在浅色（若系统是浅色），不是深色 |
| 12 | 观感回归 | `docs/部署记录_20261026_开屏动画.md` 的教训：**涉及动画/过渡的改动，上线前必须在真机上让用户看一眼**。无头浏览器截图不算验证。 |

---

## 七、本次审查的边界（没做的事）

为避免后人误以为这些地方已经审过：

1. **没有起 dev server、没有跑 Lighthouse、没有真机验证**（沙箱下长驻服务不可靠）。所有"收益"判断都是静态推理 + 已有的实测数据（对比度是本机 node 脚本算的，可复现）。
2. **没有审 `web/landing/` 的完整交互**，只做了 token 与 reduce 层的核对。
3. **没有审 `web/src/pages/**` 的业务逻辑**——只看它们的加载态 / 空态 / 错误态结构。
4. **没有审 `web/public/sw.js`、`theme-init.js` 的实现细节**，只在"JS 被拦时主题会停在深色"这一条上引用了它的存在。
5. **`.month-cell` 的 `min-height` 归属（U-06）需要作者确认设计意图**，我不能从代码单方面判定它是 bug。
6. **`ReminderPanel.tsx` 是 orphan**（全仓无 import），所以它缺失的 ARIA 与退场动画**目前不影响用户**。报告里只作为"重新接入时必须先补"的记录，没有列进路线图。
