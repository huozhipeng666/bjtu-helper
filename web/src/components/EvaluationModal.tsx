import { useEffect, useMemo, useState, type FormEvent } from 'react'
import type { CourseEvaluationsResponse, UpsertEvaluationResult } from '../types'
import { upsertEvaluation } from '../api'
import {
  COURSE_EVAL_TAGS,
  EVAL_MAX_COMMENT,
  EVAL_MAX_TAGS,
  SCORE_BAND_LABEL,
  TEACHER_EVAL_TAGS
} from '../constants'
import Modal from './Modal'

interface EvaluationModalProps {
  data: CourseEvaluationsResponse
  initialTeacher?: string
  onClose: () => void
  onSaved: (res: UpsertEvaluationResult) => void
  onToast: (msg: string) => void
}

function ScorePicker({
  label,
  hint,
  value,
  onChange
}: {
  label: string
  hint?: string
  value: number
  onChange: (n: number) => void
}) {
  return (
    <div className="eval-score-row">
      <div className="eval-score-label">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </div>
      <div className="eval-score-stars" role="radiogroup" aria-label={label}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            className={`eval-star-btn${value === n ? ' is-active' : value > n ? ' is-filled' : ''}`}
            aria-pressed={value === n}
            onClick={() => onChange(n)}
          >
            {n}★
          </button>
        ))}
      </div>
    </div>
  )
}

