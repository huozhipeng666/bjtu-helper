/*
 * 账号信息自动更新 —— 服务端状态机（纯逻辑，不依赖 index.ts）
 * ------------------------------------------------------------------
 * 对应《账号信息自动更新 · 产品功能计划 v1.2》与 demo/account-auto-refresh/engine.js。
 *
 * 为什么把规则单独放一个模块：
 *   路由层只负责"谁在请求 / 怎么取数 / 怎么回包"，规则层只负责"该不该回源 /
 *   成功失败后状态怎么走 / 何时发通知"。两者分开后，评审要改 5 分钟节流或
 *   3 次熔断时只需动这里的常量，不会误伤取数链路。
 *
 * 与演示版一致的四条铁律：
 *   1. 成功是唯一状态出口、唯一通知触发点；
 *   2. 任何失败都不通知、不改页面、保留旧数据；
 *   3. 自动更新内不重试；
 *   4. 状态按 (user_id, source) 隔离并跨进程持久化。
 */
import { db } from './db.js'
import { type AccountPlatform } from './independentAccounts.js'
import { PlatformError } from './platformHttp.js'
import { MisError } from './misError.js'

export type AutoSource = 'mis' | AccountPlatform
export type AutoState = 'IDLE' | 'FRESH' | 'STALE' | 'UPDATING'
export type FailKind = 'timeout' | 'rate_limited' | 'parse_error' | 'credential_invalid' | 'network' | 'unavailable'

export const AUTO_SOURCES: readonly AutoSource[] = ['mis', 'citel', 'phyvlab', 'physicslab', 'phydemo']

/**
 * 只可手动更新的来源。
 *
 * 物理在线（Moodle）登录页有阿里云点选验证，服务端拿账号密码永远登不上，
 * 自动轮次打它只会稳定制造一条 STALE + 熔断，还浪费学校侧风控额度。
 * 这里显式列出来而不是从 AUTO_SOURCES 删掉：应用页的「强制刷新」和
 * 人机验证完成后的首次拉数仍然要能按 source='phyvlab' 走同一套状态机。 */
export const MANUAL_ONLY_SOURCES: readonly AutoSource[] = ['phyvlab']
export const AUTO_CAPABLE_SOURCES: readonly AutoSource[] = AUTO_SOURCES.filter(
  (s) => !(MANUAL_ONLY_SOURCES as readonly string[]).includes(s)
)

export function isManualOnlySource(v: unknown): v is AutoSource {
  return typeof v === 'string' && (MANUAL_ONLY_SOURCES as readonly string[]).includes(v)
}

export const AUTO_SOURCE_LABEL: Record<AutoSource, string> = {
  mis: '教务学业数据',
  citel: 'CITEL',
  phyvlab: '物理在线',
  physicslab: '物理实验',
  phydemo: '演示实验'
}

export function isAutoSource(v: unknown): v is AutoSource {
  return typeof v === 'string' && (AUTO_SOURCES as readonly string[]).includes(v)
}

export const AUTO_REFRESH_MIN_INTERVAL_MS = 5 * 60 * 1000
export const AUTO_REFRESH_CIRCUIT_FAILURES = 3
export const AUTO_REFRESH_CIRCUIT_COOLDOWN_MS = 6 * 60 * 60 * 1000
export const AUTO_REFRESH_TIMEOUT_MS = 30 * 1000

/** 全局 kill switch：设成 0 即完全回到改造前行为，路由层会跳过回源。 */
export const AUTO_REFRESH_ENABLED = process.env.AUTO_REFRESH_ENABLED !== '0'

export interface AutoStateRow {
  user_id: number
  source: string
  state: AutoState
  last_success_at: number | null
  last_attempt_at: number | null
  consecutive_failures: number
  circuit_until: number | null
  last_fail_kind: FailKind | null
}

/* 在途占位（单进程单轮幂等 TC-C02）。
 * 为什么用 Map<string, number> 存递增令牌而不是仅用 Set：
 *   超时的轮次调用 release 时只应释放自己持有的令牌，绝不能误删后续新发起的轮次占位。 */
