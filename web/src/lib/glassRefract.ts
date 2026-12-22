/**
 * Chromium 专属的「真折射」增强 —— **默认关闭的实验特性**。
 *
 * 背景：iOS 26 的液态玻璃会让背景在边缘真实弯折。纯 CSS 的 backdrop-filter
 * 只能模糊与着色，弯不了光线；要真弯折，只有两条路 —— WebGL2 重绘，或者
 * 用 SVG 的 feDisplacementMap 驱动 backdrop-filter。
 *
 * 本模块走第二条，但有三个硬约束，所以**只做成可选增强**：
 *
 *  1. **只有 Chromium 能渲染。** Safari 会接受 `backdrop-filter: url(#f)` 这条
 *     语法却什么都不画（WebKit bug 245510，2022-09 至今未修）；Firefox 只认
 *     GPU 可画的滤镜，feImage + feDisplacementMap 属于非 GPU 加速，静默失效。
 *     失效后果不是"退化成模糊"，而是玻璃直接变成一块裸的半透明。
 *
 *  2. **`@supports` 检测不出来。** 上面三个引擎都报告"支持这条属性"，
 *     因为解析器接受它，只有渲染器知道画不出来。所以必须运行时判内核，
 *     判据是 `navigator.userAgentData.brands`（Chromium 独有 API）。
 *
 *  3. **代价比模糊贵一个数量级。** 模糊是 GPU 高度优化过的一次采样；
 *     位移贴图是"每个像素按图推拉"，滚动时整片重算。所以只在底栏
 *     （面积小、常驻、视觉权重最高）启用，卡片与列表一律不碰。
 *
 * 默认不开启。开启方式（二选一，都是显式的，不会误触发）：
 *   - 地址栏加 `?refract=1`
 *   - 控制台执行 `localStorage.setItem('bjtu-glass-refract','1')` 后刷新
 * 关闭：`localStorage.removeItem('bjtu-glass-refract')` 或 `?refract=0`。
 */

const STORAGE_KEY = 'bjtu-glass-refract'
const FILTER_ID = 'lg-refract'
const SVG_ID = 'lg-refract-svg'

/** 位移图在边缘多少像素内生效（底栏高 64，12 已经能覆盖上下两条边） */
const BEZEL = 12
/** 位移强度（0–127）。太大会让边缘的字被"吸"得变形，20 是底栏上的安全值 */
const STRENGTH = 96
/** feDisplacementMap 的 scale（像素）。最终位移 ≈ (通道值-128)/255 × scale */
const SCALE = 18

