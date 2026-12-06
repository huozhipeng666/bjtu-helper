/**
 * 账号信息自动更新 · 前端接入层
 * ------------------------------------------------------------------
 * 职责很薄：读写"自动更新总开关"偏好、调用后端状态/触发接口。
 * 业务规则（5 分钟节流、3 次熔断、成功才通知、失败静默）全部在服务端
 * autoRefresh.ts，这里不重复实现，避免两端规则漂移。
 *
 * 开关偏好刻意不进 Settings 类型：它是纯本地 UI 偏好（和手机通知偏好一样），
 * 塞进 Settings 会让几乎每个接口都要解析的 JSON 多一个字段，还得处理老用户迁移。
 */
import { request } from '../api'

export type AutoSource = 'mis' | 'exams' | 'mailbox' | 'citel' | 'phyvlab' | 'physicslab' | 'phydemo'
export type AutoStateKind = 'IDLE' | 'FRESH' | 'STALE' | 'UPDATING'

export interface AutoSourceState {
  source: AutoSource
  label: string
  state: AutoStateKind
  /** 账号层是否绑定过（教务看学号绑定事实，第三方看是否有账号记录） */
  bound: boolean
  /**
   * 绑定过、但服务器端此刻没有可用会话（MIS 会话只活在内存：服务重启或闲置
   * 2 小时就没了）。此时**必须**给"重新验证"入口 —— 否则用户看到一句"未绑定"，
   * 却找不到任何能点的地方。
   */
  needsVerify?: boolean
  /** 物理在线：产品语义上只可手动更新，不参与自动轮次与陈旧提示 */
  manualOnly: boolean
  /** 启动轮次会探测一次（命中人机验证则静默跳过），与 manualOnly 是两个独立概念 */
  probeOnStartup?: boolean
  lastSuccessAt: number | null
  consecutiveFailures: number
  circuitUntil: number | null
  lastFailKind: string | null
  /** 最近一次静默跳过原因：captcha_required / need_verify / mis_expired（不计失败，只用于详情提示） */
  lastSkipReason?: string | null
  /** 3 小时冷却结束时间；前端用它显示"下次可同步时间" */
  nextAllowedAt?: number | null
  inCooldown?: boolean
  stale: boolean
}

export interface AutoRefreshStateResponse {
  ok: boolean
  enabled: boolean
  minIntervalMs: number
  hasMisSession?: boolean
  /** 是否绑定过学号（与 hasMisSession 区分：前者是账号事实，后者是内存会话） */
  misBound?: boolean
  states: AutoSourceState[]
  staleIds: AutoSource[]
}

export type RefreshChangeKind = 'added' | 'modified' | 'deleted'

export interface RefreshChangeItem {
  source: AutoSource
  sourceLabel: string
  domain: string
  domainLabel: string
  key?: string
  kind: RefreshChangeKind
  label: string
  detail: Record<string, string>
}

export interface AutoRefreshReportPayload {
  version: 1
  createdAt: number
  updatedAt: number
  total: number
  title: string
  summary: string
  items: RefreshChangeItem[]
}

export interface AutoRefreshReport {
  id: number
  createdAt: number
  payload: AutoRefreshReportPayload
}

export interface AutoRefreshRunResult {
  ok: boolean
  skipped?: boolean
  reason?: string
  results: Array<{
    source: AutoSource
    ok?: boolean
    skipped?: string
    state?: string
    failKind?: string
    circuitOpened?: boolean
  }>
  successCount: number
  staleIds: AutoSource[]
  /** 自动轮次刚拿到的第三方快照，供应用页首屏直接复用，避免再显示一次加载 */
  snapshots?: Record<string, unknown>
  /** 有真实数据变化才有报告；前端据此决定是否弹提示 */
  hasReport?: boolean
  report?: AutoRefreshReport | null
  refreshUnread?: boolean
}

const PREF_KEY = 'bjtu-auto-refresh-enabled'
const DISMISS_KEY = 'bjtu-auto-refresh-dismissed'

/** 用户开关：默认开启（Q6）。localStorage 不可用时退回"开启"，不影响主流程。 */
export function readAutoRefreshPref(): boolean {
  try {
    const v = window.localStorage.getItem(PREF_KEY)
    return v === null ? true : v === '1'
  } catch {
    return true
  }
}

