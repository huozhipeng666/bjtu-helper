/**
 * 顶栏全局同步状态按钮（2026-12-06 · 启动后台自动同步与顶栏可视化）。
 *
 * ## 为什么要放在 App.tsx 的全局顶栏
 * 四个主 Tab（本周 / 课表 / DDL / 我的）共用同一个 .topbar，按钮挂在这里才能
 * "整个主界面常驻"。放进任何单个 Tab 组件都会切走后消失。
 *
 * ## 三个视觉状态
 *   - 同步中：旋转圆环（aria-label 带进度）；
 *   - 已完成：绿色对勾；
 *   - 有待处理项（教务会话过期 / 物理在线待验证）：对勾右上角 6px 琥珀点，
 *     非侵入提示，点击详情才展开具体原因。
 *
 * ## 为什么不在这里实现补同步逻辑
 * 补同步要调用 runAutoRefresh 并刷新页面数据，这些都由 App.tsx 持有（handleMutated、
 * doAutoRefresh）。本组件只发意图（onRetry / onMisVerify / onCaptchaVerify），
 * 保持"展示归展示、副作用归 App"的边界。
 *
 * ## 2026-12-07 修：绑过学号的用户被显示成「未绑定」
 * 根因是把"账号绑定过"和"服务器内存里有活会话"当成了同一件事。MIS 会话存在进程内存里，
 * 服务一重启（或闲置 2 小时）就没了，于是 `bound` 变 false，三行都显示「未绑定」，
 * 而重试/验证按钮的显示条件恰好也是 `bound` —— 用户看到问题却点不到任何东西。
 * 现在服务端拆成 bound（账号事实）+ needsVerify（绑定过但会话失效），
 * 本组件按 needsVerify 出「重新验证」入口。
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

type Attention = 'mis' | 'captcha' | null

/** 详情里需要用户干预的来源：教务三件套（会话失效）+ 物理在线（人机验证/凭证失效） */
function attentionOf(
  s: AutoRefreshStateResponse['states'][number],
  hasMisSession: boolean | undefined
): Attention {
  if (s.source === 'mis' || s.source === 'exams' || s.source === 'mailbox') {
    /* 首选服务端给的 needsVerify：它同时考虑"绑定过"与"会话是否还在" */
    if (s.needsVerify) return 'mis'
    /* 兼容没返回 needsVerify 的旧服务端/旧缓存响应 */
    if (s.bound && hasMisSession === false) return 'mis'
    if (s.bound && s.lastSkipReason === 'mis_expired') return 'mis'
    return null
  }
  if (s.source === 'phyvlab' && s.bound) {
    /* 自动探测静默跳过的两种原因，都只需要用户去应用页点一次验证 */
    if (s.lastSkipReason === 'captcha_required' || s.lastSkipReason === 'need_verify') return 'captcha'
  }
  return null
}

export default function SyncStatusButton({ state, syncing, onRetry, onMisVerify, onCaptchaVerify }: Props) {
  const [open, setOpen] = useState(false)
  const sources = state?.states ?? []
  /* "已完成"的口径：所有**绑定过**的来源都真的拿到了数据。
     只算 bound 的来源，否则没绑过的来源会永远把状态按住不放。 */
  const done =
    sources.length > 0 &&
    sources.every((s) => !s.bound || (s.state === 'FRESH' && !s.needsVerify && !attentionOf(s, state?.hasMisSession)))
  const attention = sources.some((s) => attentionOf(s, state?.hasMisSession) !== null)
  const showDot = !syncing && attention
  const label = syncing ? '正在同步数据' : done ? '数据已同步' : attention ? '同步需处理' : '同步状态'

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

/** 单行状态文案（按"最能解释当前情况"的优先级排列） */
function statusOf(
  s: AutoRefreshStateResponse['states'][number],
  attention: Attention
): string {
  if (s.needsVerify) return '教务会话已过期，需重新验证'
  if (!s.bound) return '未绑定'
  if (s.inCooldown) return `${fmtTime(s.lastSuccessAt)} 已同步 · 3h 内不重复拉取`
  if (attention === 'mis') return '教务会话已过期，需重新验证'
  if (attention === 'captcha') return s.lastSkipReason === 'need_verify' ? '需重新验证（已跳过）' : '需人机验证（已跳过）'
  if (s.state === 'STALE') return '同步失败，可重试'
  if (s.state === 'FRESH') return `${fmtTime(s.lastSuccessAt)} 已同步`
  /* 仅手动来源从未同步过：明确告诉用户去哪里手动触发，而不是含糊的"等待同步" */
  if (s.manualOnly) return '未同步 · 在应用内手动刷新'
  return '等待同步'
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
      : misNeedsVerify || captchaNeeded
        ? '本轮同步已完成 · 有来源需要你确认后才会同步'
        : '本轮同步已完成 · 3 小时内不再重复拉取'

  return (
    <Modal open={open} title="数据同步状态" onClose={onClose}>
      <p className="sync-modal-head">{head}</p>
      {misNeedsVerify && (
        <button className="sync-action" onClick={onMisVerify}>教务会话已过期，点击重新验证</button>
      )}
      {captchaNeeded && (
        <button className="sync-action" onClick={onCaptchaVerify}>物理在线需人机验证，点击去验证</button>
      )}
      <ul className="sync-source-list">
        {sources.map((s) => {
          const attention = attentionOf(s, state?.hasMisSession)
          const status = statusOf(s, attention)
          /* 可点的"同步"按钮：已绑定、无需验证、非仅手动、且不在 3h 冷却内。
             ⚠️ 原来只给 STALE，导致一个真实断层：用户按提示重新验证学号后回到这里，
             会话已经好了，但状态不是 STALE，于是**没有任何按钮可点** ——
             补同步只能等下次冷启动。按"到期即可同步"给入口才闭合这条链路。 */
          const canRetry = s.bound && !attention && !s.manualOnly && !s.inCooldown
          return (
            <li key={s.source} className="sync-source-row">
              <div className="sync-source-info">
                <span className="sync-source-name">{s.label}</span>
                <span className="sync-source-status">{status}</span>
              </div>
              {canRetry && (
                <button className="sync-source-btn" onClick={() => onRetry(s.source)}>同步</button>
              )}
            </li>
          )
        })}
      </ul>
    </Modal>
  )
}
