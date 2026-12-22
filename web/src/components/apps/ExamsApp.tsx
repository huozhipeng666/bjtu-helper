/**
 * 考试安排（「应用」→ 学习）。
 *
 * 为什么要独立一页：考试在 DDL 列表里只是「一条任务」，看不出"这周有几门、
 * 哪天连考、教室在哪、座位号多少"。抓回来的考试本身带着日期/时间/地点/座位，
 * 按考试该有的样子排出来，比混在待办里有用得多。
 *
 * 和 DDL 的关系（**别做成两套数据**）：
 *  - 本页只读 `GET /api/exams`（MIS 抓取 + 手动添加都在这个表）；
 *  - 「加进 DDL」复用 `POST /api/exams/:id/to-task`，转过的会回写 taskId，
 *    所以按钮要能显示"已加入"而不是重复建任务；
 *  - 导出 .ics 用 `web/src/lib/icsExport.ts` 的 `examToEvents`，
 *    和「导出课表」走同一个生成器（别再写第三份 ICS 拼装）。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Exam } from '../../types'
import {
  getExams,
  examToTask,
  getSettings,
  updateSettings,
  getExamReviewSummary,
  createExamReviewPlan
} from '../../api'
import { useAbortController, isAbortError } from '../../lib/useAbortController'
import { IconRefresh } from '../../icons'
import { examWindow } from '../../lib/examWindow'
import { examToEvents, buildCalendar } from '../../lib/icsExport'
import { buildExamWallpaper, dataUrlToBlob } from '../../lib/examWallpaper'
import { saveOrShareImage } from '../../lib/shareImage'
import { saveText } from '../../lib/markdownExport'
import ExamSprintCard from '../ExamSprintCard'
import ShareImagePreview from '../ShareImagePreview'
import AppShell from './AppShell'
import AppState from './AppState'
import type { AppEntryHostProps } from './types'

/** 距离考试还有几天 → 紧迫度分组。今天/明天要单独拎出来，那是"今晚得复习"的紧急度。 */
type Bucket = 'today' | 'tomorrow' | 'week' | 'later' | 'past'

const BUCKET_META: Record<Bucket, { label: string; cls: string }> = {
  today: { label: '今天', cls: 'is-today' },
  tomorrow: { label: '明天', cls: 'is-soon' },
  week: { label: '一周内', cls: 'is-week' },
  later: { label: '更远', cls: '' },
  past: { label: '已结束', cls: 'is-past' }
}

/** 本地今天的 0 点（用本地时区，不能用 toISOString —— 会跑到 UTC 去，半夜差一天） */
function startOfToday(): Date {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

/** "2026-01-07" → 本地 0 点 Date */
function parseDay(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s.trim())
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0)
  return Number.isNaN(d.getTime()) ? null : d
}

function daysFromToday(examDate: string): number | null {
  const d = parseDay(examDate)
  if (!d) return null
  const diff = d.getTime() - startOfToday().getTime()
  return Math.round(diff / 86400000)
}

function bucketOf(examDate: string, endTime: string): Bucket {
  const n = daysFromToday(examDate)
  if (n === null) return 'later'
  if (n < 0) return 'past'
  if (n === 0) {
    /* 今天但已经考完（有结束时间且早于此刻）→ 归到"已结束"，
       否则一整天都挂在"今天"里，下午考完了晚上还在提醒 */
    if (endTime) {
      const t = /^(\d{1,2}):(\d{2})/.exec(endTime)
      if (t) {
        const end = new Date()
        end.setHours(Number(t[1]), Number(t[2]), 0, 0)
        if (end.getTime() < Date.now()) return 'past'
      }
    }
    return 'today'
  }
  if (n === 1) return 'tomorrow'
  if (n <= 7) return 'week'
  return 'later'
}

const BUCKET_ORDER: Bucket[] = ['today', 'tomorrow', 'week', 'later', 'past']

