---

## 四、动画优化

> **先纠正一个前提。** 本报告最初的派单假设是「全仓几乎没有 `prefers-reduced-motion`」——**该假设不成立，已在下方撤回**。实测：全局兜底 + 7 处专项覆盖早已存在（`web/src/styles.css:8437-8465`、`:4570`、`:9212`、`:9440`、`:9676`、`:9993`，`web/src/landing/landing.css:2384-2445`，`web/src/components/NavBar.tsx:62-70` 与 `:296-303`，`web/src/lib/useCountUp.ts:16-20`，`web/index.html` 内联骨架）。同理「曲线不统一」也不成立——`cubic-bezier(` 全文件只出现 2 次，就是令牌本身（`web/src/styles.css:127-130`）；「`will-change` 滥用」不成立——全文件 7 处命中里只有 1 处是真实声明（`web/src/styles.css:4448`），其余 6 处是解释「为什么删掉」的注释。
>
> **所以本节不提「要加 reduced-motion」「要统一缓动」**——那两件已经做完，重提反而是噪声。真正的问题集中在**三处「局部做对了、但没横向铺开」**：卸载时序（4 处 `setTimeout` 硬等）、常驻合成开销（1 处）、降级分级（只有一刀切）。

### 4.1 现有动效体系盘点

| 维度 | 现状 | 位置 | 评价 |
|---|---|---|---|
| 缓动曲线 | 2 条：`--ease-out: cubic-bezier(0.22, 1, 0.36, 1)`、`--ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1)` | `web/src/styles.css:127-130` | **已统一**，且有注释说明「颜色/边框类短过渡沿用 `ease` 关键字不做统一，改动只是徒增 diff」——这是有意决策，本报告不推翻 |
| 时长 | **无令牌**，24 个档位硬编码：`0.15s×40`、`0.18s×12`、`0.2s×11`、`0.22s×11`、`0.16s×11`、`0.12s×6`、`0.25s×5`…… | 全文件 | **缺令牌**（A-11）。注意 `web/src/styles.css:126` 明确写「时长刻意不统一」——本报告认同「不同用途不同时长」，反对的是**同一用途出现三个近似值**（`0.15/0.16/0.18` 共 63 处） |
| `will-change` | 7 处命中，**只有 1 处真实声明**（`.ocr-progress-bar`，`web/src/styles.css:4448`），其余是解释「为什么删掉」的注释（`:559-562`、`:587-594`、`:7138`）；JS 侧 `NavBar.tsx:309-310` 运动期写、`:286-287` 停下即清 | — | **教科书做法**，不要动 |
| 降级 | `!important` 全站 14 处，**全部集中在 reduce 块里** | — | 好性质：降级层是「最后一道闸」，没被业务样式污染，改动时必须保住 |
| 动效实现路线 | 纯 CSS className 状态机（多数）/ rAF 弹簧积分（NavBar）/ 手势期直写 style（SwipeRow）/ CSS 变量驱动连续量（`--near`、`--drop-scale`）/ rAF 数字滚动（useCountUp） | — | **健康，本轮不需要架构级重构** |
| landing 令牌 | 独立一套：`--lp-ease`、`--lp-dur: 0.5s`、`--lp-dur-fast: 0.25s` | `web/src/landing/landing.css:100-105` | **反而比主站多一层时长令牌**，两边不共享（A-13） |

**一个值得记的观察**：landing 侧令牌比主站完整。这说明令牌体系不是「没人想到」，而是「先做了落地页、主站没回填」。

### 4.2 动画问题清单（13 条，无 P0）

