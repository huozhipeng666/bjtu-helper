import { useState } from 'react'
import type {
  CourseEvalPublicItem,
  EvaluationTargetType,
  ReportReason,
  TeacherEvalPublicItem
} from '../types'
import {
  EVAL_MAX_REPORT_DETAIL,
  REPORT_REASON_LABELS,
  SCORE_BAND_LABEL
} from '../constants'
import { formatEvalDate } from '../lib/evalHelpers'

type ReviewItem = CourseEvalPublicItem | TeacherEvalPublicItem

interface EvalReviewCardProps {
  item: ReviewItem
  showCourseContext?: boolean
  onOpenTeacher?: (teacherKey: string) => void
  onVote: (targetType: EvaluationTargetType, id: number) => Promise<void>
  onReport: (
    targetType: EvaluationTargetType,
    id: number,
    reason: ReportReason,
    detail: string
  ) => Promise<void>
  onEditMine?: (item: ReviewItem) => void
  onDeleteMine?: (targetType: EvaluationTargetType, id: number) => Promise<void>
}

export default function EvalReviewCard({
  item,
  showCourseContext = false,
  onOpenTeacher,
  onVote,
  onReport,
  onEditMine,
  onDeleteMine
}: EvalReviewCardProps) {
  const [voting, setVoting] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [reporting, setReporting] = useState(false)
  const [reportReason, setReportReason] = useState<ReportReason>('abuse')
  const [reportDetail, setReportDetail] = useState('')
  const [submittingReport, setSubmittingReport] = useState(false)
  const [reportErr, setReportErr] = useState('')

  async function handleVote() {
    if (voting) return
    setVoting(true)
    try {
      await onVote(item.targetType, item.id)
    } finally {
      setVoting(false)
    }
  }

  async function handleDelete() {
    if (!onDeleteMine || deleting) return
    setDeleting(true)
    try {
      await onDeleteMine(item.targetType, item.id)
      setConfirmDelete(false)
    } finally {
      setDeleting(false)
    }
  }

  async function submitReport() {
    if (submittingReport) return
    setReportErr('')
    setSubmittingReport(true)
    try {
      await onReport(item.targetType, item.id, reportReason, reportDetail.trim())
      setReporting(false)
      setReportDetail('')
    } catch (e) {
      setReportErr(e instanceof Error ? e.message : '举报失败')
    } finally {
      setSubmittingReport(false)
    }
  }

  const courseName = item.targetType === 'teacher' ? item.courseName : ''

  return (
    <article className="eval-card">
      <div className="eval-card-head">
        <div className="eval-card-author">
          <span className="eval-author-name">{item.authorLabel}</span>
          {item.termLabel && <span className="eval-term-pill">{item.termLabel}</span>}
          {item.isMine && <span className="eval-mine-pill">我的</span>}
          {item.scoreBand && (
            <span className="eval-score-band">{SCORE_BAND_LABEL[item.scoreBand]}</span>
          )}
        </div>
        <span className="eval-stars" aria-label={`综合评分 ${item.overallScore} 星`}>
          ★ {item.overallScore}.0
        </span>
      </div>

      {(showCourseContext && courseName) || (!showCourseContext && item.teacherName) ? (
        <div className="eval-card-context">
          {showCourseContext && courseName && (
            <span className="eval-context-course">{courseName}</span>
          )}
          {!showCourseContext && item.teacherName && (
            onOpenTeacher ? (
              <button
                type="button"
                className="eval-teacher-link"
                onClick={() => onOpenTeacher(item.teacherKey || item.teacherName)}
              >
                授课老师：{item.teacherName} ›
              </button>
            ) : (
              <span>授课老师：{item.teacherName}</span>
            )
          )}
        </div>
      ) : null}

      <div className="eval-subscores">
        {item.targetType === 'course' ? (
          <>
            <span>综合 {item.overallScore}</span>
            <span>收获度 {item.gainScore}</span>
            <span>任务负担 {item.workloadScore}</span>
          </>
        ) : (
          <>
            <span>综合 {item.overallScore}</span>
            <span>讲课清晰 {item.clarityScore}</span>
            <span>给分友好 {item.gradingScore}</span>
          </>
        )}
      </div>

      {item.tags.length > 0 && (
        <div className="eval-tags">
          {item.tags.map((t) => (
            <span key={t} className="eval-tag-chip">{t}</span>
          ))}
        </div>
      )}

      {item.comment ? (
        <p className="eval-comment">{item.comment}</p>
      ) : (
        <p className="eval-comment is-empty">该同学仅打了星级与标签，未填写文字评语</p>
      )}

      <div className="eval-card-foot">
        <span className="eval-date">{formatEvalDate(item.createdAt)}</span>
        <div className="eval-card-actions">
          {item.isMine ? (
            item.canEditMine ? (
              confirmDelete ? (
                <>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={deleting}
                    onClick={() => void handleDelete()}
                  >
                    {deleting ? '删除中…' : '确认删除'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={deleting}
                    onClick={() => setConfirmDelete(false)}
                  >
                    取消
                  </button>
                </>
              ) : (
                <>
                  {onEditMine && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => onEditMine(item)}
                    >
                      编辑
                    </button>
                  )}
                  {onDeleteMine && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => setConfirmDelete(true)}
                    >
                      删除
                    </button>
                  )}
                </>
              )
            ) : (
              <span className="eval-lock-hint">
                {item.status === 'admin_hidden' ? '已被下架' : '已过修改期限'}
              </span>
            )
          ) : (
            <>
              <button
                type="button"
                className={`btn btn-sm ${item.votedByMe ? 'btn-primary' : 'btn-ghost'}`}
                disabled={voting}
                aria-pressed={item.votedByMe}
                onClick={() => void handleVote()}
              >
                有用{item.helpfulCount > 0 ? ` (${item.helpfulCount})` : ''}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={item.reportedByMe}
                onClick={() => {
                  setReportErr('')
                  setReporting((v) => !v)
                }}
              >
                {item.reportedByMe ? '已举报' : '举报'}
              </button>
            </>
          )}
        </div>
      </div>

      {reporting && !item.isMine && (
        <div className="eval-report-box">
          <div className="eval-report-head">举报该条评价</div>
          {reportErr && <div className="form-error" role="alert">{reportErr}</div>}
          <select
            className="select"
            value={reportReason}
            onChange={(e) => setReportReason(e.target.value as ReportReason)}
            aria-label="选择举报原因"
          >
            {(Object.keys(REPORT_REASON_LABELS) as ReportReason[]).map((k) => (
              <option key={k} value={k}>
                {REPORT_REASON_LABELS[k]}
              </option>
            ))}
          </select>
          <textarea
            className="input eval-report-input"
            rows={2}
            maxLength={EVAL_MAX_REPORT_DETAIL}
            placeholder="补充说明（选填，最多 200 字）"
            value={reportDetail}
            onChange={(e) => setReportDetail(e.target.value)}
          />
          <div className="eval-report-actions">
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={submittingReport}
              onClick={() => setReporting(false)}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={submittingReport}
              onClick={() => void submitReport()}
            >
              {submittingReport ? '提交中…' : '提交举报'}
            </button>
          </div>
        </div>
      )}
    </article>
  )
}