export default function ExamsApp({ onBack, onToast, refreshKey }: AppEntryHostProps) {
  const [exams, setExams] = useState<Exam[]>([])
  const [loading, setLoading] = useState(true)
  const [hidePast, setHidePast] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  /** 冲刺卡折叠态来自个人设置；读不到时保持默认折叠，写失败时回滚 */
  const [sprintCollapsed, setSprintCollapsed] = useState(true)
  /** 当前预览的壁纸：记住 showSeat，保存时重新绘制同一张图 */
  const [wallpaper, setWallpaper] = useState<{ examId: number; src: string; showSeat: boolean } | null>(null)
  /** 每场考试已安排的复习任务数（服务端按 examId 聚合，键是 id 的字符串形式） */
  const [reviewCounts, setReviewCounts] = useState<Record<string, number>>({})
  /** 正在选择提前天数的考试 id；null 表示没有展开 */
  const [reviewPicker, setReviewPicker] = useState<number | null>(null)
  const [reviewOffsets, setReviewOffsets] = useState<number[]>([7, 3, 1])
  const begin = useAbortController()

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true)
      const ac = begin()
      try {
        const [list, summary] = await Promise.all([
          getExams(ac.signal),
          getExamReviewSummary(ac.signal)
        ])
        if (ac.signal.aborted) return
        setExams(list)
        /* 计数用服务端按 examId 聚合的真实值：早期版本靠「标题前缀 + 课程名」
           近似，同名考试会互相串数、用户改过标题就漏计。 */
        setReviewCounts(summary.counts)
      } catch (e) {
        if (ac.signal.aborted || isAbortError(e)) return
        if (!silent) onToast(e instanceof Error ? e.message : '加载考试安排失败')
      } finally {
        if (!ac.signal.aborted && !silent) setLoading(false)
      }
    },
    [begin, onToast]
  )

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

  /* 折叠态单独读：它不随考试列表刷新而变，也不该被 load 的 abort 波及 */
  useEffect(() => {
    const ac = begin()
    getSettings(ac.signal)
      .then((s) => {
        if (!ac.signal.aborted) setSprintCollapsed(s.examSprintCollapsed !== false)
      })
      .catch(() => {
        /* 读不到就保持默认折叠，不为一条偏好打扰用户 */
      })
    return () => ac.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** 切换折叠态：先本地生效，写回失败再回滚 */
  const toggleSprint = useCallback(
    (next: boolean) => {
      setSprintCollapsed(next)
      updateSettings({ examSprintCollapsed: next }).catch((err) => {
        setSprintCollapsed(!next)
        onToast(err instanceof Error ? err.message : '保存展开状态失败')
      })
    },
    [onToast]
  )

  /** 生成壁纸：座位号默认关闭，有座位号时必须显式确认才放进图里 */
  const openWallpaper = (e: Exam) => {
    const showSeat = e.seat
      ? window.confirm('壁纸会包含座位号——这是可以定位到个人的信息。\n确定 = 显示座位号；取消 = 不显示（推荐）。')
      : false
    const src = buildExamWallpaper(exams, new Date(), { showSeat, examId: e.id })
    if (!src) {
      onToast('当前环境不支持生成图片')
      return
    }
    setWallpaper({ examId: e.id, src, showSeat })
  }

  /** 生成复习计划：幂等，重复点击只更新截止日 */
  const generateReview = async (e: Exam) => {
    setBusy(`review-${e.id}`)
    try {
      const r = await createExamReviewPlan(e.id, reviewOffsets)
      setReviewCounts((prev) => ({ ...prev, [String(e.id)]: r.tasks.length }))
      setReviewPicker(null)
      onToast(r.created > 0 ? `已生成 ${r.created} 项复习任务` : `复习计划已是最新（复用 ${r.reused} 项）`)
    } catch (err) {
      onToast(err instanceof Error ? err.message : '生成复习计划失败')
    } finally {
      setBusy(null)
    }
  }

  /** 切换某个提前天数的勾选 */
  const toggleOffset = (n: number) => {
    setReviewOffsets((prev) => (prev.includes(n) ? prev.filter((x) => x !== n) : [...prev, n].sort((a, b) => a - b)))
  }

  /** 保存壁纸：走系统分享/原生桥，与课表分享图同一条路径 */
  const saveWallpaper = async () => {
    if (!wallpaper) return
    setBusy('wallpaper')
    try {
      /* 直接复用预览时的 dataURL：重新绘制会因时间推进/列表刷新而产出另一张图 */
      const blob = dataUrlToBlob(wallpaper.src)
      const r = await saveOrShareImage(blob, '考试壁纸.png')
      onToast(r === 'cancelled' ? '已取消分享' : r === 'failed' ? '保存失败' : '已保存壁纸')
    } catch (err) {
      onToast(err instanceof Error ? err.message : '保存失败')
    } finally {
      setBusy(null)
    }
  }

  /** 按紧迫度分组，组内按日期+时间升序 */
  const groups = useMemo(() => {
    const map = new Map<Bucket, Exam[]>()
    for (const e of exams) {
      const b = bucketOf(e.examDate, e.endTime)
      const arr = map.get(b)
      if (arr) arr.push(e)
      else map.set(b, [e])
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => {
        const k = (x: Exam) => `${x.examDate} ${x.startTime || '99:99'}`
        return k(a).localeCompare(k(b))
      })
    }
    return BUCKET_ORDER.filter((b) => map.has(b)).map((b) => ({ bucket: b, items: map.get(b)! }))
  }, [exams])

  const visibleGroups = useMemo(
    () => (hidePast ? groups.filter((g) => g.bucket !== 'past') : groups),
    [groups, hidePast]
  )

  const upcomingCount = useMemo(
    () => exams.filter((e) => bucketOf(e.examDate, e.endTime) !== 'past').length,
    [exams]
  )

  /** 单场考试加入 DDL */
  const addToDdl = async (e: Exam) => {
    if (e.taskId) {
      onToast('这场考试已经在 DDL 里了')
      return
    }
    setBusy(`ddl-${e.id}`)
    try {
      const r = await examToTask(e.id)
      /* 回写 taskId：不回写的话按钮点了没变化，用户会以为没成功 */
      setExams((prev) => prev.map((x) => (x.id === e.id ? { ...x, taskId: r.taskId } : x)))
      onToast('已加入 DDL')
    } catch (err) {
      onToast(err instanceof Error ? err.message : '加入失败')
    } finally {
      setBusy(null)
    }
  }

  /** 全部导出为 .ics */
  const exportIcs = async () => {
    if (exams.length === 0) {
      onToast('还没有考试可以导出')
      return
    }
    setBusy('export')
    try {
      const events = examToEvents(exams)
      const cal = buildCalendar(events, '考试安排')
      const r = await saveText('考试安排.ics', cal, 'text/calendar;charset=utf-8')
      onToast(r.ok ? `已导出 ${events.length} 场考试` : '导出失败')
    } catch (err) {
      onToast(err instanceof Error ? err.message : '导出失败')
    } finally {
      setBusy(null)
    }
  }

  const renderExam = (e: Exam) => {
    const b = bucketOf(e.examDate, e.endTime)
    const meta = BUCKET_META[b]
    const w = examWindow(e)
    const n = daysFromToday(e.examDate)
    return (
      <div className={`exam-card${b === 'past' ? ' is-past' : ''}`} key={e.id}>
        <div className="exam-card-top">
          <span className={`exam-badge ${meta.cls}`}>{meta.label}</span>
          {n !== null && n >= 0 && (
            <span className="exam-countdown">{n === 0 ? '就在今天' : `${n} 天后`}</span>
          )}
          {e.source === 'manual' && <span className="exam-src">手动添加</span>}
        </div>
        <div className="exam-course">{e.courseName || '未命名考试'}</div>
        <div className="exam-meta">
          <span>
            {e.examDate}
            {e.startTime ? ` ${e.startTime}` : ''}
            {e.endTime ? `–${e.endTime}` : ''}
            {!e.startTime && ' （时间待定）'}
            {w?.endEstimated && e.startTime && ' （结束时间推算）'}
          </span>
          {e.location && <span>· {e.location}</span>}
          {e.seat && <span>· 座位 {e.seat}</span>}
        </div>
        {e.note && <div className="exam-note">{e.note}</div>}
        <div className="exam-acts">
          {(() => {
            /* 这枚按钮的两种禁用态语义完全不同：
               ① 正在添加 —— 等就好；② 已经加过 —— 再点也没用，要去 DDL 里改。
               纯 disabled 时读屏只念"不可用"，用户无法判断该等还是该去别处操作，
               所以把原因并进可访问名（aria-label 会覆盖可见文字，因此把"哪场考试"一起写上）。
               title 只给鼠标用户看同一个原因。 */
            const busyThis = busy === `ddl-${e.id}`
            const done = !!e.taskId
            const hint = done ? '这场考试已在 DDL 里，去「DDL」页查看或修改' : busyThis ? '正在添加，请稍候' : ''
            return (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busyThis || done}
                onClick={() => void addToDdl(e)}
                aria-label={hint ? `${e.courseName || '这场考试'} · ${hint}` : undefined}
                title={hint || undefined}
              >
                {done ? '已加入 DDL' : busyThis ? '添加中…' : '加入 DDL'}
              </button>
            )
          })()}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => openWallpaper(e)}
          >
            生成壁纸
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy === `review-${e.id}`}
            onClick={() => setReviewPicker((v) => (v === e.id ? null : e.id))}
          >
            {busy === `review-${e.id}` ? '生成中…' : `复习计划${reviewCounts[e.id] ? ` (${reviewCounts[e.id]})` : ''}`}
          </button>
        </div>
        {reviewPicker === e.id && (
          <div className="exam-acts" style={{ marginTop: 8, gap: 6 }}>
            <span style={{ fontSize: 12, color: 'var(--text-2)' }}>提前天数：</span>
            {[7, 3, 1, 14, 30].map((n) => (
              <button
                key={n}
                type="button"
                className={`chip${reviewOffsets.includes(n) ? ' active' : ''}`}
                style={{ fontSize: 12, padding: '2px 9px', cursor: 'pointer' }}
                aria-pressed={reviewOffsets.includes(n)}
                onClick={() => toggleOffset(n)}
              >
                {n} 天
              </button>
            ))}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ fontSize: 12 }}
              disabled={reviewOffsets.length === 0 || busy === `review-${e.id}`}
              onClick={() => void generateReview(e)}
            >
              生成
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <AppShell
      title="考试安排"
      onBack={onBack}
      action={
        <button type="button" className="icon-btn" onClick={() => void load()} aria-label="刷新">
          <IconRefresh size={19} />
        </button>
      }
      lead={
        <>
          考试数据在「应用 → 数据同步」时从教务一并拉取。
          {exams.length > 0 && ` 目前有 ${upcomingCount} 场未结束。`}
        </>
      }
    >
      {loading ? (
        <AppState kind="loading" title="正在加载考试安排…" />
      ) : exams.length === 0 ? (
        <AppState
          kind="empty"
          title="还没有考试安排"
          hint="到「应用 → 数据同步」用学号登录一次即可拉取本学期考试。教务通常期中前后才公布。"
        />
      ) : (
        <>
          <ExamSprintCard
            exams={exams}
            now={new Date()}
            collapsed={sprintCollapsed}
            onToggleCollapsed={toggleSprint}
            onWallpaper={openWallpaper}
            reviewCount={(id) => reviewCounts[id] ?? 0}
          />
          <div className="exam-toolbar">
            <label className="hw-check">
              <input
                type="checkbox"
                checked={hidePast}
                onChange={(e) => setHidePast(e.target.checked)}
              />
              隐藏已结束
            </label>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy === 'export'}
              onClick={() => void exportIcs()}
              /* 可见文案已经变成「导出中…」，读屏能收到；补的这句是给鼠标用户的悬浮提示，
                 说明"为什么现在点不动、要等多久"。没有更好的行动可给（只能等），
                 所以不编造"请先…"，只如实说明正在进行。 */
              title={busy === 'export' ? '正在打包并保存文件，请不要重复点击' : undefined}
            >
              {busy === 'export' ? '导出中…' : '导出 .ics'}
            </button>
          </div>
          {visibleGroups.length === 0 ? (
            <AppState
              kind="empty"
              title="没有未结束的考试"
              hint="取消上面的「隐藏已结束」可以看到历史考试。"
            />
          ) : (
            visibleGroups.map((g) => (
              <section className="apps-group" key={g.bucket}>
                <div className="profile-section-title">
                  {BUCKET_META[g.bucket].label}
                  <span className="hw-count">{g.items.length} 场</span>
                </div>
                {g.items.map(renderExam)}
              </section>
            ))
          )}
        </>
      )}
      <ShareImagePreview
        open={wallpaper !== null}
        src={wallpaper?.src ?? ''}
        onClose={() => setWallpaper(null)}
        onSave={saveWallpaper}
      />
    </AppShell>
  )
}
