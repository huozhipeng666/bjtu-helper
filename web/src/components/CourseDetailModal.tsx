import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  Course,
  CourseEvaluationsResponse,
  EvaluationSort,
  EvaluationTargetType,
  ReportReason
} from '../types'
import {
  deleteEvaluation,
  getCourseEvaluations,
  reportEvaluation,
  toggleEvaluationVote
} from '../api'
import { useAbortController, isAbortError } from '../lib/useAbortController'
import { weekdayCN } from '../lib/date'
import { compressWeeks } from '../lib/weeks'
import {
  cleanGradeDisplayName,
  gradeTermIdentity,
  splitTeacherNames,
  type CourseDetailSubject
} from '../lib/evalHelpers'
import { SCORE_BAND_LABEL } from '../constants'
import Modal from './Modal'
import EvalReviewCard from './EvalReviewCard'

interface CourseDetailModalProps {
  subject: CourseDetailSubject
  isGuest: boolean
  refreshTick: number
  onClose: () => void
  onEditCourse?: (course: Course) => void
  onOpenEvaluate: (data: CourseEvaluationsResponse, preselectTeacher?: string) => void
  onOpenTeacher: (teacherName: string, courseKey?: string) => void
  onRequireLogin: () => void
  onToast: (msg: string) => void
}

type ReviewTab = 'course' | 'teacher'

const PAGE_SIZE = 20

