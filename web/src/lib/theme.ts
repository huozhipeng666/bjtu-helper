/**
 * 主题：浅色 / 深色 / 跟随系统
 *
 * 两套机制配合：
 *  1. localStorage —— 首屏即可生效（index.html 内联脚本会先读它），不依赖网络；
 *  2. 服务端 users.theme —— 换设备/清缓存后仍保留偏好，登录后由 App 拉取并回写本地。
 *
 * 「跟随系统」不是静态值：系统会随时切换，所以要监听 prefers-color-scheme 变化并重新落地。
 */
import type { ResolvedTheme, SkinMode, ThemeMode } from '../types'

export const THEME_KEY = 'bjtu-theme'

const THEME_META: Record<ResolvedTheme, string> = {
  light: '#ffffff',
  dark: '#0e1013'
}

export function isThemeMode(v: unknown): v is ThemeMode {
  return v === 'light' || v === 'dark' || v === 'system'
}

export function readStoredTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY)
    return isThemeMode(v) ? v : 'dark'
  } catch {
    return 'dark'
  }
}

export function storeTheme(mode: ThemeMode): void {
  try {
    localStorage.setItem(THEME_KEY, mode)
  } catch {
    /* 隐私模式下 localStorage 可能不可写，忽略即可 */
  }
}

function systemPrefersLight(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: light)').matches
    : false
}

export function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === 'system') return systemPrefersLight() ? 'light' : 'dark'
  return mode === 'light' ? 'light' : 'dark'
}

/** 把模式落到 <html data-theme>，并同步地址栏颜色 */
export function applyTheme(mode: ThemeMode): ResolvedTheme {
  const resolved = resolveTheme(mode)
  const root = document.documentElement
  root.setAttribute('data-theme', resolved)
  const meta = document.querySelector('meta[name="theme-color"]')
  if (meta) meta.setAttribute('content', THEME_META[resolved])
  return resolved
}

/** 监听系统深浅色变化；mode 为 system 时才会真正回调 */
export function watchSystemTheme(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  const mq = window.matchMedia('(prefers-color-scheme: light)')
  const handler = () => onChange()
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }
  // Safari 14 以下只有已废弃的 addListener
  mq.addListener(handler)
  return () => mq.removeListener(handler)
}

/* ---------------- 自选主题色（强调色色相，深浅主题通用） ---------------- */

export const ACCENT_KEY = 'bjtu-accent'

/** 可选主题色预设（色相 0-359）；默认青绿 166 与原配色完全一致 */
export const ACCENT_PRESETS: { h: number; label: string }[] = [
  { h: 166, label: '青绿' },
  { h: 205, label: '海蓝' },
  { h: 262, label: '紫罗兰' },
  { h: 328, label: '玫红' },
  { h: 24, label: '橙柚' },
  { h: 88, label: '青柠' }
]

export const DEFAULT_ACCENT = '166'

export function isAccentHue(v: unknown): v is string {
  return typeof v === 'string' && /^(?:[0-9]|[1-9][0-9]|[12]\d{2}|3[0-5]\d)$/.test(v) && Number(v) <= 359
}

export function readStoredAccent(): string {
  try {
    const v = localStorage.getItem(ACCENT_KEY)
    return isAccentHue(v) ? v : DEFAULT_ACCENT
  } catch {
    return DEFAULT_ACCENT
  }
}

export function storeAccent(h: string): void {
  try {
    localStorage.setItem(ACCENT_KEY, h)
  } catch {
    /* 隐私模式下 localStorage 可能不可写，忽略即可 */
  }
}

/** 把色相落到 <html> 的 --accent-h，全部强调色由 CSS 从它派生（深浅主题各自调明度） */
export function applyAccent(h: string): void {
  if (!isAccentHue(h)) return
  document.documentElement.style.setProperty('--accent-h', h)
}

/* ---------------- 主题皮肤（材质风格：默认 / iOS 液态玻璃） ----------------
 *
 * 与深浅色正交：data-theme 管"深浅"，data-skin 管"材质"，两者自由组合。
 * 持久化同样是两条腿：localStorage 保证首屏即时生效（theme-init.js 先读），
 * 服务端 users.skin 保证换设备不丢。
 */

export const SKIN_KEY = 'bjtu-skin'

export const DEFAULT_SKIN: SkinMode = 'default'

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
    return isSkinMode(v) ? v : DEFAULT_SKIN
  } catch {
    return DEFAULT_SKIN
  }
}

export function storeSkin(mode: SkinMode): void {
  try {
    localStorage.setItem(SKIN_KEY, mode)
  } catch {
    /* 隐私模式下 localStorage 可能不可写，忽略即可 */
  }
}

/**
 * 把皮肤落到 <html data-skin>。
 *
 * default 时刻意**移除属性**而不是写 data-skin="default"：
 * CSS 侧只有 `[data-skin='ios']` 这一个选择器，没有属性就一条规则都不命中，
 * 等价于改造前的页面 —— 默认皮肤零新增匹配、零样式计算开销。
 */
export function applySkin(mode: SkinMode): void {
  const root = document.documentElement
  if (mode === 'ios') root.setAttribute('data-skin', 'ios')
  else root.removeAttribute('data-skin')
}

/**
 * 低端机判定：命中任一条就降级为「无模糊玻璃」（保留底色与描边）。
 *
 * 为什么宁可保守也不误伤：模糊只在滚动/合成时才有成本，而误判会让高端机
 * 也失去玻璃质感 —— 用户花钱买的好屏幕，不该被我们的检测逻辑砍掉效果。
 * 所以只在**明确读到低值**时降级；API 不存在（Safari 没有 deviceMemory）
 * 一律按高端处理。
 */
export function isLowEndDevice(): boolean {
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory
  const cpu = navigator.hardwareConcurrency
  if (typeof mem === 'number' && mem > 0 && mem <= 4) return true
  if (typeof cpu === 'number' && cpu > 0 && cpu <= 4) return true
  return false
}

/** 按设备能力给 <html> 打降级标记；只在 iOS 皮肤下才有意义，但不加判断由 CSS 决定 */
export function applyGlassCapability(): void {
  const root = document.documentElement
  if (isLowEndDevice()) root.setAttribute('data-glass-lite', '')
  else root.removeAttribute('data-glass-lite')
}