| 编号 | 分组 | 位置 | 一句话 | 优先级 |
|---|---|---|---|---|
| A-01 | 性能 | `web/src/styles.css:5080, 6467, 9672, 9884` | 4 处 `transition: width`（布局属性）；改 `scaleX` **有圆角变形代价**，仅实测掉帧时采用 | P2 |
| A-02 | 性能 | `web/src/styles.css:339-340` | `.glass-nav` **常驻** `backdrop-filter: blur(14px) saturate(1.5)`，与 `:184-188` 删 topbar backdrop-filter 的先例标准不符 | P1 |
| A-03 | 性能 | `web/src/styles.css:586, 621, 677, 636-637` | 水珠 `dropMorph` 动 `border-radius`（不可合成）+ 拖拽期两处 `filter: blur()` | P2（**建议不动**） |
| A-04 | 时序 | `web/src/components/Modal.tsx:14, 43-56` + `web/src/styles.css:5005-5010` | 退场靠 `setTimeout(180)`，与 CSS 的 `0.18s` **双写**，不是 `animationend` | P1 |
| A-05 | 时序 | `web/src/components/ShareImagePreview.tsx:36, 48` + `web/src/styles.css:5949-5966` | **根本没有退场 keyframes**，`setTimeout(200)` 是纯白等 | P1 |
| A-06 | 时序 | `web/src/App.tsx:265-281` + `web/src/styles.css:5025-5030` | toast 用 `2500 + 220`ms 硬等 0.2s 动画，**余量只有 20ms** | P1 |
| A-07 | 时序 | `web/src/pages/DDLView.tsx:206-222` + `web/src/styles.css:1628` | 完成任务 `setTimeout(460)` 对齐 0.46s 动画；**reduce 用户也白等 460ms** | P1 |
| A-08 | 无障碍 | `web/src/styles.css:8437-8465` | 降级只有「一刀切」一档，缺「装饰停 / 信息留」分级；`prefers-reduced-transparency` 完全未处理 | P1 |
| A-09 | 无障碍 | `web/src/lib/haptics.ts:5-13` + `NavBar.tsx:399/425/442` | `buzz()` 单档不读 reduce 偏好，reduce 用户仍被马达震 | P1 |
| A-10 | 无障碍 | `web/src/components/Modal.tsx:43-56` | 退场 180ms 期间焦点已还原，但遮罩仍在 → 读屏读到背后内容 | P1 |
| A-11 | 一致性 | 全文件 | 24 个时长档位无令牌，`0.15/0.16/0.18` 三档混用 63 处 | P1 |
| A-12 | 一致性 | `Modal.tsx:14`、`App.tsx:265-281`、`DDLView.tsx:222`、`useCountUp.ts`、`NavBar.tsx` | React 侧无统一 motion 常量，6 处时长各自硬编码 | P2 |
| A-13 | 一致性 | `web/src/landing/landing.css:100-105` | landing 有 `--lp-dur`，主站没有，两边曲线同源但不共享 | P2 |

### 4.3 展开：四条硬等（A-04 ~ A-07）——同一个病因

这四条是**同一个 bug 的四个实例**：CSS 里写了动画时长，JS 里再硬编码一份，用 `setTimeout` 等它。

| 位置 | CSS 时长 | JS 硬等 | 余量 | 失效表现 |
|---|---|---|---|---|
| `Modal.tsx:14` | `overlayOut 0.18s` / `sheetDown 0.18s`（`styles.css:5005-5010`） | `CLOSE_MS = 180` | **0ms** | 时长改一处忘另一处 → 动画被截断或白等 |
| `ShareImagePreview.tsx:36` | **无退场 keyframes** | `setTimeout(200)` | 200ms 全白等 | 关图必卡 200ms |
| `App.tsx:265-281` | `toastOut 0.2s`（`styles.css:5028`） | `2500 + 220` | **20ms** | 设备掉帧就截断 |
| `DDLView.tsx:206-222` | `taskCollapse 0.46s`（`styles.css:1631`） | `setTimeout(460)` | **0ms** | reduce 下 CSS 被压到 0.01ms，JS 仍等 460ms |

**四个共同的次生问题**：`prefers-reduced-motion` 会把 `animation-duration` 压到 `0.01ms`（`styles.css:8441`），但 `setTimeout` 不受影响——**开了「减少动态效果」的用户反而要多等 200/460ms 的白屏**。这是「无障碍改动只做了 CSS 一半」的典型后果。

**A-04 展开**：`Modal.tsx` 的退场是 `closing` state + `setTimeout(setMounted(false))`：

```tsx
// web/src/components/Modal.tsx:14
const CLOSE_MS = 180
// :43-56
useEffect(() => {
  if (!closing) return
  const t = setTimeout(() => setMounted(false), CLOSE_MS)
  return () => clearTimeout(t)
}, [closing])
```

