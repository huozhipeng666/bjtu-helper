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

export type AutoSource = 'mis' | 'citel' | 'phyvlab' | 'physicslab' | 'phydemo'
export type AutoStateKind = 'IDLE' | 'FRESH' | 'STALE' | 'UPDATING'

export interface AutoSourceState {
  source: AutoSource
  label: string
  state: AutoStateKind
  bound: boolean
  /** 物理在线：只可手动更新，不参与自动轮次与陈旧提示 */
  manualOnly: boolean
  lastSuccessAt: number | null
  consecutiveFailures: number
  circuitUntil: number | null
  lastFailKind: string | null
  stale: boolean
}

export interface AutoRefreshStateResponse {
  ok: boolean
  enabled: boolean
  minIntervalMs: number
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
  /* 自动轮次最多 5 个来源并行、每个 30s 超时；60s 足够覆盖最慢路径，
     又不至于让一个上游故障把请求挂到浏览器默认上限。 */
  return request<AutoRefreshRunResult>('/api/auto-refresh/run', {
    method: 'POST',
    body: JSON.stringify(opts),
    timeoutMs: 60_000
  })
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

/* ---------------- 自动轮次快照的一次性交接 ----------------
 *
 * 为什么要放在模块内存而不是 localStorage：
 *   - 快照里是作业/实验数据，落本地等于多存一份用户隐私；
 *   - 交接只服务于"这一轮更新 → 紧接着点开应用"的短窗口，刷新页面后
 *     服务端 5 分钟缓存仍然可用，不需要本地副本。
 * 取走即删：用户点「强制刷新」时必须真的回源，不能一直吃这份预热数据。 */
const WARM_SNAPSHOT_TTL_MS = 5 * 60 * 1000
const CLIENT_AUTO_SOURCES: readonly string[] = ['mis', 'citel', 'phyvlab', 'physicslab', 'phydemo']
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

/** 应用页首屏取一次；超时或已取过返回 undefined，调用方照常走接口。 */
export function takeWarmSnapshot<T>(source: AutoSource): T | undefined {
  const hit = warmSnapshots.get(source)
  if (!hit) return undefined
  warmSnapshots.delete(source)
  if (Date.now() - hit.at > WARM_SNAPSHOT_TTL_MS) return undefined
  return hit.data as T
}

export function clearWarmSnapshots(): void {
  warmSnapshots.clear()
}
