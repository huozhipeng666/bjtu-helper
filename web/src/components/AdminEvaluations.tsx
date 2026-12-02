import { useCallback, useEffect, useState } from 'react'
import type {
  EvaluationReportItem,
  EvaluationTargetType,
  ModerationAction
} from '../types'
import { getAdminEvaluationReports, moderateAdminEvaluation } from '../api'
import {
  EVAL_MAX_MODERATION_NOTE,
  EVAL_STATUS_LABEL,
  REPORT_REASON_LABELS
} from '../constants'
import { useAbortController, isAbortError } from '../lib/useAbortController'
import { fmtAgo } from '../lib/date'
import Modal from './Modal'

type ReportStatusFilter = 'open' | 'dismissed' | 'actioned'

const STATUS_OPTS: { v: ReportStatusFilter; label: string }[] = [
  { v: 'open', label: '待处理举报' },
  { v: 'actioned', label: '已下架' },
  { v: 'dismissed', label: '已驳回' }
]

const TARGET_OPTS: { v: '' | EvaluationTargetType; label: string }[] = [
  { v: '', label: '全部维度' },
  { v: 'course', label: '课程评价' },
  { v: 'teacher', label: '教师评价' }
]

interface AdminEvaluationsProps {
  onChanged?: () => void
}

export default function AdminEvaluations({ onChanged }: AdminEvaluationsProps) {
  const [status, setStatus] = useState<ReportStatusFilter>('open')
  const [targetType, setTargetType] = useState<'' | EvaluationTargetType>('')
  const [items, setItems] = useState<EvaluationReportItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [msg, setMsg] = useState('')
  const begin = useAbortController()

  const [pendingAction, setPendingAction] = useState<{
    item: EvaluationReportItem
    action: ModerationAction
  } | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const PAGE_SIZE = 30

  const reload = useCallback(async () => {
    const ac = begin()
    setLoading(true)
    setError('')
    try {
      const r = await getAdminEvaluationReports(
        {
          status,
          targetType: targetType || undefined,
          limit: PAGE_SIZE,
          offset: 0
        },
        ac.signal
      )
      if (ac.signal.aborted) return
      setItems(r.items)
      setTotal(r.total)
    } catch (e) {
      if (ac.signal.aborted || isAbortError(e)) return
      setError(e instanceof Error ? e.message : '加载举报队列失败')
    } finally {
      if (!ac.signal.aborted) setLoading(false)
    }
  }, [begin, status, targetType])

  useEffect(() => {
    void reload()
  }, [reload])

  async function loadMore() {
    if (loadingMore || items.length >= total) return
    setLoadingMore(true)
    try {
      const r = await getAdminEvaluationReports({
        status,
        targetType: targetType || undefined,
        limit: PAGE_SIZE,
        offset: items.length
      })
      setItems((prev) => {
        const seen = new Set(prev.map((x) => x.id))
        return [...prev, ...r.items.filter((x) => !seen.has(x.id))]
      })
      setTotal(r.total)
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载更多失败')
    } finally {
      setLoadingMore(false)
    }
  }

  function flash(text: string) {
    setMsg(text)
    setTimeout(() => setMsg(''), 2500)
  }

  async function confirmModerate() {
    if (!pendingAction || busy) return
    setBusy(true)
    setError('')
    try {
      await moderateAdminEvaluation(
        pendingAction.item.targetType,
        pendingAction.item.targetId,
        { action: pendingAction.action, note: note.trim() || undefined }
      )
      const label =
        pendingAction.action === 'hide'
          ? '已下架评价并发送站内信通知作者'
          : pendingAction.action === 'restore'
            ? '已恢复公开展示'
            : '已驳回举报'
      setPendingAction(null)
      setNote('')
      flash(label)
      onChanged?.()
      await reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : '审核操作失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <div className="page-title" style={{ margin: '14px 2px 0' }}>
        评价审核
      </div>
      <p className="page-sub">
        同一评价被 3 位不同用户举报会自动折叠；下架后将锁定作者修改并发送 system 站内信。共 {total} 条
      </p>

      <div className="admin-toolbar">
        <div className="admin-filters" style={{ width: '100%' }}>
          <select
            className="select admin-select"
            value={status}
            aria-label="按工单状态筛选"
            onChange={(e) => setStatus(e.target.value as ReportStatusFilter)}
          >
            {STATUS_OPTS.map((o) => (
              <option key={o.v} value={o.v}>
                {o.label}
              </option>
            ))}
          </select>
          <select
            className="select admin-select"
            value={targetType}
            aria-label="按评价维度筛选"
            onChange={(e) => setTargetType(e.target.value as '' | EvaluationTargetType)}
          >
            {TARGET_OPTS.map((o) => (
              <option key={o.v} value={o.v}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && <div className="form-error">{error}</div>}
      {msg && <div style={{ color: 'var(--accent-2)', fontSize: 13, marginBottom: 8 }}>{msg}</div>}
      {loading && (
        <div className="card" style={{ color: 'var(--text-2)' }}>
          加载中…
        </div>
      )}

      {!loading && items.length === 0 && (
        <div className="card" style={{ color: 'var(--text-2)', fontSize: 13 }}>
          当前筛选下没有评价举报工单。
        </div>
      )}

      {!loading &&
        items.map((it) => {
          const t = it.target
          return (
            <div key={it.id} className="card eval-admin-item">
              <div className="eval-admin-head">
                <span className="eval-term-pill">
                  {it.targetType === 'course' ? '课程评价' : '教师评价'} #{it.targetId}
                </span>
                <span className="eval-admin-reason">{REPORT_REASON_LABELS[it.reason] || it.reason}</span>
                {t && (
                  <span className={`eval-status-badge is-${t.evalStatus}`}>
                    {EVAL_STATUS_LABEL[t.evalStatus]}（举报 {t.reportCount}）
                  </span>
                )}
                <span className="eval-admin-time">{fmtAgo(it.createdAt)}</span>
              </div>

              {it.detail && <div className="eval-admin-detail">举报说明：{it.detail}</div>}

              {t ? (
                <div className="eval-admin-target">
                  <div className="eval-admin-target-title">
                    {t.courseName}
                    {t.teacherName ? ` · ${t.teacherName}` : ''}
                    {t.termLabel ? ` · ${t.termLabel}` : ''} · ★{t.overallScore}
                  </div>
                  {t.tags.length > 0 && (
                    <div className="eval-tags" style={{ marginTop: 6 }}>
                      {t.tags.map((tag) => (
                        <span key={tag} className="eval-tag-chip">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                  <p className="eval-admin-comment">
                    {t.comment || '（无文字评语）'}
                  </p>
                  {t.moderationNote && (
                    <div className="eval-admin-note">上次审核备注：{t.moderationNote}</div>
                  )}
                </div>
              ) : (
                <div className="eval-admin-detail">原评价已被作者删除</div>
              )}

              {t && (
                <div className="admin-actions" style={{ marginTop: 10 }}>
                  {t.evalStatus !== 'admin_hidden' && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => {
                        setNote('')
                        setPendingAction({ item: it, action: 'hide' })
                      }}
                    >
                      下架评价
                    </button>
                  )}
                  {t.evalStatus !== 'visible' && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => {
                        setNote('')
                        setPendingAction({ item: it, action: 'restore' })
                      }}
                    >
                      恢复公开
                    </button>
                  )}
                  {it.status === 'open' && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        setNote('')
                        setPendingAction({ item: it, action: 'dismiss' })
                      }}
                    >
                      驳回举报
                    </button>
                  )}
                </div>
              )}
            </div>
          )
        })}

      {!loading && items.length < total && (
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ margin: '4px auto 16px', display: 'block' }}
          disabled={loadingMore}
          onClick={() => void loadMore()}
        >
          {loadingMore ? '加载中…' : `加载更多（还剩 ${total - items.length} 条）`}
        </button>
      )}

      {pendingAction && (
        <Modal
          open
          title={
            pendingAction.action === 'hide'
              ? '确认下架该评价'
              : pendingAction.action === 'restore'
                ? '确认恢复公开'
                : '确认驳回举报'
          }
          onClose={() => {
            if (!busy) setPendingAction(null)
          }}
          footer={
            <>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy}
                onClick={() => setPendingAction(null)}
              >
                取消
              </button>
              <button
                type="button"
                className={`btn ${pendingAction.action === 'hide' ? 'btn-danger' : 'btn-primary'}`}
                disabled={busy}
                onClick={() => void confirmModerate()}
              >
                {busy ? '处理中…' : '确认'}
              </button>
            </>
          }
        >
          <p style={{ margin: '0 0 10px', fontSize: 13, color: 'var(--text-2)', lineHeight: 1.6 }}>
            {pendingAction.action === 'hide'
              ? '下架后评价将不再公开，作者无法自行修改重发，并会收到一条 system 站内信通知。'
              : pendingAction.action === 'restore'
                ? '恢复后评价将重新公开展示，未处理的举报工单将标记为已驳回。'
                : '驳回当前未处理的举报工单；若评价已被自动折叠，将同时恢复公开。'}
          </p>
          <div className="field" style={{ marginBottom: 0 }}>
            <label>审核备注（选填，最多 {EVAL_MAX_MODERATION_NOTE} 字）</label>
            <textarea
              className="input"
              rows={2}
              maxLength={EVAL_MAX_MODERATION_NOTE}
              placeholder={
                pendingAction.action === 'hide'
                  ? '下架原因会附带在给作者的站内信中'
                  : '记录本次审核依据（选填）'
              }
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </Modal>
      )}
    </div>
  )
}