而 `styles.css:5005-5010` 里 `.closing` 挂的是 `overlayOut 0.18s` / `sheetDown 0.18s`。**两个 180ms 是同一件事的两份声明**，没有任何机制保证它们相等。

**修法（四条共用一个 hook）**：

```ts
// 新增 web/src/lib/useExitAnimation.ts
import { useEffect, useRef } from 'react'

/**
 * 统一的「退场动画 → 卸载」时序。
 *
 * 为什么不用裸 setTimeout（这是全站 4 处硬等的共同病因）：
 *  1. 时长写在 CSS 里，JS 再硬编码一份必然双写漂移（Modal 的 180 已经和
 *     styles.css:5005-5010 各写一份，ShareImagePreview 更是根本没有 CSS 动画）；
 *  2. 系统「减少动态效果」会把时长压到 0.01ms（styles.css:8441），硬等 180ms
 *     就是白等 —— 用户会觉得「点了关闭卡了半秒」；
 *  3. 动画被 display:none / 元素移出文档 / 省电模式打断时 animationend 可能
 *     不触发，所以必须留一个兜底，但这个兜底只在异常路径上生效。
 */
export function useExitAnimation(active: boolean, fallbackMs: number, onDone: () => void) {
  const ref = useRef<HTMLElement | null>(null)
  const doneRef = useRef(false)
  const cbRef = useRef(onDone)
  // 镜像回调：父组件每次重渲染都会传新的 onDone，不应该因此重挂监听
  cbRef.current = onDone

  useEffect(() => {
    doneRef.current = false
    if (!active) return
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

- <div className="modal-overlay" onClick={...} role="dialog" aria-modal="true" aria-labelledby={...}>
+ <div ref={overlayRef as React.RefObject<HTMLDivElement>}
+      className="modal-overlay"
+      onClick={...}
+      role="dialog"
+      aria-modal="true"
+      aria-labelledby={titleId}
+      aria-describedby={bodyId}          /* ← 新增，见 5.7 的三段式 */
+  >
```

**A-05 展开（这一条含行为变更，需单独确认）**：`ShareImagePreview` 的 `setTimeout(200)` **不是**在等动画——`styles.css:5949-5966` 里压根没有 `.imgview.closing` 的 keyframes。这是纯粹的白等 200ms。

> ⚠️ **含行为变更，需产品确认**：给它补一个淡出动画会让「关闭分享图」从「瞬切」变成「0.2s 淡出」，用户可感知。若要保持行为完全不变，替代方案是**直接移除那段 `setTimeout`，改为同步卸载**（视觉上等于现在的「瞬切」，但省掉 200ms 的卡顿）。两种改法任选其一，报告不替你决定。

```tsx
// ---------- web/src/components/ShareImagePreview.tsx ----------
- const CLOSE_MS = 200
- setTimeout(() => setMounted(false), CLOSE_MS)
+ const viewRef = useExitAnimation(closing, 400, () => setMounted(false))

- <div className="imgview" role="dialog" aria-modal="true" aria-label="课表分享图">
+ <div ref={viewRef as React.RefObject<HTMLDivElement>}
+      className={`imgview${closing ? ' closing' : ''}`}
+      role="dialog" aria-modal="true" aria-label="课表分享图">
```

```css
/* web/src/styles.css:5966 之后 —— 补上原本不存在的退场帧 */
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
```

**A-06 / A-07 同上**，只换位置：toast 的 `App.tsx:265-281` 把 `2500 + 220` 改成「`2500` 展示 → `setLeaving(true)` → hook 的 `animationend` 触发卸载」；`DDLView.tsx:206-222` 把 `setTimeout(460)` 改成从 CSS 变量读时长（`--collapse-dur`，见 4.4），reduce 下该变量为 `0.01ms`，直接响应。

**A-10（与 A-04 配套）**：退场期间焦点已还原到触发按钮，但遮罩还盖着页面。读屏会把背后内容当成可交互。修法两行：

```css
/* web/src/styles.css:5005-5010 附近 */
.modal-overlay.closing { pointer-events: none; }
.modal.closing         { pointer-events: none; }
```

