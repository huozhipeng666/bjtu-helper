/**
 * 自动更新报告：把"这次到底更新了什么"落成可持久化、可读一次的数据。
 *
 * 设计动机（对应本轮产品调整）：
 *   1. 自动更新发生在用户打开应用的过程中，用「接口成功」当提示条件会产生
 *      大量"更新了但其实没变"的噪声；必须用**归一化数据 diff** 判断。
 *   2. 用户不进应用时没有"当场看通知"的机会，所以报告要存服务端，
 *      下次进入再展示，展示后显式标记已读。
 *   3. 多轮更新在用户进入前合并为一条，避免几条提示堆在一起。
 *
 * 变动检测本身复用 changes.ts 的 data_snapshots：第一次同步没有旧快照，
 * detectDataChanges 返回空数组，因此上线后不会把存量数据误报成"全部新增"。
 */
import { db } from './db.js'
import { sendMessage } from './feedback.js'
import { domainLabel, recordDomainChanges, type DataChange, type SnapshotItem } from './changes.js'
import { AUTO_SOURCE_LABEL, type AutoSource } from './autoRefresh.js'
import type { AccountPlatform } from './independentAccounts.js'
import type { CitelSnapshot } from './platformCitel.js'
import type { PhyVlabSnapshot } from './platformPhyvlab.js'
import type { PhysicsLab } from './platformPhysicslab.js'
import type { PhysicsDemoBooking } from './platformPhydemo.js'