const active = new Map<string, number>()
let nextRunToken = 1
const key = (userId: number, source: AutoSource) => `${userId}:${source}`

export function tryAcquire(userId: number, source: AutoSource): number | null {
  const k = key(userId, source)
  if (active.has(k)) return null
  const token = nextRunToken++
  active.set(k, token)
  return token
}

export function isRunCurrent(userId: number, source: AutoSource, token?: number): boolean {
  if (token === undefined) return false
  return active.get(key(userId, source)) === token
}

export function release(userId: number, source: AutoSource, token?: number): boolean {
  const k = key(userId, source)
  if (token !== undefined && active.get(k) !== token) return false
  return active.delete(k)
}

function blank(userId: number, source: AutoSource): AutoStateRow {
  return {
    user_id: userId, source, state: 'IDLE',
    last_success_at: null, last_attempt_at: null,
    consecutive_failures: 0, circuit_until: null, last_fail_kind: null
  }
}

export function readSourceState(userId: number, source: AutoSource): AutoStateRow {
  const row = db.prepare('SELECT user_id, source, state, last_success_at, last_attempt_at, consecutive_failures, circuit_until, last_fail_kind FROM auto_refresh_state WHERE user_id = ? AND source = ?')
    .get(userId, source) as AutoStateRow | undefined
  return row || blank(userId, source)
}

export function listUserStates(userId: number): AutoStateRow[] {
  const rows = db.prepare('SELECT user_id, source, state, last_success_at, last_attempt_at, consecutive_failures, circuit_until, last_fail_kind FROM auto_refresh_state WHERE user_id = ?')
    .all(userId) as unknown as AutoStateRow[]
  return AUTO_SOURCES.map((s) => rows.find((r) => r.source === s) || blank(userId, s))
}

/** 退出登录时调用（C07）；关闭应用不调用，STALE 跨会话保留（C06）。 */
export function clearUserState(userId: number): void {
  db.prepare('DELETE FROM auto_refresh_state WHERE user_id = ?').run(userId)
}

export function listStaleSources(userId: number): AutoSource[] {
  return listUserStates(userId)
    .filter((r) => r.state === 'STALE' && isAutoSource(r.source))
    .map((r) => r.source as AutoSource)
}

export interface Decision {
  action: 'run' | 'throttle' | 'circuit' | 'busy'
  reason: string
  token?: number
}

/**
 * 该来源这一轮该不该回源。
 * force=true 只绕过节流与熔断（手动入口），不绕过在途占位——
 * 手动点击也不该打断一个正在飞的回源请求，否则可能写入半截数据。
 */
export function decide(userId: number, source: AutoSource, force = false): Decision {
  const token = tryAcquire(userId, source)
  if (token === null) {
    return { action: 'busy', reason: '该来源正在更新中，本轮跳过（幂等）' }
  }
  const r = readSourceState(userId, source)
  const now = Date.now()

  if (!force && r.circuit_until && now < r.circuit_until) {
    release(userId, source, token)
    return { action: 'circuit', reason: '熔断期内，复用缓存并维持陈旧状态' }
  }
  if (r.circuit_until && now >= r.circuit_until) {
    // 冷却结束：解除熔断并清零失败计数，避免重启即绕过（12 章"熔断状态持久"）
    db.prepare('UPDATE auto_refresh_state SET circuit_until = NULL, consecutive_failures = 0 WHERE user_id = ? AND source = ?')
      .run(userId, source)
    r.circuit_until = null
    r.consecutive_failures = 0
  }
  // 节流基准取 last_success_at：若取 last_attempt_at，失败后频繁打开会一直被挡住，
  // 凭据修复后将永远没有下一次尝试机会（见 IMPLEMENTATION_NOTES Q14）。
  if (!force && r.last_success_at && now - r.last_success_at < AUTO_REFRESH_MIN_INTERVAL_MS) {
    release(userId, source, token)
    return { action: 'throttle', reason: '距上次成功回源不足 5 分钟，只读缓存' }
  }
  return { action: 'run', reason: '允许回源', token }
}