```tsx
/* Modal.tsx —— 退场期间给容器加 aria-hidden，读屏就不会进去读 */
<div className="modal-overlay" aria-hidden={closing || undefined} ...>
```

### 4.4 展开：A-02（唯一一条常驻合成开销）

**位置**：`web/src/styles.css:339-340`

```css
.glass-nav {
  backdrop-filter: blur(14px) saturate(1.5);
  -webkit-backdrop-filter: blur(14px) saturate(1.5);
}
```

**为什么这条该改**：同一文件 `:184-188` 有一段**先例注释**，记录 `.topbar` 的 `backdrop-filter: blur(10px)` 被删除的理由——「背景不透明看不见 + 常驻合成图层 + 内容从其下方滚过时反复重算背景 → 纯开销零收益」。`.glass-nav` 是完全相同的情形：它是**常驻**（不是打开时才出现），且页面上**所有滚动内容都从它下方经过**（`styles.css:356` 的 `.content` 底部 padding 是 `calc(96px + var(--safe-bottom))`，说明内容会滚到底栏底下）。同一判断标准应该套用它。

**成本在哪**：`backdrop-filter` 要求 GPU 每一帧把底栏背后的区域重新采样 + 模糊 + 合成，面积约「屏宽 × 96px」。在 Android 中低端机（本项目的主要运行环境是 WebView 壳）上这是最常见的滚动掉帧来源。

**修法（三档降级，全部零观感变更 except 第一档）**：

```css
/* web/src/styles.css:340 之后 —— 滚动期间撤掉 backdrop-filter */

/* 成本最高的一段恰恰是「滚动中」：内容从底栏下方经过时每帧都要重算背景。
   静止时保留毛玻璃（那是设计语言的一部分），滚动时切回半透明纯色 —— 
   两者视觉差异在运动模糊下几乎不可见，但省掉每帧的全区域重采样。 */
html[data-scrolling] .glass-nav {
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  background: var(--nav-bg);
}
```

```ts
// 新增 web/src/lib/viewport.ts —— 配合上面的 CSS
import { useEffect } from 'react'

/**
 * 给 <html> 打「正在滚动」标记，用于临时关闭 backdrop-filter。
 * 之所以不用 :hover/:active：滚动不是这两种状态。
 * 之所以用 setTimeout 收尾而不是 requestAnimationFrame：滚动停下后要等一个
 * 稳定窗口再恢复，否则 inertia 滚动结束时的零散 scroll 事件会反复开关
 * backdrop-filter，比一直开着更贵。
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
/* 系统偏好「减少透明度」时直接不透明（Safari 16.4+ 支持；Chrome 会整块忽略，安全） */
@media (prefers-reduced-transparency: reduce) {
  .glass-nav {
    backdrop-filter: none !important;
    -webkit-backdrop-filter: none !important;
    background: var(--bg-2) !important;
  }
}
```

挂载点：`web/src/App.tsx` 的根组件（与 `useNowMinute()` 等并列）加一行 `useScrollFlag()`。

### 4.5 展开：A-08（降级只有一刀切）

**位置**：`web/src/styles.css:8437-8465`

