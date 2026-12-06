/**
 * 顶栏全局同步状态按钮（2026-12-06 · 启动后台自动同步与顶栏可视化）。
 *
 * ## 为什么要放在 App.tsx 的全局顶栏
 * 四个主 Tab（本周 / 课表 / DDL / 我的）共用同一个 .topbar，按钮挂在这里才能
 * "整个主界面常驻"。放进任何单个 Tab 组件都会切走后消失。
 *
 * ## 三个视觉状态
 *   - 同步中：旋转圆环（aria-label 带进度 3/7）；
 *   - 已完成：绿色对勾；
 *   - 有待处理项（教务会话过期 / 物理在线待验证）：对勾右上角 6px 琥珀点，
 *     非侵入提示，点击详情才展开具体原因。
 *
 * ## 为什么不在这里实现补同步逻辑
 * 补同步要调用 runAutoRefresh 并刷新页面数据，这些都由 App.tsx 持有（handleMutated、
 * doAutoRefresh）。本组件只发意图（onRetry / onMisVerify / onCaptchaVerify），
 * 保持"展示归展示、副作用归 App"的边界。
 */
import { useState } from 'react'
import Modal from './Modal'
import type { AutoRefreshStateResponse, AutoSource } from '../lib/autoRefresh'

interface Props {
  state: AutoRefreshStateResponse | null
  syncing: boolean
  onRetry: (source: AutoSource) => void
  onMisVerify: () => void
  onCaptchaVerify: () => void
}

/** 详情里需要用户干预的来源：教务三件套 + 物理在线人机验证 */
function attentionOf(
  s: AutoRefreshStateResponse['states'][number],
  hasMisSession: boolean | undefined
): 'mis' | 'captcha' | null {
  if (!s.bound) return null
  /* 教务会话不存在时三项都要提示快速验证；会话存在但同步失败则不误报为过期 */
  if (s.source === 'mis' || s.source === 'exams' || s.source === 'mailbox') {
    if (hasMisSession === false || s.lastSkipReason === 'mis_expired') return 'mis'
  }
  if (s.source === 'phyvlab' && s.lastSkipReason === 'captcha_required') return 'captcha'
  return null
}

export default function SyncStatusButton({ state, syncing, onRetry, onMisVerify, onCaptchaVerify }: Props) {
  const [open, setOpen] = useState(false)
  const sources = state?.states ?? []
  const done = sources.length > 0 && sources.every((s) => !s.bound || s.state === 'FRESH')
  const attention = sources.some((s) => attentionOf(s, state?.hasMisSession) !== null)
  const showDot = !syncing && attention
  const label = syncing ? '正在同步数据' : done ? '数据已同步' : '同步状态'

  return (
    <>
      <button
        className={`sync-status-btn${syncing ? ' syncing' : done ? ' done' : ''}`}
        onClick={() => setOpen(true)}
        aria-label={label}
        title={label}
      >
        <span className="sync-status-ring" aria-hidden="true">{syncing ? '' : '✓'}</span>
        {showDot && <span className="sync-status-dot" aria-hidden="true" />}
      </button>
      <SyncStatusModal
        open={open}
        state={state}
        syncing={syncing}
        onRetry={onRetry}
        onMisVerify={onMisVerify}
        onCaptchaVerify={onCaptchaVerify}
        onClose={() => setOpen(false)}
      />
    </>
  )
}

function fmtTime(ms: number | null | undefined): string {
  if (!ms) return '—'
  try {
    return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  } catch { return '—' }
}

function SyncStatusModal({
  open, state, syncing, onRetry, onMisVerify, onCaptchaVerify, onClose
}: {
  open: boolean
  state: AutoRefreshStateResponse | null
  syncing: boolean
  onRetry: (source: AutoSource) => void
  onMisVerify: () => void
  onCaptchaVerify: () => void
  onClose: () => void
}) {
  const sources = state?.states ?? []
  const misNeedsVerify = sources.some((s) => attentionOf(s, state?.hasMisSession) === 'mis')
  const captchaNeeded = sources.some((s) => attentionOf(s, state?.hasMisSession) === 'captcha')

  const head = syncing
    ? '正在同步…'
    : sources.length === 0
      ? '尚未开始同步'
      : '本轮同步已完成 · 3 小时内不再重复拉取'

  return (
    <Modal open={open} title="数据同步状态" onClose={onClose}>
      <p className="sync-modal-head">{head}</p>
      {misNeedsVerify && (
        <button className="sync-action" onClick={onMisVerify}>教务会话已过期，点击快速验证</button>
      )}
      {captchaNeeded && (
        <button className="sync-action" onClick={onCaptchaVerify}>物理在线需人机验证，点击去验证</button>
      )}
      <ul className="sync-source-list">
        {sources.map((s) => {
          const attention = attentionOf(s, state?.hasMisSession)
          const status = !s.bound
            ? '未绑定'
            : s.inCooldown
              ? `${fmtTime(s.lastSuccessAt)} 已同步 · 3h 内不重复拉取`
              : attention === 'mis'
                ? '教务会话已过期'
                : attention === 'captcha'
                  ? '需人机验证（已跳过）'
                  : s.state === 'STALE'
                    ? '同步失败，可重试'
                    : s.state === 'FRESH'
                      ? `${fmtTime(s.lastSuccessAt)} 已同步`
                      : '等待同步'
          return (
            <li key={s.source} className="sync-source-row">
              <div className="sync-source-info">
                <span className="sync-source-name">{s.label}</span>
                <span className="sync-source-status">{status}</span>
              </div>
              {s.bound && s.state === 'STALE' && !attention && (
                <button className="sync-source-btn" onClick={() => onRetry(s.source)}>重试</button>
              )}
            </li>
          )
        })}
      </ul>
    </Modal>
  )
}