export function writeAutoRefreshPref(on: boolean): void {
  try { window.localStorage.setItem(PREF_KEY, on ? '1' : '0') } catch { /* 隐私模式：本次会话有效即可 */ }
}

/** 关闭陈旧提示只隐藏本次展示，不改服务端 STALE 状态（Q9）。 */
export function readStaleDismissed(): boolean {
  try { return window.localStorage.getItem(DISMISS_KEY) === '1' } catch { return false }
}

export function writeStaleDismissed(v: boolean): void {
  try {
    if (v) window.localStorage.setItem(DISMISS_KEY, '1')
    else window.localStorage.removeItem(DISMISS_KEY)
  } catch { /* 忽略 */ }
}

export function getAutoRefreshState(): Promise<AutoRefreshStateResponse> {
  return request<AutoRefreshStateResponse>('/api/auto-refresh/state')
}

/** 一轮更新。自动触发不传参数；手动入口传 force + target。 */
export function runAutoRefresh(opts: { force?: boolean; target?: string } = {}): Promise<AutoRefreshRunResult> {
  /* 自动轮次最多 7 个来源并行、每个 30s 超时；mis_group 串行会稍长，
     90s 足够覆盖最慢路径，又不至于让一个上游故障把请求挂到浏览器默认上限。 */
  return request<AutoRefreshRunResult>('/api/auto-refresh/run', {
    method: 'POST',
    body: JSON.stringify(opts),
    timeoutMs: 90_000
  })
}

/** 页面刷新/新标签打开时取回服务端 3 小时快照，填充本地暖快照 */
export function getWarmSnapshots(): Promise<{ ok: boolean; snapshots: Record<string, unknown> }> {
  return request<{ ok: boolean; snapshots: Record<string, unknown> }>('/api/auto-refresh/warm')
}

/** 进入应用时读未读报告。GET 只读不清，保证提示条真正渲染后仍能显示。 */
export function getAutoRefreshReport(): Promise<{ ok: boolean; report: AutoRefreshReport | null }> {
  return request<{ ok: boolean; report: AutoRefreshReport | null }>('/api/auto-refresh/report')
}

export function markAutoRefreshReportRead(reportId: number): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>('/api/auto-refresh/report/read', {
    method: 'POST',
    body: JSON.stringify({ reportId })
  })
}

/* ---------------- 启动同步快照的可重复交接 ----------------
 *
 * 为什么放在模块内存而不是 localStorage：
 *   - 快照里是作业/实验数据，落本地等于多存一份用户隐私；
 *   - 服务端有 3 小时持久化快照且 /api/auto-refresh/warm 可取回，
 *     所以刷新页面后也能重新填满这里，不需要本地副本。
 *
 * 2026-12-06 改为 peek（读后不删）：方案要求 3 小时内反复点进同一应用都秒开。
 * 强制刷新走应用页自己的 force 通道，不受这份暖快照影响。 */
const WARM_SNAPSHOT_TTL_MS = 3 * 60 * 60 * 1000
const CLIENT_AUTO_SOURCES: readonly string[] = [
  'mis', 'exams', 'mailbox', 'citel', 'phyvlab', 'physicslab', 'phydemo'
]
interface WarmSnapshot { data: unknown; at: number }
const warmSnapshots = new Map<AutoSource, WarmSnapshot>()

export function stashWarmSnapshots(snapshots?: Record<string, unknown>): void {
  if (!snapshots) return
  const now = Date.now()
  for (const [key, data] of Object.entries(snapshots)) {
    if (!CLIENT_AUTO_SOURCES.includes(key) || data === undefined) continue
    warmSnapshots.set(key as AutoSource, { data, at: now })
  }
}

/** 应用页首屏读快照（**读后不删**）；超时返回 undefined，调用方照常走接口。 */
export function peekWarmSnapshot<T>(source: AutoSource): T | undefined {
  const hit = warmSnapshots.get(source)
  if (!hit) return undefined
  if (Date.now() - hit.at > WARM_SNAPSHOT_TTL_MS) {
    warmSnapshots.delete(source)
    return undefined
  }
  return hit.data as T
}

/** 兼容旧调用点：一次性取走（退出登录/切换账号时用） */
export function takeWarmSnapshot<T>(source: AutoSource): T | undefined {
  const hit = peekWarmSnapshot<T>(source)
  warmSnapshots.delete(source)
  return hit
}

export function clearWarmSnapshots(): void {
  warmSnapshots.clear()
}