现状是一刀切：

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: .01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: .01ms !important;
    animation-delay: 0s !important;
    transition-delay: 0s !important;
    scroll-behavior: auto !important;
  }
  .ocr-progress-bar { animation: none !important; transform: translateX(75%) !important; }
}
```

**这一刀切本身是对的**（清 `animation-delay` 那条尤其正确——块的注释解释了为什么 `.anim-content` 的 `nth-child` 错峰如果不一并清掉，每页前十个卡片会先空白最长 0.62s 再齐刷刷出现）。**缺的是第二档**：

1. **装饰性无限循环**（骨架扫光、脉动、旋转）→ 应该**停**，并且给一个静态替身，不让信息消失。现在是被压到 0.01ms 后**瞬间跳到最后一帧**，效果是「骨架屏没有扫光但也没有任何提示」——`.skel::after` 的渐变条停在终点位置，反而比不动更奇怪。
2. **信息性位移**（抽屉、弹层、列表入场）→ 应该**保留但缩短**到约 120ms，让用户仍能看懂「东西从哪来」。现在是瞬间出现，对减少动态效果的用户来说其实更迷失。
3. **`prefers-reduced-transparency`** 完全未处理（见 4.4）。
4. **`forced-colors: active`**（Windows 高对比模式）完全未处理。

**修法**：

```css
/* web/src/styles.css:8465 之后 —— 动效分级 v2

   ⚠ 必须写在 8437-8465 那块【之后】：两者都是 !important、特异性相同，
   靠源码顺序决定胜出者。有人整理文件顺序就会静默失效 —— 请在 8437 那块
   的标题注释里加一行「分级见文件后续的『动效分级 v2』块」。

   ⚠ 同时也说明了一件已被记录但没被遵守的事：8437 那块的注释声称「刻意放在
   文件最末尾」，但文件总长 10556 行，它后面还有约 2100 行组件样式
   （含 :9212 / :9440 / :9676 / :9993 四处专项 reduce 块）。这条注释与事实
   不符，建议连同本次改动一起订正，否则下一个人按注释行事会把它挪到更前面。 */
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
    /* 原为左右扫光的渐变条；停掉后留一层固定的半透明底，仍能读出「这里还没内容」 */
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
  .modal, .modal-overlay, .imgview, .sheet-panel, .sheet-overlay,
  .anim-content > *, .task-list > *, .task-item.completing,
  .task-done-enter, .app-update-card {
    animation-duration: 0.12s !important;
    transition-duration: 0.12s !important;
  }
}

@media (forced-colors: active) {
  /* Windows 高对比模式：系统会用 Highlight 色覆盖一切，别跟它抢 */
  :where(a, button, [role='button'], [tabindex]:not([tabindex='-1'])):focus-visible {
    outline: 3px solid Highlight;
    outline-offset: 2px;
  }
}
```

### 4.6 展开：A-09（haptics 不读 reduce）

**位置**：`web/src/lib/haptics.ts:5-13` + 调用点 `NavBar.tsx:399/425/442`、`DDLView.tsx:207`

现状 `buzz()` 是单档、无偏好判断。reduce-motion 用户（前庭敏感）通常也触觉敏感。

```ts
// web/src/lib/haptics.ts —— 全量替换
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
  light: 6,    // 点按、tab 落位。取 6 而不是 10 —— 底栏拖动会反复触发
  heavy: 24,   // 完成任务、删除、错误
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

### 4.7 展开：A-11 / A-12 / A-13（令牌收敛）

**A-11**：24 个时长档位、无令牌。**注意不要理解成「全站统一成一个时长」**——`web/src/styles.css:126` 的决策（按钮反馈 0.15s 与页面入场 0.42s 本来就该不同）是对的。要收敛的是**同一用途的近似值**：`0.15s×40 / 0.16s×11 / 0.18s×12` 共 63 处，在 60fps 下分别是 9 / 9.6 / 10.8 帧，同一类按钮反馈在不同页面收尾节奏不同——用户说不清哪里不对，只觉得「手感不一致」。

```css
/* web/src/styles.css:130 之后 —— 紧挨着已有的曲线令牌，保持「动效令牌」这一块完整 */
:root {
  /* 取值原则：每档取「该用途里出现次数最多的那个已有值」，所以替换后
     绝大多数元素的时长字面量完全不变，只有零散的那几个被拉到同一档。 */
  --dur-1: 0.12s;   /* 点按反馈（:active / press）—— 原 0.1 / 0.12 */
  --dur-2: 0.15s;   /* 颜色、边框、小位移 —— 原 0.14 / 0.15 / 0.16 */
  --dur-3: 0.18s;   /* 抽屉、浮层、滑动吸附 —— 原 0.18 / 0.2 */
  --dur-4: 0.25s;   /* 卡片、进度条 —— 原 0.22 / 0.25 */
  --dur-5: 0.42s;   /* 页面与列表入场 —— 原 0.35 / 0.42 / 0.46 */

  /* 一组专有时长：不该塞进上面五档，因为改它们会改变特定动作的手感 */
  --collapse-dur: 0.46s;   /* DDL 完成任务的「划掉→收起」，见 A-07 */
  --spring-tag: 0.34s;     /* 底栏标签的位移+字距，带回弹，见 styles.css:490 */

  --radius-md: 16px;       /* 原来被使用但未定义，见 U-17 */

  /* 底栏几何：让位距离由这两项算出，不再出现第二个 96px（U-04） */
  --nav-h: 56px;           /* ← 实施前必须量一次 .glass-nav 的实际高度 */
  --nav-gap: 10px;         /* 与 styles.css:327 的 10px 同源 */
  --nav-clearance: calc(var(--nav-h) + var(--nav-gap) + 30px);   /* = 96px，与现值一致 */

  /* 层级令牌：数值直接沿用现有值，只做「命名 + 排序」，不改变任何现有叠放关系（U-03）。
     注意 --z-sheet(90) < --z-modal(100) 保持原顺序，因为不能确定
     「确认框盖抽屉」是不是刻意的设计。 */
  --z-topbar: 20;
  --z-nav: 30;
  --z-fab: 40;
  --z-update-card: 80;
  --z-sheet: 90;
  --z-modal: 100;
  --z-toast: 200;
  --z-onboarding: 1000;
  --z-imageview: 1200;

  --kb-inset: 0px;         /* 软键盘占位高度，由 JS 写（U-02） */
}
```