function upsert(userId: number, source: AutoSource, patch: Partial<AutoStateRow>): void {
  const cur = readSourceState(userId, source)
  const next: AutoStateRow = { ...cur, ...patch }
  db.prepare(`
    INSERT INTO auto_refresh_state
      (user_id, source, state, last_success_at, last_attempt_at, consecutive_failures, circuit_until, last_fail_kind, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, source) DO UPDATE SET
      state = excluded.state,
      last_success_at = excluded.last_success_at,
      last_attempt_at = excluded.last_attempt_at,
      consecutive_failures = excluded.consecutive_failures,
      circuit_until = excluded.circuit_until,
      last_fail_kind = excluded.last_fail_kind,
      updated_at = datetime('now')
  `).run(
    userId, source, next.state, next.last_success_at, next.last_attempt_at,
    next.consecutive_failures, next.circuit_until, next.last_fail_kind
  )
}

export interface Applied {
  state: AutoState
  circuitOpened: boolean
}

/** 成功：唯一状态出口。清零连续失败、解除熔断、推进时间戳。 */
export function applySuccess(userId: number, source: AutoSource): Applied {
  const now = Date.now()
  upsert(userId, source, {
    state: 'FRESH', last_success_at: now, last_attempt_at: now,
    consecutive_failures: 0, circuit_until: null, last_fail_kind: null
  })
  return { state: 'FRESH', circuitOpened: false }
}

/** 失败：推进/保持 STALE，旧数据与 last_success_at 一律不动。 */
export function applyFailure(userId: number, source: AutoSource, kind: FailKind): Applied {
  const cur = readSourceState(userId, source)
  const failures = cur.consecutive_failures + 1
  let circuitUntil: number | null = null
  if (failures >= AUTO_REFRESH_CIRCUIT_FAILURES) {
    circuitUntil = Date.now() + AUTO_REFRESH_CIRCUIT_COOLDOWN_MS
  }
  upsert(userId, source, {
    state: 'STALE', last_attempt_at: Date.now(),
    consecutive_failures: failures, circuit_until: circuitUntil, last_fail_kind: kind
  })
  return { state: 'STALE', circuitOpened: circuitUntil !== null && cur.circuit_until === null }
}

/* 成功提示不再按"接口成功"发一条泛泛的站内信。
 * 真正的用户价值是"这次变了什么"，由 autoRefreshReport.ts 基于数据 diff
 * 生成一条可进入应用时查看的报告；没有变化就完全不提示。 */

/* ---------------- 超时与失败归类 ---------------- */

class AutoRefreshTimeoutError extends Error {
  constructor() { super('自动更新超时') }
}

export function isTimeoutError(err: unknown): boolean {
  return err instanceof AutoRefreshTimeoutError
}

/** 30 秒上限：超时只中止本来源的等待，不影响其他来源，也不重试。 */
export function withTimeout<T>(promise: Promise<T>, ms = AUTO_REFRESH_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AutoRefreshTimeoutError()), ms)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/** 把上游错误收敛成失败类别；不把原始错误文案外泄给用户（E07）。 */
export function classifyFailure(err: unknown): FailKind {
  if (isTimeoutError(err)) return 'timeout'
  if (err instanceof PlatformError) {
    switch (err.code) {
      case 'session-expired':
      case 'login-failed':
      case 'captcha-required': return 'credential_invalid'
      case 'rate-limited': return 'rate_limited'
      case 'parse': return 'parse_error'
      case 'network': return 'network'
      case 'unavailable': return 'unavailable'
      default: return 'network'
    }
  }
  if (err instanceof MisError) {
    if (err.kind === 'network') return 'network'
    if (err.kind === 'upstream') return 'parse_error'
    return 'credential_invalid'
  }
  const name = err instanceof Error ? err.name : ''
  if (name === 'TimeoutError' || name === 'AbortError') return 'timeout'
  return 'network'
}
