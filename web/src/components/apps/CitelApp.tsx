/**
 * CITEL 作业 —— citel.bjtu.edu.cn/mlsv3（Moodle）的课程作业列表。
 *
 * 与「课程平台作业」（智慧课程平台 bksy）的区别：CITEL 是**独立的 Moodle 站**，
 * 账号密码与统一身份认证无关，所以走 PlatformAccountGate 绑定独立账号，
 * 不走教务会话池。上游 KMP 项目里这也是一个独立入口。
 *
 * 数据是一次全量快照（服务端 5 分钟 TTL 缓存）：课程列表走 AJAX 分页，
 * 每门课的作业活动逐个拉，最后按「开放时间 / 截止时间 / 迟交政策 / 提交状态」
 * 归一成列表。编程练习（mod/programming）与书面作业（mod/assign）的详情
 * 结构不同，服务端已分别解析，这里只负责展示。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import AppShell from './AppShell'
import AppState from './AppState'
import PlatformAccountGate from './PlatformAccountGate'
import { AppEntryHostProps } from './types'
import { getCitelSnapshot, getSettings, updateSettings, type CitelSnapshot, type CitelTask } from '../../api'
import { peekWarmSnapshot } from '../../lib/autoRefresh'
import { daysUntilEpoch, fmtEpoch } from '../../lib/date'
import { safeExternalUrl } from '../../lib/safeUrl'
import { IconRefresh } from '../../icons'
import Switch from '../Switch'
import { DdlAddNoticeBar, DdlImportAllBar, DdlImportButton, DdlRemoveBar, useDdlImporter } from './DdlImport'

type Filter = 'all' | 'pending' | 'done'

const FILTERS: { key: Filter; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待完成' },
  { key: 'done', label: '已提交' }
]

/** 待完成优先，其次按截止时间升序；没写截止的排最后 */
function taskSort(a: CitelTask, b: CitelTask): number {
  if (a.submitted !== b.submitted) return a.submitted ? 1 : -1
  if (a.dueTime != null && b.dueTime != null) return a.dueTime - b.dueTime
  if (a.dueTime != null) return -1
  if (b.dueTime != null) return 1
  return b.id - a.id
}

export default function CitelApp({ onBack, onMutated }: AppEntryHostProps) {
  const [tick, setTick] = useState(0)
  return (
    <AppShell
      title="CITEL 作业"
      onBack={onBack}
      action={
        <button type="button" className="icon-btn" aria-label="刷新" onClick={() => setTick((t) => t + 1)}>
          <IconRefresh />
        </button>
      }
    >
      <PlatformAccountGate
        platform="citel"
        lead="CITEL 是独立的 Moodle 站点（citel.bjtu.edu.cn/mlsv3），账号与教务系统不通用，需要单独绑定一次。"
      >
        <CitelBody key={tick} onMutated={onMutated} />
      </PlatformAccountGate>
    </AppShell>
  )
}