/** 是否被显式开启。URL 参数优先于 localStorage，便于临时调试 */
export function isRefractEnabled(): boolean {
  try {
    const q = new URLSearchParams(window.location.search).get('refract')
    if (q === '0') return false
    if (q === '1') return true
    return localStorage.getItem(STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

/**
 * 运行时内核检测。
 *
 * 为什么不用 `@supports (backdrop-filter: url(#f))`：
 * Safari / Firefox 对这条语法同样报告支持（解析器接受），但渲染时丢弃滤镜。
 * 用它做判据会得到"支持但没效果"的最坏结果。
 */
export function canRefractBackdrop(): boolean {
  const ua = navigator as Navigator & {
    userAgentData?: { brands?: { brand: string; version: string }[] }
  }
  const brands = ua.userAgentData?.brands
  if (!brands || brands.length === 0) return false
  // Chromium 内核的 brand 会带 "Chromium"；Edge/Opera/Brave 也都带这一项
  return brands.some((b) => b.brand === 'Chromium' || b.brand === 'Google Chrome')
}

/**
 * 生成折射位移图。
 *
 * R 通道编码 x 位移、G 通道编码 y 位移，128 = 不位移。
 * 位移方向指向元素中心 —— 这模拟的是"凸透镜边缘把背景向内压缩"，
 * 也是 iOS 玻璃看起来"有厚度"的原因。
 *
 * 只在挂载与尺寸变化时调用，**绝不每帧重算**：逐像素循环 2.7 万次约 6–10ms，
 * 放进滚动回调就是灾难。
 */
function buildDisplacementMap(w: number, h: number): string {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  if (!ctx) return ''

  const img = ctx.createImageData(w, h)
  const data = img.data
  const cx = w / 2
  const cy = h / 2

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // 到四条边的最小距离 → 只在边缘 BEZEL 宽度内产生位移
      const edge = Math.min(x, y, w - 1 - x, h - 1 - y)
      const t = Math.max(0, 1 - edge / BEZEL)
      // 二次曲线：中心 0、最外圈 1，模拟透镜剖面的曲率变化
      const push = t * t * STRENGTH

      const dx = cx - x
      const dy = cy - y
      const len = Math.hypot(dx, dy) || 1
      const i = (y * w + x) * 4
      // Uint8ClampedArray 自动 clamp，128+push 最大 224，不会溢出
      data[i] = 128 + (dx / len) * push
      data[i + 1] = 128 + (dy / len) * push
      data[i + 2] = 0
      data[i + 3] = 255
    }
  }

  ctx.putImageData(img, 0, 0)
  return canvas.toDataURL()
}

/** 把 filter 注入页面。已存在则原地更新 href（避免反复创建 SVG 节点） */
function ensureFilter(mapUrl: string, w: number, h: number): void {
  let svg = document.getElementById(SVG_ID) as SVGSVGElement | null
  if (!svg) {
    svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.id = SVG_ID
    svg.setAttribute('width', '0')
    svg.setAttribute('height', '0')
    svg.setAttribute('aria-hidden', 'true')
    svg.style.position = 'absolute'
    svg.style.pointerEvents = 'none'
    document.body.appendChild(svg)
  }
  svg.innerHTML =
    `<filter id="${FILTER_ID}" x="0" y="0" width="${w}" height="${h}"` +
    ` filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">` +
    `<feImage href="${mapUrl}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>` +
    `<feDisplacementMap in="SourceGraphic" in2="map" scale="${SCALE}"` +
    ` xChannelSelector="R" yChannelSelector="G"/>` +
    `</filter>`
}

/** 给一个元素装上折射，返回清理函数 */
function attach(el: HTMLElement): () => void {
  const root = document.documentElement
  let timer: ReturnType<typeof setTimeout> | null = null

  const rebuild = () => {
    // 尺寸为 0 时不生成（元素还没布局，或正处于 display:none 的分支）
    const w = el.offsetWidth
    const h = el.offsetHeight
    if (w < 8 || h < 8) return
    try {
      const url = buildDisplacementMap(w, h)
      if (!url) return
      ensureFilter(url, w, h)
      root.setAttribute('data-refract', '1')
    } catch {
      /* 任何一步失败都静默放弃：这是可选增强，绝不能影响底栏本身 */
      root.removeAttribute('data-refract')
    }
  }

  // 首帧之后再生：生成位移图是同步的逐像素循环，放在挂载当帧会顶掉首屏动画
  const boot = setTimeout(rebuild, 300)

  // 尺寸变化才重建，且防抖 —— 横竖屏切换、窗口拖动都会触发
  let ro: ResizeObserver | null = null
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(() => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(rebuild, 220)
    })
    ro.observe(el)
  }

  return () => {
    clearTimeout(boot)
    if (timer) clearTimeout(timer)
    ro?.disconnect()
    root.removeAttribute('data-refract')
    document.getElementById(SVG_ID)?.remove()
  }
}

/**
 * 挂载入口。元素可能还没渲染（底栏在 App 首帧之后才挂），所以带有限次重试。
 * 返回清理函数，交给调用方的 useEffect。
 */
export function mountGlassRefract(): () => void {
  if (!isRefractEnabled() || !canRefractBackdrop()) return () => {}

  let disposed = false
  let cleanup: (() => void) | null = null

  const tryMount = (attempt: number) => {
    if (disposed) return
    const nav = document.querySelector<HTMLElement>('.glass-nav')
    if (!nav) {
      // 20 次 × 150ms = 3s，足够覆盖首屏加载；超时就放弃，不做无限轮询
      if (attempt < 20) setTimeout(() => tryMount(attempt + 1), 150)
      return
    }
    cleanup = attach(nav)
  }

  tryMount(0)

  return () => {
    disposed = true
    cleanup?.()
  }
}
