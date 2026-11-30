/**
 * 自动更新报告条（本轮新增）
 *
 * 与 StaleNoticeBar 的区别：
 *   - StaleNoticeBar 说的是"某些来源没更新成功，显示的是旧数据"，属于异常提示；
 *   - UpdateReportBar 说的是"刚才静默更新后，具体变了什么"，属于结果告知。
 *
 * 只在服务端存在未读报告时渲染。服务端按真实数据 diff 生成报告，
 * 因此"接口跑过但数据没变"不会打扰用户。关闭时显式调后端打标，
 * 下次进入不再出现；仅刷新页面不会误清。
 */
import { useState } from 'react'
import type { AutoRefreshReport, RefreshChangeKind } from '../lib/autoRefresh'

interface UpdateReportBarProps {
  report: AutoRefreshReport
  onDismiss: () => void
  onRefreshView?: () => void
}

const KIND_LABEL: Record<RefreshChangeKind, string> = {
  added: '新增',
  modified: '变更',
  deleted: '移除'
}

function detailText(detail: Record<string, string>): string {
  return Object.entries(detail || {})
    .filter(([, v]) => !!v)
    .map(([k, v]) => `${k} ${v}`)
    .join(' · ')
}

export default function UpdateReportBar({ report, onDismiss, onRefreshView }: UpdateReportBarProps) {
  const [expanded, setExpanded] = useState(false)
  const { payload } = report
  const items = payload.items || []
  if (!items.length) return null
  const detailLabel = payload.total > items.length
    ? (expanded ? '收起明细' : `查看最新明细（${items.length}/${payload.total}）`)
    : (expanded ? '收起明细' : `查看明细（${items.length}）`)

  return (
    <div className="update-report" role="status" aria-live="polite">
      <div className="update-report-head">
        <span className="update-report-icon" aria-hidden="true">✓</span>
        <div className="update-report-body">
          <div className="update-report-title">这次更新了 {payload.total} 项信息</div>
          <div className="update-report-summary">{payload.summary || '相关信息已更新到最新'}</div>
          <div className="update-report-actions">
            <button type="button" className="update-report-toggle" onClick={() => setExpanded((v) => !v)}>
              {detailLabel}
            </button>
            {onRefreshView && (
              <button type="button" className="update-report-toggle" onClick={onRefreshView}>
                刷新当前视图
              </button>
            )}
          </div>
        </div>
        <button type="button" className="icon-btn" onClick={onDismiss} aria-label="知道了" title="知道了">×</button>
      </div>

      {expanded && (
        <ul className="update-report-list">
          {items.map((it, i) => (
            <li key={`${it.source}-${it.domain}-${it.key ?? i}`}>
              <span className="update-report-tag">{it.sourceLabel}</span>
              <span className={`update-report-kind is-${it.kind}`}>{KIND_LABEL[it.kind]}</span>
              <span className="update-report-label">
                {it.domainLabel} · {it.label}
                {detailText(it.detail) && <small>{detailText(it.detail)}</small>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="update-report-foot">数据已在后台更新完成，点击「刷新当前视图」或切换页面即可查看最新内容。</div>
    </div>
  )
}