export interface RefreshChangeItem {
  /** 触发这次变化的来源（mis / citel / …） */
  source: AutoSource
  sourceLabel: string
  domain: string
  domainLabel: string
  /** 源快照中的身份键（如 task:11），用于多轮合并时精准覆盖同一条 */
  key?: string
  kind: DataChange['kind']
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

export interface ChangeGroup {
  source: AutoSource
  changes: DataChange[]
}

interface ReportRow {
  id: number
  created_at: number
  payload: string
}

const KIND_LABEL: Record<DataChange['kind'], string> = {
  added: '新增',
  modified: '变更',
  deleted: '移除'
}

/** 报告里最多列多少条明细；再多就该去对应页面看，不该堆在提示条里 */
const MAX_REPORT_ITEMS = 40
/** 报告保留 30 天，避免长期不进应用的用户堆积历史记录 */
const REPORT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

function str(v: unknown): string {
  if (typeof v === 'string') return v.trim()
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return ''
}

function fmtEpochSec(v: unknown): string {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return ''
  try {
    return new Date(v * 1000).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return ''
  }
}

function put(detail: Record<string, string>, key: string, value: string | null | undefined): void {
  if (value && value.trim()) detail[key] = value.trim()
}

/* ---------------- 各来源的归一化快照 ----------------
 * 只留"用户会认出来"的字段：课程/作业标题、截止时间、提交状态、成绩、
 * 实验时间地点。时间戳在服务端转成展示串，前端不用再猜秒还是毫秒。 */

function citelItems(snap: CitelSnapshot): { courses: SnapshotItem[]; tasks: SnapshotItem[] } {
  return {
    courses: snap.courses.map((c) => ({
      key: `course:${c.id}`,
      label: c.name || `课程 ${c.id}`,
      detail: {}
    })),
    tasks: snap.tasks.map((t) => {
      const detail: Record<string, string> = {}
      put(detail, '课程', t.courseName)
      put(detail, '截止', fmtEpochSec(t.dueTime))
      put(detail, '状态', t.status)
      put(detail, '成绩', t.grade)
      put(detail, '提交', t.submitted ? '已提交' : '未提交')
      if (t.discount !== null && t.discount !== undefined) put(detail, '折扣', String(t.discount))
      return {
        key: `task:${t.id}`,
        label: t.title || `作业 ${t.id}`,
        detail
      }
    })
  }
}

function phyvlabItems(snap: PhyVlabSnapshot): { courses: SnapshotItem[]; activities: SnapshotItem[] } {
  return {
    courses: snap.courses.map((c) => ({
      key: `course:${c.id}`,
      label: c.name || `课程 ${c.id}`,
      detail: {}
    })),
    activities: snap.activities.map((a) => {
      const detail: Record<string, string> = {}
      put(detail, '课程', a.courseName)
      put(detail, '截止', a.dueText || fmtEpochSec(a.dueTimestamp))
      put(detail, '开放', a.openText)
      put(detail, '状态', a.completed ? '已完成' : '未完成')
      return {
        key: `activity:${a.id}`,
        label: a.title || `作业 ${a.id}`,
        detail
      }
    })
  }
}

function labItems(labs: PhysicsLab[]): SnapshotItem[] {
  return labs.map((l) => {
    const detail: Record<string, string> = {}
    put(detail, '地点', l.location)
    put(detail, '教师', l.teacher)
    return {
      key: `${l.date}:${l.period}:${l.name}:${l.location}`,
      label: `${l.name}（第 ${l.period} 节）`,
      detail
    }
  })
}

function bookingItems(bookings: PhysicsDemoBooking[]): SnapshotItem[] {
  return bookings.map((b) => {
    const detail: Record<string, string> = {}
    put(detail, '教师', b.teacher)
    return {
      key: `${b.date}:${b.period}:${b.name}:${b.teacher}`,
      label: `${b.name}（第 ${b.period} 节）`,
      detail
    }
  })
}

/**
 * 第三方平台来源：写快照 + 返回变动，站内信先压住，由报告统一发一条。
 *
 * ⚠️ 参数类型必须是 AccountPlatform（citel/phyvlab/physicslab/phydemo），
 * 不能用 `Exclude<AutoSource, 'mis'>`（审查报告 P1-2）：AutoSource 扩到 7 类后，
 * 后者会包含 exams/mailbox，但它们根本不走平台快照 switch，会被 default 静默丢弃 ——
 * 考试/邮箱的变动就这样无声无息地消失了。那两类由 recordDomainChanges 直接记录。
 */
export function recordPlatformChanges(userId: number, source: AccountPlatform, data: unknown): DataChange[] {
  const silent = { notify: false } as const
  switch (source) {
    case 'citel': {
      const snap = (data ?? { courses: [], tasks: [] }) as CitelSnapshot
      const items = citelItems(snap)
      return [
        ...recordDomainChanges(userId, 'platform:citel:courses', items.courses, 'CITEL 课程', silent),
        ...recordDomainChanges(userId, 'platform:citel:tasks', items.tasks, 'CITEL 作业', silent)
      ]
    }
    case 'phyvlab': {
      const snap = (data ?? { courses: [], activities: [] }) as PhyVlabSnapshot
      const items = phyvlabItems(snap)
      return [
        ...recordDomainChanges(userId, 'platform:phyvlab:courses', items.courses, '物理在线课程', silent),
        ...recordDomainChanges(userId, 'platform:phyvlab:activities', items.activities, '物理在线作业', silent)
      ]
    }
    case 'physicslab':
      return recordDomainChanges(userId, 'platform:physicslab:labs', labItems((data ?? []) as PhysicsLab[]), '物理实验安排', silent)
    case 'phydemo':
      return recordDomainChanges(userId, 'platform:phydemo:bookings', bookingItems((data ?? []) as PhysicsDemoBooking[]), '演示实验预约', silent)
    default:
      return []
  }
}

function buildSummary(items: RefreshChangeItem[]): { title: string; summary: string } {
  const bySource = new Map<string, Map<string, Record<DataChange['kind'], number>>>()
  for (const it of items) {
    let domains = bySource.get(it.sourceLabel)
    if (!domains) {
      domains = new Map()
      bySource.set(it.sourceLabel, domains)
    }
    let counts = domains.get(it.domainLabel)
    if (!counts) {
      counts = { added: 0, modified: 0, deleted: 0 }
      domains.set(it.domainLabel, counts)
    }
    counts[it.kind] += 1
  }

  const parts: string[] = []
  for (const [sourceLabel, domains] of bySource) {
    const domainParts: string[] = []
    for (const [domainLabel, counts] of domains) {
      const bits: string[] = []
      if (counts.added) bits.push(`新增 ${counts.added} 项`)
      if (counts.modified) bits.push(`变更 ${counts.modified} 项`)
      if (counts.deleted) bits.push(`移除 ${counts.deleted} 项`)
      if (bits.length) domainParts.push(`${domainLabel} ${bits.join('、')}`)
    }
    if (domainParts.length) parts.push(`${sourceLabel}：${domainParts.join('；')}`)
  }

  return {
    title: `${bySource.size} 个来源的信息有更新`,
    summary: parts.join('。')
  }
}

/** 提取条目的稳定身份键，不包含 kind 与全量 detail，使跨轮更新能够覆盖旧明细 */
function itemIdentityKey(it: Pick<RefreshChangeItem, 'source' | 'domain' | 'key' | 'label' | 'detail'>): string {
  if (it.key) return `${it.source}|${it.domain}|${it.key}`
  const course = it.detail?.['课程'] ?? ''
  return `${it.source}|${it.domain}|${it.label}|${course}`
}

function payloadFrom(allItems: RefreshChangeItem[], createdAt: number, updatedAt: number): AutoRefreshReportPayload {
  const { title, summary } = buildSummary(allItems)
  return {
    version: 1,
    createdAt,
    updatedAt,
    total: allItems.length,
    title,
    summary,
    items: allItems.slice(-MAX_REPORT_ITEMS)
  }
}

/**
 * 把一轮（或用户查看前累积的多轮）变动合并成一条未读报告。
 * 返回 null 表示这轮没有任何可感知变化 —— 前端据此做到"没有更新就不提示"。
 */
export function appendAutoRefreshReport(userId: number, groups: ChangeGroup[]): AutoRefreshReport | null {
  const now = Date.now()
  const incomingMap = new Map<string, RefreshChangeItem>()

  for (const g of groups) {
    for (const c of g.changes) {
      const item: RefreshChangeItem = {
        source: g.source,
        sourceLabel: AUTO_SOURCE_LABEL[g.source] || g.source,
        domain: c.domain,
        domainLabel: domainLabel(c.domain),
        ...(c.key ? { key: c.key } : {}),
        kind: c.kind,
        label: c.label,
        detail: c.detail || {}
      }
      /* 同一身份在一轮内出现多次时保留最后一次结果 */
      incomingMap.set(itemIdentityKey(item), item)
    }
  }
  const incoming = [...incomingMap.values()]
  if (!incoming.length) return null

  const existing = db
    .prepare('SELECT id, created_at, payload FROM auto_refresh_reports WHERE user_id = ? AND read_at IS NULL ORDER BY created_at DESC LIMIT 1')
    .get(userId) as ReportRow | undefined

  let allItems: RefreshChangeItem[]
  let createdAt = now
  let id: number

  if (existing) {
    let prev: AutoRefreshReportPayload | null = null
    try { prev = JSON.parse(existing.payload) as AutoRefreshReportPayload } catch { prev = null }
    /* prev 放前面保留时间顺序；两轮出现同一身份时，后一轮的 kind 与明细覆盖旧的，
       且截断时保留最新的 MAX_REPORT_ITEMS 条，避免把新变化丢掉。 */
    const merged = new Map<string, RefreshChangeItem>()
    for (const it of [...(prev?.items ?? []), ...incoming]) {
      merged.set(itemIdentityKey(it), it)
    }
    allItems = [...merged.values()]
    createdAt = existing.created_at
    id = existing.id
    const payload = payloadFrom(allItems, createdAt, now)
    db.prepare('UPDATE auto_refresh_reports SET created_at = ?, payload = ? WHERE id = ? AND user_id = ?')
      .run(createdAt, JSON.stringify(payload), id, userId)
    /* 理论上每个用户只有一条未读，这里兜底把历史未读并掉，防止异常数据堆叠。 */
    db.prepare('UPDATE auto_refresh_reports SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id <> ?')
      .run(now, userId, id)
  } else {
    allItems = incoming
    const payload = payloadFrom(allItems, now, now)
    const r = db
      .prepare('INSERT INTO auto_refresh_reports (user_id, created_at, read_at, payload) VALUES (?, ?, NULL, ?)')
      .run(userId, now, JSON.stringify(payload))
    id = Number(r.lastInsertRowid)
  }

  /* 只清很久以前的已读报告，不碰当前未读那条。 */
  db.prepare('DELETE FROM auto_refresh_reports WHERE user_id = ? AND read_at IS NOT NULL AND read_at < ?')
    .run(userId, now - REPORT_RETENTION_MS)

  const finalPayload = payloadFrom(allItems, createdAt, now)
  const displayItems = finalPayload.items
  const lines = displayItems.slice(0, 6).map((it) => `· [${it.sourceLabel}·${KIND_LABEL[it.kind]}] ${it.label}`)
  if (allItems.length > 6) lines.push(`…以及另外 ${allItems.length - 6} 项`)
  try {
    sendMessage(userId, 'data_change', finalPayload.title, `${finalPayload.summary}\n${lines.join('\n')}`)
  } catch (e) {
    /* 站内信失败不能让更新报告本身丢掉：进入应用时仍会从报告表读到。 */
    console.warn(`[auto-refresh] 更新报告站内信投递失败：${e instanceof Error ? e.message : String(e)}`)
  }

  return { id, createdAt, payload: finalPayload }
}

export function getUnreadAutoRefreshReport(userId: number): AutoRefreshReport | null {
  const row = db
    .prepare('SELECT id, created_at, payload FROM auto_refresh_reports WHERE user_id = ? AND read_at IS NULL ORDER BY created_at DESC LIMIT 1')
    .get(userId) as ReportRow | undefined
  if (!row) return null
  try {
    return { id: row.id, createdAt: row.created_at, payload: JSON.parse(row.payload) as AutoRefreshReportPayload }
  } catch {
    /* 脏数据不要卡住进入应用：直接清掉这一条 */
    db.prepare('DELETE FROM auto_refresh_reports WHERE id = ? AND user_id = ?').run(row.id, userId)
    return null
  }
}

/** 前端展示后显式打标；带 user_id 防止 A 用户把 B 的报告标记已读。 */
export function markAutoRefreshReportRead(userId: number, reportId: number): void {
  db.prepare('UPDATE auto_refresh_reports SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL')
    .run(Date.now(), reportId, userId)
}

/** 退出登录时清掉，避免换号后看到上一个人的更新摘要。 */
export function clearAutoRefreshReports(userId: number): void {
  db.prepare('DELETE FROM auto_refresh_reports WHERE user_id = ?').run(userId)
}