function CitelBody({ onMutated }: { onMutated: () => void }) {
  const [snap, setSnap] = useState<CitelSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [openCourse, setOpenCourse] = useState<number | 0>(0)
  /* DDL 导入的交互状态。转换规则与落库全在服务端（ddlDraft.ts / ddlImport.ts），
     这里只负责按钮与提示 —— 与作业平台、物理在线页共用同一套组件。 */
  const ddl = useDdlImporter('citel')

  /* 自动同步开关。默认开（老账号 settings 里没有这个字段），
     服务端的「取消导入」会把它写成 false —— 这里如实反映，用户可随时打开。 */
  const [autoSync, setAutoSync] = useState(true)
  const [autoSyncSaving, setAutoSyncSaving] = useState(false)
  useEffect(() => {
    let alive = true
    void getSettings()
      .then((s) => {
        if (alive) setAutoSync(s.ddlAutoSyncCitel !== false)
      })
      .catch(() => {
        /* 读不到设置就保持默认开；不要因为设置接口抖动影响 CITEL 作业展示 */
      })
    return () => {
      alive = false
    }
  }, [])

  const toggleAutoSync = useCallback(
    (next: boolean) => {
      setAutoSync(next)
      setAutoSyncSaving(true)
      void updateSettings({ ddlAutoSyncCitel: next })
        .catch(() => {
          setAutoSync(!next)
          ddl.setNotice({ kind: 'error', text: '自动同步开关保存失败，请稍后重试' })
        })
        .finally(() => setAutoSyncSaving(false))
    },
    [ddl]
  )

  /* 「取消导入」会让服务端关掉自动同步，这里重新读一次设置把开关拉回真实值。
     成功失败都读：失败时服务端没改，读回来仍是 true，UI 不会说谎。 */
  const refreshAutoSync = useCallback(() => {
    void getSettings()
      .then((s) => setAutoSync(s.ddlAutoSyncCitel !== false))
      .catch(() => {})
  }, [])

  const load = useCallback(async (force: boolean, preloaded?: CitelSnapshot) => {
    /* 冷启动自动更新已经拿回这份快照：直接落到首屏，不再显示一次"正在拉取"。
       取走即删，「强制刷新」仍会真正回源。 */
    if (preloaded !== undefined) {
      setSnap(preloaded)
      setError('')
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const r = await getCitelSnapshot(force)
      setSnap(r.data)
    } catch (err) {
      setSnap(null)
      setError(err instanceof Error ? err.message : 'CITEL 数据加载失败')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(false, peekWarmSnapshot<CitelSnapshot>('citel'))
  }, [load])

  /* 服务端在快照回源时可能刚把作业同步成 DDL。通知 App 层重推手机提醒与系统日历。
     只依赖 snap：onMutated 只是 bump App 的 refreshKey，不会让本页重新拉数据（无循环）。 */
  useEffect(() => {
    if (snap) onMutated()
  }, [snap])

  const groups = useMemo(() => {
    const tasks = snap?.tasks ?? []
    const shown = tasks.filter((t) => (filter === 'all' ? true : filter === 'done' ? t.submitted : !t.submitted))
    const byCourse = new Map<number, { name: string; tasks: CitelTask[] }>()
    for (const t of shown.sort(taskSort)) {
      let g = byCourse.get(t.courseId)
      if (!g) {
        g = { name: t.courseName, tasks: [] }
        byCourse.set(t.courseId, g)
      }
      g.tasks.push(t)
    }
    /* 有待交作业的课排前面，其次按课程名 */
    return [...byCourse.entries()]
      .map(([id, g]) => ({ id, ...g }))
      .sort((a, b) => {
        const pa = a.tasks.some((t) => !t.submitted) ? 0 : 1
        const pb = b.tasks.some((t) => !t.submitted) ? 0 : 1
        return pa - pb || a.name.localeCompare(b.name, 'zh-Hans-CN')
      })
  }, [snap, filter])

  const pending = (snap?.tasks ?? []).filter((t) => !t.submitted).length

  /* 可导入 DDL 的条数：未提交 + 有截止时间 + 没过期。
     口径必须与 server/src/index.ts 的 collectDdlDrafts 一致，否则会出现
     「按钮说 3 条可导入，点完提示 1 条已过期」这种自相矛盾。 */
  const ddlCandidates = (snap?.tasks ?? []).filter(
    (t) => !t.submitted && t.dueTime != null && daysUntilEpoch(t.dueTime) >= 0
  )

  if (loading && !snap) {
    return <AppState kind="loading" title="正在从 CITEL 拉取作业…" hint="首次加载会逐课查询，可能需要十几秒。" />
  }

  if (error) {
    return <AppState kind="error" title="CITEL 数据加载失败" hint={error} onRetry={() => void load(true)} retryLabel="重试" />
  }

  return (
    <>
      <div className="plat-summary">
        <span>{(snap?.courses ?? []).length} 门课</span>
        <span>{(snap?.tasks ?? []).length} 项作业</span>
        <span className={pending > 0 ? 'is-warn' : ''}>{pending} 项待完成</span>
        <button type="button" className="btn btn-ghost btn-sm plat-summary-force" onClick={() => void load(true)} disabled={loading}>
          {loading ? '刷新中…' : '强制刷新'}
        </button>
      </div>

      {/* 自动同步提示 + 手动兜底入口。
          服务端在快照回源成功时已经把作业同步成 DDL 了（见 index.ts autoSyncCitelDdl），
          这里的按钮是兜底：自动同步被关掉、或者上一次同步失败时用它补一次。 */}
      <div className="citel-ddl-toggle">
        <Switch checked={autoSync} onChange={toggleAutoSync} label="自动把 CITEL 作业同步为 DDL" disabled={autoSyncSaving} />
        <span>自动同步为 DDL</span>
      </div>
      <p className="app-hint citel-ddl-hint">
        CITEL 作业会在数据刷新时{autoSync ? <strong>自动同步为 DDL</strong> : '暂停自动同步'}，截止时间取平台原值（老师延期会同步更新原条目）；
        已提交的作业不会导入。导入的 DDL 会随系统提醒一起排上。
      </p>
      <DdlImportAllBar importer={ddl} count={ddlCandidates.length} />
      <DdlAddNoticeBar notice={ddl.notice} onClose={() => ddl.setNotice(null)} />

      <div className="chip-row">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={`chip${filter === f.key ? ' is-on' : ''}`}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
          </button>
        ))}
      </div>

      {groups.length === 0 && (
        <AppState kind="empty" title={filter === 'all' ? 'CITEL 上没有查到作业' : '没有符合条件的作业'} hint="换一个筛选条件，或点「强制刷新」重新拉取。" />
      )}

      {groups.map((g) => {
        const open = openCourse === g.id
        return (
          <section className="plat-group" key={g.id}>
            <button type="button" className="plat-group-head" onClick={() => setOpenCourse(open ? 0 : g.id)}>
              <span className="plat-group-name">{g.name}</span>
              <span className="plat-group-meta">{g.tasks.length} 项</span>
            </button>
            {open &&
              g.tasks.map((t) => {
                /* 评审 M11：外链在**渲染时**再过一遍白名单。
                   服务端已经把抓来的 href 收敛成 http(s)，但还有旧缓存、
                   离线快照这些绕过去的数据源；`javascript:` 落到 href 上
                   就是一次同源脚本执行。校验不通过就不渲染成链接（标题照常显示）。 */
                const href = safeExternalUrl(t.url)
                return (
                <article className="plat-task" key={t.id}>
                  <div className="plat-task-head">
                    {href ? (
                      <a className="plat-task-title" href={href} target="_blank" rel="noreferrer">
                        {t.title}
                      </a>
                    ) : (
                      <span className="plat-task-title">{t.title}</span>
                    )}
                  </div>
                  <div className="plat-task-badges">
                    {t.programming && <span className="tag is-kind">编程练习</span>}
                    <span className={`tag ${t.submitted ? 'is-done' : 'is-pending'}`}>{t.submitted ? '已提交' : '未提交'}</span>
                    {t.grade && <span className="tag is-grade">{t.grade}</span>}
                    {t.status && <span className="tag">{t.status}</span>}
                  </div>
                  <div className="plat-task-times">
                    <span>开放：{t.openTime != null ? fmtEpoch(t.openTime) : '未注明'}</span>
                    <span className={t.dueTime != null && !t.submitted && daysUntilEpoch(t.dueTime) < 0 ? 'is-overdue' : ''}>
                      截止：{t.dueTime != null ? fmtEpoch(t.dueTime) : '未注明'}
                      {t.dueTime != null && !t.submitted && (
                        <em className="plat-due-rel">
                          {daysUntilEpoch(t.dueTime) >= 0 ? `还剩 ${daysUntilEpoch(t.dueTime)} 天` : `已截止 ${-daysUntilEpoch(t.dueTime)} 天`}
                        </em>
                      )}
                    </span>
                  </div>
                  {(t.discountTime != null || t.allowLate != null) && (
                    <div className="plat-task-late">
                      {t.discountTime != null && (
                        <span>
                          迟交至 {fmtEpoch(t.discountTime)} 扣 {t.discount != null ? `${t.discount}%` : '一定比例'}
                        </span>
                      )}
                      {t.allowLate === false && <span>不接受迟交</span>}
                    </div>
                  )}
                  {/* 已提交的作业没有 DDL 可导（它不再约束任何时间），按钮直接不渲染；
                      没有截止时间的作业导不进 DDL，也不给按钮 —— 显示一个点了只会报错的
                      按钮，比不显示更让人困惑。 */}
                  {!t.submitted && t.dueTime != null && (
                    <div className="plat-task-actions">
                      <DdlImportButton importer={ddl} source="citel" id={t.id} />
                    </div>
                  )}
                </article>
                )
              })}
          </section>
        )
      })}

      <DdlRemoveBar importer={ddl} source="citel" onRemoved={refreshAutoSync} />

      <p className="app-hint">
        数据来自 CITEL（Moodle）课程页面，服务端缓存 5 分钟；点「强制刷新」会重新向学校查询。
        作业详情与提交请点标题跳转 CITEL 原页面完成。
      </p>
    </>
  )
}
