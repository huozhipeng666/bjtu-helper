import { useCallback, useEffect, useState } from 'react'
import type {
  CourseEvaluationsResponse,
  EvaluationSort,
  EvaluationTargetType,
  ReportReason,
  TeacherEvaluationsResponse,
  TeacherEvalPublicItem
} from '../types'
import {
  deleteEvaluation,
  getCourseEvaluations,
  getTeacherEvaluations,
  reportEvaluation,
  toggleEvaluationVote
} from '../api'
import { useAbortController, isAbortError } from '../lib/useAbortController'
import Modal from './Modal'
import EvalReviewCard from './EvalReviewCard'

interface TeacherReviewsModalProps {
  teacherName: string
  initialCourseKey?: string
  refreshTick?: number
  onEditMine?: (data: CourseEvaluationsResponse, teacherKey: string) => void
  onClose: () => void
  onToast: (msg: string) => void
}

const PAGE_SIZE = 20

export default function TeacherReviewsModal({
  teacherName,
  initialCourseKey = '',
  refreshTick = 0,
  onEditMine,
  onClose,
  onToast
}: TeacherReviewsModalProps) {
  const [courseKey, setCourseKey] = useState(initialCourseKey)
  const [sort, setSort] = useState<EvaluationSort>('helpful')
  const [data, setData] = useState<TeacherEvaluationsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const begin = useAbortController()

  const load = useCallback(async () => {
    const ac = begin()
    setLoading(true)
    setError('')
    try {
      const res = await getTeacherEvaluations(
        {
          teacherKey: teacherName,
          courseKey: courseKey || undefined,
          sort,
          limit: PAGE_SIZE,
          offset: 0
        },
        ac.signal
      )
      if (ac.signal.aborted) return
      setData(res)
    } catch (e) {
      if (ac.signal.aborted || isAbortError(e)) return
      setError(e instanceof Error ? e.message : '加载教师口碑失败')
    } finally {
      if (!ac.signal.aborted) setLoading(false)
    }
  }, [begin, teacherName, courseKey, sort])

  useEffect(() => {
    void load()
  }, [load, refreshTick])

  async function handleLoadMore() {
    if (!data || loadingMore || data.items.length >= data.total) return
    setLoadingMore(true)
    try {
      const next = await getTeacherEvaluations({
        teacherKey: teacherName,
        courseKey: courseKey || undefined,
        sort,
        limit: PAGE_SIZE,
        offset: data.items.length
      })
      setData((prev) => {
        if (!prev) return next
        const seen = new Set(prev.items.map((x) => x.id))
        return {
          ...next,
          items: [...prev.items, ...next.items.filter((x) => !seen.has(x.id))]
        }
      })
    } catch (e) {
      onToast(e instanceof Error ? e.message : '加载更多失败')
    } finally {
      setLoadingMore(false)
    }
  }

  async function handleVote(targetType: EvaluationTargetType, id: number) {
    try {
      const r = await toggleEvaluationVote(targetType, id)
      setData((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) =>
                it.id === id ? { ...it, votedByMe: r.voted, helpfulCount: r.helpfulCount } : it
              )
            }
          : prev
      )
    } catch (e) {
      onToast(e instanceof Error ? e.message : '操作失败')
    }
  }

  async function handleReport(
    targetType: EvaluationTargetType,
    id: number,
    reason: ReportReason,
    detail: string
  ) {
    const r = await reportEvaluation(targetType, id, { reason, detail })
    onToast(r.status === 'auto_hidden' ? '已举报，该条评价因多人举报已自动折叠' : '举报已提交')
    await load()
  }

  async function handleDelete(targetType: EvaluationTargetType, id: number) {
    try {
      await deleteEvaluation(targetType, id)
      onToast('已删除评价')
      await load()
    } catch (e) {
      onToast(e instanceof Error ? e.message : '删除失败')
    }
  }

  async function handleEditMine(item: TeacherEvalPublicItem) {
    if (!onEditMine) return
    try {
      /* 编辑表单需要课程维度的资格数据（时间窗 / 成绩分段 / 我的评价回显），
         教师评价条目自带课程标识，按它取回即可，不必绕回课表详情。 */
      const data = await getCourseEvaluations({
        courseCode: item.courseCode || undefined,
        courseName: item.courseName,
        teacher: item.teacherName,
        termKey: item.termKey || undefined
      })
      onEditMine(data, item.teacherKey)
    } catch (e) {
      onToast(e instanceof Error ? e.message : '加载评价资料失败')
    }
  }

  return (
    <Modal
      open
      title={`${data?.teacher.teacherName || teacherName} · 授课口碑`}
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          关闭
        </button>
      }
    >
      {loading && <div className="eval-state-box">正在加载老师口碑…</div>}
      {error && <div className="form-error" role="alert">{error}</div>}

      {data && (
        <>
          <div className="eval-summary-card card">
            <div className="eval-summary-main">
              <div className="eval-summary-score">
                <span className="eval-summary-num">
                  {data.summary.count > 0 ? data.summary.avgOverall.toFixed(1) : '—'}
                </span>
                <span className="eval-summary-unit">
                  {data.summary.count > 0 ? `共 ${data.summary.count} 条评价` : '暂无评价'}
                </span>
              </div>
              {data.summary.count > 0 && (
                <div className="eval-summary-dims">
                  <span>讲课清晰 {data.summary.avgClarity.toFixed(1)}</span>
                  <span>给分友好 {data.summary.avgGrading.toFixed(1)}</span>
                </div>
              )}
            </div>

            {data.summary.topTags.length > 0 && (
              <div className="eval-tags" style={{ marginTop: 10 }}>
                {data.summary.topTags.map((t) => (
                  <span key={t.tag} className="eval-tag-chip">
                    {t.tag} · {t.count}
                  </span>
                ))}
              </div>
            )}
          </div>

          {data.summary.courses.length > 1 && (
            <div className="chip-row" style={{ marginTop: 10 }}>
              <button
                type="button"
                className={`chip${courseKey === '' ? ' is-on' : ''}`}
                onClick={() => setCourseKey('')}
              >
                全部课程 ({data.summary.count})
              </button>
              {data.summary.courses.map((c) => (
                <button
                  key={c.courseKey}
                  type="button"
                  className={`chip${courseKey === c.courseKey ? ' is-on' : ''}`}
                  onClick={() => setCourseKey(c.courseKey)}
                >
                  {c.courseName} · ★{c.avgOverall.toFixed(1)} ({c.count})
                </button>
              ))}
            </div>
          )}

          <div className="eval-list-bar">
            <span className="eval-list-count">共 {data.total} 条匹配评价</span>
            <select
              className="select eval-sort-select"
              value={sort}
              aria-label="排序方式"
              onChange={(e) => setSort(e.target.value as EvaluationSort)}
            >
              <option value="helpful">最有用</option>
              <option value="newest">最新发布</option>
            </select>
          </div>

          {data.items.length === 0 ? (
            <div className="eval-state-box">该筛选下暂无评价记录。</div>
          ) : (
            <div className="eval-list">
              {data.items.map((it) => (
                <EvalReviewCard
                  key={`tr-${it.id}`}
                  item={it}
                  showCourseContext
                  onVote={handleVote}
                  onReport={handleReport}
                  onEditMine={it.isMine && it.canEditMine ? () => void handleEditMine(it) : undefined}
                  onDeleteMine={handleDelete}
                />
              ))}
              {data.items.length < data.total && (
                <button
                  type="button"
                  className="btn btn-ghost btn-block"
                  disabled={loadingMore}
                  onClick={() => void handleLoadMore()}
                >
                  {loadingMore ? '加载中…' : `加载更多（共 ${data.total} 条）`}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </Modal>
  )
}
