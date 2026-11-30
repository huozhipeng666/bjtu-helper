/**
 * 陈旧提示条（产品文档 8.5）
 *
 * 形态：非模态、不遮罩、不抢焦点；进入应用时出现，显示一条汇总提示，
 * 可展开查看逐项陈旧来源。关闭只隐藏本次展示，不改变服务端 STALE 状态
 * —— 下次进入仍会显示，直到某来源通过成功更新转为 FRESH。
 */
import { useState } from 'react'
import type { AutoRefreshStateResponse } from '../lib/autoRefresh'

interface StaleNoticeBarProps {
  state: AutoRefreshStateResponse
  busy: boolean
  onRefresh: () => void
  onDismiss: () => void
}

export default function StaleNoticeBar({ state, busy, onRefresh, onDismiss }: StaleNoticeBarProps) {
  const [expanded, setExpanded] = useState(false)
  const stale = state.states.filter((s) => s.stale)
  if (!stale.length) return null

  return (
    <div className="stale-notice" role="status" aria-live="polite">
      <div className="stale-notice-head">
        <span className="stale-notice-icon" aria-hidden="true">!</span>
        <div className="stale-notice-body">
          <div className="stale-notice-title">
            {stale.length === 1 ? '部分信息可能不是最新的' : `${stale.length} 项信息可能不是最新的`}
          </div>
          <button type="button" className="stale-notice-detail-toggle" onClick={() => setExpanded((v) => !v)}>
            {expanded ? '收起详情' : '查看哪些来源'}
          </button>
        </div>
        <button type="button" className="btn btn-primary btn-sm" onClick={onRefresh} disabled={busy}>
          {busy ? '更新中…' : '立即更新'}
        </button>
        <button type="button" className="icon-btn" onClick={onDismiss} aria-label="关闭提示" title="关闭（下次进入仍会显示）">×</button>
      </div>

      {expanded && (
        <ul className="stale-notice-list">
          {stale.map((s) => (
            <li key={s.source}>
              <span className="stale-notice-name">{s.label}</span>
              <span className="stale-notice-reason">
                {s.circuitUntil && s.circuitUntil > Date.now() ? '暂时跳过更新' : '更新未成功，显示的是上次数据'}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div className="stale-notice-foot">关闭仅隐藏本次提示；更新成功后提示会自动消失。</div>
    </div>
  )
}