export default function EvaluationModal({
  data,
  initialTeacher,
  onClose,
  onSaved,
  onToast
}: EvaluationModalProps) {
  const { eligibility, course } = data
  const teachers = eligibility.canReviewTeachers

  const defaultTeacher = useMemo(() => {
    if (initialTeacher && teachers.includes(initialTeacher)) return initialTeacher
    return teachers[0] ?? initialTeacher ?? ''
  }, [initialTeacher, teachers])

  const [teacherName, setTeacherName] = useState(defaultTeacher)

  const existingCourse = eligibility.myCourseReview
  const existingTeacher = teacherName ? eligibility.myTeacherReviews[teacherName] ?? null : null

  const [enableCourse, setEnableCourse] = useState<boolean>(() => {
    if (existingCourse) return true
    if (existingTeacher && !existingCourse) return false
    return true
  })
  const [enableTeacher, setEnableTeacher] = useState<boolean>(() => {
    if (existingTeacher) return true
    if (existingCourse && !existingTeacher) return false
    return Boolean(defaultTeacher)
  })

  /* 评分从量表中位（3）起步，而不是满分 5：用户不逐项调整就直接提交时，
     不会凭默认值造出一份全 5 星评价，污染课程/教师均分。修改已有评价仍原样回填。 */
  const [cOverall, setCOverall] = useState(existingCourse?.overallScore ?? 3)
  const [cGain, setCGain] = useState(existingCourse?.gainScore ?? 3)
  const [cWorkload, setCWorkload] = useState(existingCourse?.workloadScore ?? 3)
  const [cTags, setCTags] = useState<string[]>(existingCourse?.tags ?? [])
  const [cComment, setCComment] = useState(existingCourse?.comment ?? '')

  const [tOverall, setTOverall] = useState(existingTeacher?.overallScore ?? 3)
  const [tClarity, setTClarity] = useState(existingTeacher?.clarityScore ?? 3)
  const [tGrading, setTGrading] = useState(existingTeacher?.gradingScore ?? 3)
  const [tTags, setTTags] = useState<string[]>(existingTeacher?.tags ?? [])
  const [tComment, setTComment] = useState(existingTeacher?.comment ?? '')

  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  // 切换老师时必须无条件重置教师卡：否则上一位老师未提交的分数/标签/评语会串到下一位名下。
  // 有历史评价则回填，否则回到默认值；开关只在有历史评价时自动开启，其余保留用户当前意图。
  useEffect(() => {
    const rev = teacherName ? eligibility.myTeacherReviews[teacherName] ?? null : null
    setTOverall(rev?.overallScore ?? 3)
    setTClarity(rev?.clarityScore ?? 3)
    setTGrading(rev?.gradingScore ?? 3)
    setTTags(rev?.tags ?? [])
    setTComment(rev?.comment ?? '')
    if (rev) setEnableTeacher(true)
  }, [teacherName, eligibility.myTeacherReviews])

  const courseLocked = existingCourse?.status === 'admin_hidden'
  const teacherLocked = existingTeacher?.status === 'admin_hidden'

  function toggleTag(list: string[], setList: (next: string[]) => void, tag: string) {
    if (list.includes(tag)) {
      setList(list.filter((t) => t !== tag))
      return
    }
    if (list.length >= EVAL_MAX_TAGS) {
      onToast(`每张卡片最多选 ${EVAL_MAX_TAGS} 个标签`)
      return
    }
    setList([...list, tag])
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setError('')

    const submitCourse = enableCourse && !courseLocked
    const submitTeacher = enableTeacher && Boolean(teacherName.trim()) && !teacherLocked

    if (!submitCourse && !submitTeacher) {
      setError('请至少开启并填写「课程评价」或「授课老师评价」中的一项')
      return
    }

    setSubmitting(true)
    try {
      const res = await upsertEvaluation({
        courseCode: course.courseCode || undefined,
        courseName: course.displayName || course.courseKey,
        teacherName: teacherName.trim() || undefined,
        termKey: eligibility.termKey || undefined,
        termLabel: eligibility.termLabel || undefined,
        courseReview: submitCourse
          ? {
              overallScore: cOverall,
              gainScore: cGain,
              workloadScore: cWorkload,
              tags: cTags,
              comment: cComment.trim()
            }
          : null,
        teacherReview: submitTeacher
          ? {
              overallScore: tOverall,
              clarityScore: tClarity,
              gradingScore: tGrading,
              tags: tTags,
              comment: tComment.trim()
            }
          : null
      })
      onSaved(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交评价失败，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Modal
      open
      title={`评价 · ${course.displayName}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" disabled={submitting} onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            form="eval-upsert-form"
            className="btn btn-primary"
            disabled={submitting}
          >
            {submitting ? '提交中…' : existingCourse || existingTeacher ? '保存修改' : '发布匿名评价'}
          </button>
        </>
      }
    >
      <form id="eval-upsert-form" className="eval-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="eval-anon-note">
          全站强制匿名展示为「匿名同学」
          {eligibility.termLabel ? ` · 学期：${eligibility.termLabel}` : ''}
          {eligibility.autoScoreBand
            ? ` · 结课已自动关联${SCORE_BAND_LABEL[eligibility.autoScoreBand]}`
            : ' · 结课且出分后将自动附带脱敏成绩分段'}
        </div>

        {teachers.length > 1 && (
          <div className="field">
            <label>选择授课老师</label>
            <select
              className="select"
              value={teacherName}
              onChange={(e) => setTeacherName(e.target.value)}
            >
              {teachers.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
        )}

        {error && (
          <div className="form-error" role="alert">
            {error}
          </div>
        )}

        <section className="eval-form-card card">
          <label className="eval-card-toggle">
            <input
              type="checkbox"
              checked={enableCourse && !courseLocked}
              disabled={courseLocked}
              onChange={(e) => setEnableCourse(e.target.checked)}
            />
            <span>评价课程本身</span>
            {courseLocked && <small className="eval-locked-tip">原评价已被管理员下架，不可修改</small>}
          </label>

          {enableCourse && !courseLocked && (
            <div className="eval-form-body">
              <ScorePicker label="综合星级" value={cOverall} onChange={setCOverall} />
              <ScorePicker label="收获度" value={cGain} onChange={setCGain} />
              <ScorePicker label="任务负担" hint="1=轻松 5=较重" value={cWorkload} onChange={setCWorkload} />

              <div className="eval-tags-block">
                <div className="eval-tags-label">
                  课程标签（最多 {EVAL_MAX_TAGS} 个，已选 {cTags.length}/{EVAL_MAX_TAGS}）
                </div>
                <div className="chip-row">
                  {COURSE_EVAL_TAGS.map((tag) => {
                    const on = cTags.includes(tag)
                    return (
                      <button
                        key={tag}
                        type="button"
                        className={`chip${on ? ' is-on' : ''}`}
                        aria-pressed={on}
                        onClick={() => toggleTag(cTags, setCTags, tag)}
                      >
                        {tag}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="field" style={{ marginBottom: 0 }}>
                <label>课程评语（选填，{cComment.length}/{EVAL_MAX_COMMENT}）</label>
                <textarea
                  className="input"
                  rows={3}
                  maxLength={EVAL_MAX_COMMENT}
                  placeholder="可聊聊课程内容、作业实验量、考核方式或选课建议（请勿含个人联系方式）"
                  value={cComment}
                  onChange={(e) => setCComment(e.target.value)}
                />
              </div>
            </div>
          )}
        </section>

        <section className="eval-form-card card">
          <label className="eval-card-toggle">
            <input
              type="checkbox"
              checked={enableTeacher && Boolean(teacherName.trim()) && !teacherLocked}
              disabled={!teacherName.trim() || teacherLocked}
              onChange={(e) => setEnableTeacher(e.target.checked)}
            />
            <span>评价授课老师{teacherName ? `（${teacherName}）` : ''}</span>
            {!teacherName.trim() && <small className="eval-locked-tip">暂无老师信息</small>}
            {teacherLocked && <small className="eval-locked-tip">原评价已被管理员下架，不可修改</small>}
          </label>

          {enableTeacher && teacherName.trim() && !teacherLocked && (
            <div className="eval-form-body">
              <ScorePicker label="综合满意度" value={tOverall} onChange={setTOverall} />
              <ScorePicker label="讲课清晰度" value={tClarity} onChange={setTClarity} />
              <ScorePicker label="给分友好度" value={tGrading} onChange={setTGrading} />

              <div className="eval-tags-block">
                <div className="eval-tags-label">
                  教师标签（最多 {EVAL_MAX_TAGS} 个，已选 {tTags.length}/{EVAL_MAX_TAGS}）
                </div>
                <div className="chip-row">
                  {TEACHER_EVAL_TAGS.map((tag) => {
                    const on = tTags.includes(tag)
                    return (
                      <button
                        key={tag}
                        type="button"
                        className={`chip${on ? ' is-on' : ''}`}
                        aria-pressed={on}
                        onClick={() => toggleTag(tTags, setTTags, tag)}
                      >
                        {tag}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="field" style={{ marginBottom: 0 }}>
                <label>老师评语（选填，{tComment.length}/{EVAL_MAX_COMMENT}）</label>
                <textarea
                  className="input"
                  rows={3}
                  maxLength={EVAL_MAX_COMMENT}
                  placeholder="可客观分享授课风格、点名情况、答疑与给分感受"
                  value={tComment}
                  onChange={(e) => setTComment(e.target.value)}
                />
              </div>
            </div>
          )}
        </section>
      </form>
    </Modal>
  )
}