**A-12**：JS 侧时长散在 6 个文件（Modal 180 / ShareImagePreview 200 / toast 2500+220 / DDLView 460+600 / useCountUp 550 / NavBar 弹簧）。修完 A-04~A-07 后，大部分会消失；剩下的集中到：

```ts
// 新增 web/src/lib/motion.ts
/**
 * 动效时间的单一来源。
 *
 * 约定：
 *  · 凡是「JS 要等某段 CSS 动画结束」的场景，优先用
 *    lib/useExitAnimation.ts 的 animationend，而不是这里的常量；
 *  · 这里的常量只用于「纯 JS 驱动的时长」以及作为 animationend 的兜底值。
 */
export const MS = {
  exitFallback: 400,   /* 退场动画的兜底超时（正常路径不会走到） */
  toastVisible: 2500,  /* toast 展示时长（不含退场） */
  taskCollapse: 460,   /* 与 --collapse-dur 对齐；reduce 下由 CSS 变量提供近 0 值 */
  justDoneHold: 600,   /* 完成后在「已完成区」的入场停留 */
  countUp: 550,        /* 数字滚动 */
} as const
```

**A-13**：landing 有 `--lp-dur` / `--lp-dur-fast`，主站没有，两边曲线同源但不共享。P2，下次改 landing 时互指即可，不必现在动。

### 4.8 明确「不建议做」的清单（避免后人重复讨论）

| 建议 | 为什么不建议 |
|---|---|
| 给 `dropMorph` 加 `will-change` | `border-radius` 不可合成，加了只占显存不减少重绘（`web/src/styles.css:587-594` 已论证） |
| 统一所有时长成一个值 | 按钮反馈 0.15s 和页面入场 0.42s 本来就该不同（`web/src/styles.css:126` 的决策是对的） |
| 统一所有过渡曲线（含颜色类） | 同上，`web/src/styles.css:124-125` 明确写了「改动只是徒增 diff」 |
| 重做开屏动画 | 已上线后回退并彻底删除（`docs/部署记录_20261026_开屏动画.md`），教训是「自动化检查全绿 ≠ 真机可用」 |
| 把 reduced-motion 从「一刀切」改成「全静」 | 现有的 `0.01ms` 兜底已经够用，缺的是**分级**不是更彻底 |
| 给底栏加常驻 `will-change: transform` | `NavBar.tsx:286-288 / 309-310` 已经在运动期动态写、停下即清，改成常驻反而更差 |
| A-01 的 `transition: width` → `scaleX` | 4 处进度条的 `border-radius` 会随 `scaleX` 横向压扁，视觉上明显。**仅当真机实测到掉帧时**才考虑，且要接受圆角变形 |
| A-03 的水珠 `filter: blur()` → 径向渐变 | `web/src/landing/landing.css:220` 的注释已给出同款判断（大半径 `radial-gradient` 比 `filter: blur()` 便宜得多），但那会改变光晕的软硬程度，属视觉变更。**仅当真机实测掉帧且设计接受时** |

<!--SECTION-5-UI-->