export default function CourseDetailModal({
  subject,
  isGuest,
  refreshTick,
  onClose,
  onEditCourse,
  onOpenEvaluate,
  onOpenTeacher,
  onRequireLogin,
  onToast
}: CourseDetailModalProps) {
  const [tab, setTab] = useState<ReviewTab>('course')
  const [sort, setSort] = useState<EvaluationSort>('helpful')
  const [data, setData] = useState<CourseEvaluationsResponse | null>(null)
  const [loading, setLoading] = useState(!isGuest)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const begin = useAbortController()

  const queryParams = useMemo(() => {
    if (subject.source === 'course') {
      const c = subject.course
      return {
        courseCode: c.courseCode || undefined,
        courseName: c.name,
        teacher: c.teacher || undefined,
        termKey: c.term || subject.termId || undefined,
        displayName: c.name
      }
    }
    const g = subject.grade
    const t = gradeTermIdentity(g.courseYear, g.semester)
    return {
      courseCode: g.courseCode || undefined,
      courseName: cleanGradeDisplayName(g.courseName),
      teacher: g.courseTeacher || undefined,
      termKey: t.termKey || undefined,
      displayName: cleanGradeDisplayName(g.courseName)
    }
  }, [subject])

  const load = useCallback(async () => {
    if (isGuest) {
      setData(null)
      setLoading(false)
      setError('')
      return
    }
    const ac = begin()
    setLoading(true)
    setError('')
    try {
      const res = await getCourseEvaluations(
        {
          courseCode: queryParams.courseCode,
          courseName: queryParams.courseName,
          teacher: queryParams.teacher,
          termKey: queryParams.termKey,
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
      setError(e instanceof Error ? e.message : '加载课程评价失败')
    } finally {
      if (!ac.signal.aborted) setLoading(false)
    }
  }, [isGuest, begin, queryParams, sort])

  useEffect(() => {
    void load()
  }, [load, refreshTick])

  async function handleLoadMore() {
    if (!data || loadingMore) return
    const isCourseTab = tab === 'course'
    const loaded = isCourseTab ? data.items.length : data.teacherItems.length
    const total = isCourseTab ? data.total : data.teacherTotal
    if (loaded >= total) return
    setLoadingMore(true)
    try {
      const next = await getCourseEvaluations({
        courseCode: queryParams.courseCode,
        courseName: queryParams.courseName,
        teacher: queryParams.teacher,
        termKey: queryParams.termKey,
        sort,
        limit: PAGE_SIZE,
        offset: loaded
      })
      /* 只追加当前 Tab 的列表：用 ...prev 保留另一 Tab 已加载的数据和本地点赞/举报标记，
         避免整对象替换把「老师评价」里已加载的条目打回第一页。 */
      setData((prev) => {
        if (!prev) return next
        if (isCourseTab) {
          const seen = new Set(prev.items.map((x) => x.id))
          return {
            ...prev,
            items: [...prev.items, ...next.items.filter((x) => !seen.has(x.id))],
            total: next.total
          }
        }
        const seen = new Set(prev.teacherItems.map((x) => x.id))
        return {
          ...prev,
          teacherItems: [...prev.teacherItems, ...next.teacherItems.filter((x) => !seen.has(x.id))],
          teacherTotal: next.teacherTotal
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
      setData((prev) => {
        if (!prev) return prev
        if (targetType === 'course') {
          return {
            ...prev,
            items: prev.items.map((it) =>
              it.id === id ? { ...it, votedByMe: r.voted, helpfulCount: r.helpfulCount } : it
            )
          }
        }
        return {
          ...prev,
          teacherItems: prev.teacherItems.map((it) =>
            it.id === id ? { ...it, votedByMe: r.voted, helpfulCount: r.helpfulCount } : it
          )
        }
      })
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
    onToast(r.status === 'auto_hidden' ? '已举报，该条评价因多人举报已自动折叠' : '举报已提交，感谢反馈')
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

  const teacherNames = useMemo(() => {
    const raw =
      subject.source === 'course' ? subject.course.teacher : subject.grade.courseTeacher
    const list = splitTeacherNames(raw)
    if (list.length > 0) return list
    return data?.eligibility.canReviewTeachers ?? []
  }, [subject, data?.eligibility.canReviewTeachers])

  const hasMyReview = Boolean(
    data?.eligibility.myCourseReview ||
      (data?.eligibility.myTeacherReviews &&
        Object.keys(data.eligibility.myTeacherReviews).length > 0)
  )

  const courseMeta = useMemo(() => {
    if (subject.source === 'course') {
      const c = subject.course
      const weekStr =
        c.weeks && c.weeks.length > 0
          ? `${compressWeeks(c.weeks)} 周`
          : `${c.weekStart}-${c.weekEnd} 周`
      return {
        code: c.courseCode || data?.course.courseCode || '',
        lines: [
          `${weekdayCN(c.dayOfWeek)} 第 ${c.startPeriod}-${c.endPeriod} 节`,
          c.location ? `地点：${c.location}` : '',
          `周次：${weekStr}`,
          c.credits != null ? `${c.credits} 学分` : ''
        ].filter(Boolean),
        gradingPolicy: c.gradingPolicy || '',
        sourceBadge:
          c.source === 'bksy' || c.source === 'aa' ? '教务导入' : c.source === 'photo' ? '拍照导入' : '手动添加'
      }
    }
    const g = subject.grade
    const termInfo = gradeTermIdentity(g.courseYear, g.semester)
    const scoreDisp = g.courseScore !== null ? `${g.courseScore} 分` : g.scoreText || '—'
    return {
      code: g.courseCode || data?.course.courseCode || '',
      lines: [
        termInfo.termLabel,
        `我的成绩：${scoreDisp}`,
        g.courseCredits !== null ? `${g.courseCredits} 学分` : ''
      ].filter(Boolean),
      gradingPolicy: g.detail || '',
      sourceBadge: '教务成绩'
    }
  }, [subject, data?.course.courseCode])

  const win = data?.eligibility.window
  const canOpenForm = Boolean(data && data.eligibility.verified && win?.canCreate)
  const evalBtnLabel = !win
    ? '加载评价状态…'
    : !data?.eligibility.verified
      ? '暂不可评价'
      : win.phase === 'before_open'
        ? '尚未开放评价'
        : win.phase === 'expired'
          ? hasMyReview
            ? '修改期限已过'
            : '评价已截止'
          : hasMyReview
            ? '修改我的评价'
            : '写评价'

  return (
    <Modal
      open
      title={data?.course.displayName || queryParams.displayName}
      onClose={onClose}
      footer={
        <>
          {subject.source === 'course' && onEditCourse && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                onClose()
                onEditCourse(subject.course)
              }}
            >
              编辑课程
            </button>
          )}
          {!isGuest && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={!canOpenForm}
              onClick={() => {
                if (data) onOpenEvaluate(data, teacherNames[0])
              }}
            >
              {evalBtnLabel}
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="eval-detail-meta card">
        <div className="eval-detail-badges">
          <span className="eval-source-pill">{courseMeta.sourceBadge}</span>
          {courseMeta.code && <span className="eval-code-pill">{courseMeta.code}</span>}
          {data?.eligibility.autoScoreBand && (
            <span className="eval-score-band">
              已绑定{SCORE_BAND_LABEL[data.eligibility.autoScoreBand]}
            </span>
          )}
        </div>
        <div className="eval-detail-lines">
          {courseMeta.lines.map((line, i) => (
            <span key={i}>{line}</span>
          ))}
        </div>
        {teacherNames.length > 0 && (
          <div className="eval-teacher-row">
            <span className="eval-teacher-label">授课教师：</span>
            {teacherNames.map((t) => (
              <button
                key={t}
                type="button"
                className="btn btn-soft btn-sm"
                onClick={() => {
                  if (isGuest) {
                    onClose()
                    onRequireLogin()
                    return
                  }
                  onOpenTeacher(t, data?.course.courseKey || queryParams.courseName)
                }}
              >
                {t} · 看老师口碑 ›
              </button>
            ))}
          </div>
        )}
        {courseMeta.gradingPolicy && (
          <div className="eval-grading-note">{courseMeta.gradingPolicy}</div>
        )}
      </div>

      {isGuest ? (
        <div className="eval-guest-card card">
          <div className="eval-guest-title">登录后查看全站匿名评价</div>
          <p className="eval-guest-sub">
            所有评价仅向真实登录账号开放阅读与发表；通过教务导入课表或同步成绩后即可对课程和老师评分。
          </p>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => {
              onClose()
              onRequireLogin()
            }}
          >
            登录 / 注册
          </button>
        </div>
      ) : (
        <>
          {loading && <div className="eval-state-box">正在加载课程口碑…</div>}
          {error && <div className="form-error" role="alert">{error}</div>}

          {data && (
            <>
              {win && win.phase !== 'open' && win.reason && (
                <div className="eval-window-hint" role="status">
                  {win.reason}
                </div>
              )}
              {win?.phase === 'open' && win.editDeadline && (
                <div className="eval-window-ok">
                  评价已开放 · 可在本学期及结课后（截止 {win.editDeadline}）修改或删除
                </div>
              )}

              <div className="eval-summary-card card">
                <div className="eval-summary-main">
                  <div className="eval-summary-score">
                    <span className="eval-summary-num">
                      {data.summary.count > 0 ? data.summary.avgOverall.toFixed(1) : '—'}
                    </span>
                    <span className="eval-summary-unit">
                      {data.summary.count > 0 ? `${data.summary.count} 条课程评价` : '暂无课程评价'}
                    </span>
                  </div>
                  {data.summary.count > 0 && (
                    <div className="eval-summary-dims">
                      <span>收获度 {data.summary.avgGain.toFixed(1)}</span>
                      <span>任务负担 {data.summary.avgWorkload.toFixed(1)}</span>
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

                <div className="eval-grading-note">
                  统计口径：该课程全部学期的公开评价（不随上方学期筛选变化）
                </div>

                {data.teacherSummaries.length > 0 && (
                  <div className="eval-teacher-summaries">
                    <div className="eval-mini-title">按授课教师口碑</div>
                    <div className="eval-teacher-pills">
                      {data.teacherSummaries.map((ts) => (
                        <button
                          key={ts.teacherKey}
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => onOpenTeacher(ts.teacherKey, data.course.courseKey)}
                        >
                          {ts.teacherName} ★{ts.avgOverall.toFixed(1)} ({ts.count})
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="eval-list-bar">
                <div className="filter-tabs" role="tablist" aria-label="评价维度">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'course'}
                    className={`filter-tab${tab === 'course' ? ' active' : ''}`}
                    onClick={() => setTab('course')}
                  >
                    课程评价 ({data.summary.count})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab === 'teacher'}
                    className={`filter-tab${tab === 'teacher' ? ' active' : ''}`}
                    onClick={() => setTab('teacher')}
                  >
                    老师评价 ({data.teacherTotal})
                  </button>
                </div>
                <select
                  className="select eval-sort-select"
                  value={sort}
                  aria-label="评价排序"
                  onChange={(e) => setSort(e.target.value as EvaluationSort)}
                >
                  <option value="helpful">最有用</option>
                  <option value="newest">最新发布</option>
                </select>
              </div>

              {tab === 'course' ? (
                data.items.length === 0 ? (
                  <div className="eval-state-box">
                    还没有同学评价这门课{canOpenForm ? '，点下方「写评价」抢个沙发' : ''}。
                  </div>
                ) : (
                  <div className="eval-list">
                    {data.items.map((it) => (
                      <EvalReviewCard
                        key={`c-${it.id}`}
                        item={it}
                        onOpenTeacher={(tk) => onOpenTeacher(tk, data.course.courseKey)}
                        onVote={handleVote}
                        onReport={handleReport}
                        onEditMine={() => onOpenEvaluate(data, it.teacherKey || teacherNames[0])}
                        onDeleteMine={handleDelete}
                      />
                    ))}
                  </div>
                )
              ) : data.teacherItems.length === 0 ? (
                <div className="eval-state-box">还没有同学评价这门课的授课老师。</div>
              ) : (
                <div className="eval-list">
                  {data.teacherItems.map((it) => (
                    <EvalReviewCard
                      key={`t-${it.id}`}
                      item={it}
                      onOpenTeacher={(tk) => onOpenTeacher(tk, data.course.courseKey)}
                      onVote={handleVote}
                      onReport={handleReport}
                      onEditMine={() => onOpenEvaluate(data, it.teacherKey)}
                      onDeleteMine={handleDelete}
                    />
                  ))}
                </div>
              )}

              {(tab === 'course'
                ? data.items.length < data.total
                : data.teacherItems.length < data.teacherTotal) && (
                <button
                  type="button"
                  className="btn btn-ghost btn-block"
                  disabled={loadingMore}
                  onClick={() => void handleLoadMore()}
                >
                  {loadingMore
                    ? '加载中…'
                    : `加载更多（共 ${tab === 'course' ? data.total : data.teacherTotal} 条）`}
                </button>
              )}
            </>
          )}
        </>
      )}
    </Modal>
  )
}
