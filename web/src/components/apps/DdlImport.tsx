/**
 * 「把作业导入成 DDL」的交互层 —— 课程平台作业与物理在线两个应用页共用。
 *
 * ## 为什么抽成共享模块（与 LabAddToSchedule.tsx 同一理由）
 *
 * 两个页面的数据形状不同（作业有 upId + endTime 字符串，物理在线有 activity.id +
 * dueTimestamp），但**用户看到的交互完全一样**：每条一个「导入 DDL」按钮、顶部一个
 * 「一键导入」、底部一个「取消导入」。如果两页各写一份状态机与文案，迟早出现
 * 「作业页说已导入、物理在线页说没导入」这种漂移。转换规则全在服务端
 * （server/src/ddlDraft.ts），这里只留交互那一份。
 *
 * ## 与实验那条链路的差别
 *
 * 实验可以"加课表"也可以"加 DDL"；作业只有 DDL —— 作业本来就不在课表上。
 * 所以这里没有 target 概念，也没有「课表」相关的文案。
 */
import { useCallback, useMemo, useState } from 'react'
import {
  DDL_SOURCE_LABEL,
  ddlItemKey,
  importDdl,
  removeImportedDdl,
  type DdlImportResult,
  type DdlSource
} from '../../api'

export interface DdlAddNotice {
  kind: 'ok' | 'warn' | 'error'
  text: string
}

/**
 * 把服务端返回的计数翻译成一句人话。
 *
 * 三种情况都要说清楚，否则用户会以为"点了没反应"：
 *   - 新增了 → 报条数；
 *   - 全都已存在 → 明说已跳过（幂等，不是故障）；
 *   - 有些转换不出 DDL → warn + 第一条的原因（平台没给截止时间是最常见的）。
 */
export function describeDdlImportResult(r: DdlImportResult): DdlAddNotice {
  let text = r.added > 0 ? `DDL 新增 ${r.added} 条` : 'DDL 无新增'
  /* CITEL 的截止时间会被老师改（延期），这时不是"新增"而是"原条目已更新" ——
     必须单独说，否则用户看 DDL 日期变了却不知道为什么。 */
  if ((r.updated ?? 0) > 0) text += `；${r.updated} 条截止时间已同步更新`
  if (r.skipped > 0) text += `；${r.skipped} 条已存在，已跳过`

  if (r.unresolved.length > 0) {
    const first = r.unresolved[0]
    const more = r.unresolved.length > 1 ? ` 等 ${r.unresolved.length} 条` : ''
    return { kind: 'warn', text: `${text}；「${first.title}」${more}没有截止时间：${first.reason}` }
  }
  if (r.added === 0 && r.skipped === 0 && r.scanned > 0) {
    /* 扫到了条目但一条都没处理：只可能是全过了截止时间（默认不导入过期的） */
    return { kind: 'warn', text: '没有可导入的作业：都已经过了截止时间' }
  }
  return { kind: r.added > 0 ? 'ok' : 'warn', text }
}

export interface DdlImporter {
  /** 正在进行的请求标识（'' = 空闲），用于禁用按钮与显示"导入中…" */
  busy: string
  notice: DdlAddNotice | null
  setNotice: (n: DdlAddNotice | null) => void
  /** 已确认有 DDL 的条目键（服务端回的 keys） */
  imported: Set<string>
  /** 批量入口的「含已过期」开关（单条导入不受它影响，用户点哪条就是要哪条） */
  includePast: boolean
  setIncludePast: (v: boolean) => void
  /** ids 为空 = 导入来源里的全部作业（服务端默认跳过已过截止时间的） */
  add: (ids: number[] | null, busyKey: string, includePast?: boolean) => Promise<void>
  /** 取消导入：删掉该来源导入的 DDL（只动本站数据库，不依赖校园网出口） */
  remove: (busyKey: string) => Promise<void>
}

export function useDdlImporter(source: DdlSource): DdlImporter {
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<DdlAddNotice | null>(null)
  const [keys, setKeys] = useState<string[]>([])
  /* 「含已过期」只作用在批量入口上。默认关：导入一堆已经过了的 DDL
     只会把 DDL 列表刷满红色，这不是用户点"一键导入"时想要的。 */
  const [includePast, setIncludePast] = useState(false)

  const imported = useMemo(() => new Set(keys), [keys])

  const add = useCallback(
    async (ids: number[] | null, busyKey: string, withPast = false) => {
      if (busy) return
      setBusy(busyKey)
      setNotice(null)
      try {
        const items = ids ? ids.map((id) => ddlItemKey(source, id)) : undefined
        const r = await importDdl({
          source,
          ...(items ? { items } : {}),
          ...(withPast ? { includePast: true } : {})
        })
        /* ⚠️ 只能用 r.keys：服务端刻意没把 unresolved（转换不出 DDL）的条目塞进来，
           否则那些作业会显示成「✓ 已有 DDL」并被 disabled —— 既导不进去也点不了重试。 */
        setKeys((prev) => [...new Set([...prev, ...r.keys])])
        setNotice(describeDdlImportResult(r))
      } catch (err) {
        setNotice({ kind: 'error', text: err instanceof Error ? err.message : '导入失败，请稍后重试' })
      } finally {
        setBusy('')
      }
    },
    [busy, source]
  )

  /**
   * 取消导入。
   *
   * 与 add 的差别：它**不打学校站点**（服务端只删本站的行），所以不会有
   * 出口离线/超时的问题，正常几百毫秒就回来。移除成功后把本地的"已导入"
   * 标记一起清掉，否则按钮会停留在勾选态。
   */
  const remove = useCallback(
    async (busyKey: string) => {
      if (busy) return
      setBusy(busyKey)
      setNotice(null)
      try {
        const r = await removeImportedDdl(source)
        setKeys([])
        setNotice(
          r.removed > 0
            ? { kind: 'ok', text: `已移除 ${r.removed} 条导入的 DDL` }
            : { kind: 'warn', text: '没有找到导入的 DDL（可能之前就移除过）' }
        )
      } catch (err) {
        setNotice({ kind: 'error', text: err instanceof Error ? err.message : '移除失败，请稍后重试' })
      } finally {
        setBusy('')
      }
    },
    [busy, source]
  )

  return { busy, notice, setNotice, imported, includePast, setIncludePast, add, remove }
}

/** 结果提示条（成功 / 部分未导入 / 失败三态）—— 复用实验那套样式，视觉一致 */
export function DdlAddNoticeBar({ notice, onClose }: { notice: DdlAddNotice | null; onClose: () => void }) {
  if (!notice) return null
  return (
    <div className={`lab-add-notice is-${notice.kind}`} role="status">
      <span>{notice.text}</span>
      <button type="button" className="lab-add-notice-close" aria-label="关闭提示" onClick={onClose}>
        ×
      </button>
    </div>
  )
}

/** 顶部批量入口：一次把（未过期的）全部作业导入成 DDL */
export function DdlImportAllBar({ importer, count }: { importer: DdlImporter; count: number }) {
  const disabled = !!importer.busy || count === 0
  return (
    <div className="lab-add-all">
      <button
        type="button"
        className="btn btn-primary btn-sm"
        disabled={disabled}
        onClick={() => void importer.add(null, 'all', importer.includePast)}
      >
        {importer.busy === 'all' ? '导入中…' : '一键导入全部 DDL'}
      </button>
      {/* 「含已过期」只在批量导入时有意义：单条按钮是用户自己挑的，
          他挑了一条过期的就是想补录，不需要再确认。 */}
      <label className="ddl-import-all-past">
        <input
          type="checkbox"
          checked={importer.includePast}
          disabled={!!importer.busy}
          onChange={(e) => importer.setIncludePast(e.target.checked)}
        />
        <span>含已过期</span>
      </label>
      <span className="lab-add-all-hint">
        截止时间取自平台，重复点不会产生重复条目
      </span>
    </div>
  )
}

/**
 * 「取消导入」入口。
 *
 * 为什么必须两步确认：它一次性删掉该来源**所有**导入的 DDL，误点的代价是用户
 * 要手动重建整份清单。所以先展开一条说明，写清匹配规则（只删以「课程平台作业 · 」
 * 这类前缀开头的条目，自己手建的 DDL 不受影响），再点确定才执行。
 */
export function DdlRemoveBar({
  importer,
  source,
  onRemoved
}: {
  importer: DdlImporter
  source: DdlSource
  /** 移除完成（或失败）后回调。调用方据此重新读权威状态，而不是猜结果 */
  onRemoved?: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const busy = importer.busy === 'remove'
  const label = DDL_SOURCE_LABEL[source]

  if (!confirming) {
    return (
      <div className="lab-remove-bar">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={!!importer.busy}
          onClick={() => setConfirming(true)}
        >
          取消导入
        </button>
        <span className="lab-add-all-hint">把之前从{label}导入的 DDL 一次性移除</span>
      </div>
    )
  }

  return (
    <div className="lab-remove-bar is-confirming">
      <span className="lab-remove-warn">
        将删除所有以「{label} · 」开头的 DDL（自己手动添加的不受影响）。
        {source === 'citel' && '同时会关闭 CITEL 自动同步，避免刚删完又被刷新导回来（需要时可在页面上方重新打开）。'}
        确定移除吗？
      </span>
      <button
        type="button"
        className="btn btn-danger btn-sm"
        disabled={busy}
        onClick={() => {
          void importer
            .remove('remove')
            .then(() => onRemoved?.())
            .finally(() => setConfirming(false))
        }}
      >
        {busy ? '移除中…' : '确定移除'}
      </button>
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setConfirming(false)}>
        取消
      </button>
    </div>
  )
}

/**
 * 单条作业的「导入 DDL」按钮，已导入的显示为勾选态。
 *
 * `id` 是平台内的稳定 id（作业的 upId / 物理在线的 activity.id）——
 * 不用标题：同名作业（"第一次作业"在很多课程里都有）会互相盖掉。
 *
 * ⚠️ 单条导入**永远**带 includePast：用户精确点到这一条，说明他要的就是它，
 * 哪怕它已经过期（补录"我交过什么"的常见场景）。批量导入才需要那个勾选框把关，
 * 因为批量是一次性把一堆东西灌进 DDL，用户没逐条确认过。
 */
export function DdlImportButton({
  importer,
  source,
  id,
  /** 额外类名：作业页是详情里的普通按钮，物理在线页是行内小按钮 */
  className = 'btn btn-ghost btn-sm'
}: {
  importer: DdlImporter
  source: DdlSource
  id: number
  className?: string
}) {
  const key = ddlItemKey(source, id)
  const done = importer.imported.has(key)
  const busyKey = `i:${key}`
  return (
    <button
      type="button"
      className={`${className}${done ? ' is-done' : ''}`}
      disabled={!!importer.busy || done}
      aria-label={done ? '已导入 DDL' : '导入为 DDL'}
      title={done ? '已导入 DDL（重复导入不会新增）' : '把这个作业的截止时间加进 DDL'}
      onClick={() => void importer.add([id], busyKey, true)}
    >
      {importer.busy === busyKey ? '导入中…' : done ? '✓ 已有 DDL' : '导入 DDL'}
    </button>
  )
}
