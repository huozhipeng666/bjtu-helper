/**
 * 专注计时（「应用」→ 工具）。
 *
 * ## 边界（刻意的，别扩大）
 *  - 纯前端：localStorage 存会话，不建表、不上云、不接系统通知。
 *  - 打卡是专注计时的**派生视图**：当天有 ≥1 条会话即打卡，不另建实体。
 *  - 防息屏用 Wake Lock；不支持时降级为提示，不报错。
 *
 * ## 计时口径
 * 用 Date.now() 差值，setInterval 只刷新显示。切后台/锁屏回来按差值补齐，
 * 不用累加（后台定时器被节流会少算）。Wake Lock 在页面隐藏时释放，但不停止计时。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AppEntryHostProps } from './types'
import AppShell from './AppShell'
import {
  appendFocusSession,
  beginFocus,
  consumeFocusIntent,
  elapsedSec,
  endFocus,
  FOCUS_MAX_SESSIONS,
  focusWeeklyMarkdown,
  formatClock,
  getRunningFocus,
  loadFocusSessions,
  POMODORO_SEC,
  saveFocusSessions,
  streakDays,
  weekHeat,
  weeklySummary,
  type FocusMode,
  type FocusSession,
  type FocusSourceType
} from '../../lib/focusTimer'
import { saveText } from '../../lib/markdownExport'
import { IconRefresh } from '../../icons'

/** Wake Lock 的 TypeScript 定义不在所有 target 里，用最小结构自行声明 */
interface WakeLockLike {
  release: () => Promise<void>
}
type WakeLockNavigator = Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLockLike> } }

const SOURCE_LABEL: Record<FocusSourceType, string> = {
  task: '任务',
  course: '课程',
  classroom: '教室',
  manual: '手动'
}

function newId(): string {
  try {
    return globalThis.crypto?.randomUUID?.() ?? `f-${Date.now()}-${Math.random().toString(36).slice(2)}`
  } catch {
    return `f-${Date.now()}-${Math.random().toString(36).slice(2)}`
  }
}

export default function FocusApp({ onBack, onToast }: AppEntryHostProps) {
  const [sessions, setSessions] = useState<FocusSession[]>(() => loadFocusSessions())
  /* 计时状态从模块快照恢复：切 tab 卸载再回来，计时仍在继续 */
  const [restored] = useState(() => getRunningFocus())
  const [mode, setMode] = useState<FocusMode>(restored?.mode ?? 'pomodoro')
  const [running, setRunning] = useState(restored !== null)
  const [startedAt, setStartedAt] = useState(restored?.startedAt ?? 0)
  /** 拍下来的目标秒数：番茄钟固定 25 分钟，正计时只用于显示进度上限 */
  const [targetSec, setTargetSec] = useState(restored?.targetSec ?? POMODORO_SEC)
  const [now, setNow] = useState(() => Date.now())
  const [label, setLabel] = useState(restored?.label ?? '自由专注')
  const [sourceType, setSourceType] = useState<FocusSourceType>(restored?.sourceType ?? 'manual')
  const [wakeSupported, setWakeSupported] = useState(true)
  const lockRef = useRef<WakeLockLike | null>(null)
  const doneRef = useRef(false)

  /* 自动到点：番茄钟到 25 分钟自动结束，不留着一个永远走下去的计时器 */
  const elapsed = running ? elapsedSec(startedAt, now) : 0

  const releaseLock = useCallback(() => {
    const lock = lockRef.current
    lockRef.current = null
    if (lock) void lock.release().catch(() => {})
  }, [])

  const stop = useCallback(
    (auto: boolean) => {
      if (!running) return
      /* 以模块快照为准：切 tab 回来后组件 state 是从快照恢复的，但自动到点
         可能在组件还没挂载时发生 —— 那种情况由挂载时的到点检查兜底。 */
      const active = endFocus() ?? {
        mode,
        startedAt,
        targetSec,
        label,
        sourceType
      }
      const endedAt = Date.now()
      const sec = elapsedSec(active.startedAt, endedAt)
      const session: FocusSession = {
        id: newId(),
        startedAt: active.startedAt,
        endedAt,
        durationSec: sec,
        sourceType: active.sourceType,
        label: active.label.trim() || '自由专注'
      }
      setRunning(false)
      releaseLock()
      if (sec > 0) {
        const next = appendFocusSession(session)
        setSessions(next)
        onToast(auto ? `专注完成：${formatClock(sec)}` : `已记录 ${formatClock(sec)}`)
      } else {
        onToast('时长不足 1 秒，未记录')
      }
    },
    [running, mode, startedAt, targetSec, label, sourceType, releaseLock, onToast]
  )

  const start = useCallback(
    (intentLabel?: string, intentType?: FocusSourceType) => {
      /* 用模块快照判重，不用闭包里的 running：切 tab 回来时 state 刚恢复，
         若此时又收到一个 intent，不能再开一段计时覆盖原来的起点。 */
      if (getRunningFocus()) return
      doneRef.current = false
      const at = Date.now()
      /* 优先级要显式括号：intentLabel 优先，其次输入框当前值，都为空才落默认名 */
      const nextLabel = (intentLabel ?? label).trim() || '自由专注'
      const nextType = intentType ?? sourceType
      beginFocus({ mode, startedAt: at, targetSec, label: nextLabel, sourceType: nextType })
      setStartedAt(at)
      setNow(at)
      setRunning(true)
      setLabel(nextLabel)
      setSourceType(nextType)
      /* Wake Lock 失败不是错误：浏览器/内核不支持时只提示一次，计时照常进行 */
      const nav = navigator as WakeLockNavigator
      if (typeof nav.wakeLock?.request === 'function') {
        void nav.wakeLock
          .request('screen')
          .then((lock) => {
            lockRef.current = lock
            setWakeSupported(true)
          })
          .catch(() => setWakeSupported(false))
      } else {
        setWakeSupported(false)
        onToast('浏览器不支持防息屏，请保持页面在前台')
      }
    },
    [label, sourceType, mode, targetSec, onToast]
  )

  /* 从任务/教室/下一节课跳进来时，消费一次意图并自动开始。
     同时监听自定义事件：用户已经停在专注页时 hash 不变，不会触发挂载。 */
  useEffect(() => {
    const consume = () => {
      const intent = consumeFocusIntent()
      if (!intent) return
      setSourceType(intent.sourceType)
      setLabel(intent.label)
      start(intent.label, intent.sourceType)
    }
    consume()
    /* 离开应用页期间番茄钟可能已经到点（模块计时照走，但没人调用 stop）；
       回来立刻补记这一段，不能让它在后台无声地一直走下去。 */
    const active = getRunningFocus()
    if (active && active.mode === 'pomodoro' && elapsedSec(active.startedAt, Date.now()) >= active.targetSec) {
      doneRef.current = true
      stop(true)
    }
    window.addEventListener('focus-intent', consume)
    return () => window.removeEventListener('focus-intent', consume)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /* 每秒刷新显示；后台被节流也没关系，显示是差值计算出来的 */
  useEffect(() => {
    if (!running) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [running])

  /* 页面隐藏：释放 Wake Lock，但不停止计时（回来按差值补齐） */
  useEffect(() => {
    if (!running) return
    const onHide = () => {
      if (document.visibilityState === 'hidden') releaseLock()
    }
    document.addEventListener('visibilitychange', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      releaseLock()
    }
  }, [running, releaseLock])

  /* 番茄钟到点自动结束（只触发一次） */
  useEffect(() => {
    if (!running || mode !== 'pomodoro') return
    if (elapsed >= targetSec && !doneRef.current) {
      doneRef.current = true
      stop(true)
    }
  }, [elapsed, running, mode, targetSec, stop])

  const heat = useMemo(() => weekHeat(sessions), [sessions])
  const summary = useMemo(() => weeklySummary(sessions), [sessions])
  const streak = useMemo(() => streakDays(sessions), [sessions])

  const switchMode = (m: FocusMode) => {
    if (running) {
      onToast('请先结束当前专注再切换模式')
      return
    }
    setMode(m)
    setTargetSec(m === 'pomodoro' ? POMODORO_SEC : 0)
  }

  const makeUp = () => {
    const session: FocusSession = {
      id: newId(),
      startedAt: Date.now(),
      endedAt: Date.now(),
      durationSec: 0,
      sourceType: 'manual',
      label: '补记',
      makeup: true
    }
    setSessions(appendFocusSession(session))
    onToast('已补记今天（时长 0）')
  }

  const clearAll = () => {
    if (running) {
      onToast('请先结束当前专注')
      return
    }
    if (!window.confirm(`确定清空本机全部 ${sessions.length} 条专注记录？此操作不可撤销。`)) return
    if (saveFocusSessions([])) {
      setSessions([])
      onToast('已清空本机专注记录')
    } else {
      onToast('清空失败')
    }
  }

  const exportWeekly = async () => {
    const r = await saveText('专注周报.md', focusWeeklyMarkdown(sessions))
    onToast(r.ok ? '已导出周报' : '导出失败')
  }

  const progress = mode === 'pomodoro' && targetSec > 0 ? Math.min(100, (elapsed / targetSec) * 100) : 0

  return (
    <AppShell
      title="专注计时"
      onBack={onBack}
      action={
        <button type="button" className="icon-btn" onClick={() => void exportWeekly()} aria-label="导出周报" title="导出本周周报">
          <IconRefresh size={19} />
        </button>
      }
      lead={
        <>
          数据仅保存在本机浏览器，不会上传。清除浏览器数据会一并丢失。
          {!wakeSupported && running && ' 当前环境不支持防息屏，请保持页面在前台。'}
        </>
      }
    >
      {/* 计时器 */}
      <div className="focus-timer">
        <div className="focus-mode-switch">
          <button
            type="button"
            className={`chip${mode === 'pomodoro' ? ' active' : ''}`}
            onClick={() => switchMode('pomodoro')}
          >
            番茄钟 25 分钟
          </button>
          <button
            type="button"
            className={`chip${mode === 'countup' ? ' active' : ''}`}
            onClick={() => switchMode('countup')}
          >
            正计时
          </button>
        </div>
        <div className="focus-clock" role="timer" aria-live="off">
          {formatClock(running ? elapsed : 0)}
        </div>
        {mode === 'pomodoro' && (
          <div className="focus-progress" aria-hidden="true">
            <div style={{ width: `${progress}%` }} />
          </div>
        )}
        <div className="focus-field">
          <label htmlFor="focus-label">本次专注</label>
          <input
            id="focus-label"
            className="input"
            value={label}
            maxLength={80}
            disabled={running}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="给这次专注起个名字"
          />
        </div>
        <div className="focus-acts">
          <button
            type="button"
            className="btn btn-primary"
            disabled={running}
            onClick={() => start()}
          >
            开始
          </button>
          <button type="button" className="btn btn-ghost" disabled={!running} onClick={() => stop(false)}>
            结束并记录
          </button>
        </div>
      </div>

      {/* 打卡派生视图 */}
      <section className="apps-group">
        <div className="profile-section-title">
          本周打卡
          <span className="hw-count">连续 {streak} 天</span>
        </div>
        <div className="focus-heat">
          {heat.map((d) => (
            <div className={`focus-heat-cell${d.active ? ' active' : ''}`} key={d.date} title={d.date}>
              <span className="focus-heat-day">{d.date.slice(8)}</span>
              <span className="focus-heat-dot" />
            </div>
          ))}
        </div>
        <div className="focus-summary">
          本周 {summary.count} 次 · 累计 {formatClock(summary.seconds)}
        </div>
      </section>

      {/* 会话列表 */}
      <section className="apps-group">
        <div className="profile-section-title">
          最近记录
          <span className="hw-count">{sessions.length} / {FOCUS_MAX_SESSIONS}</span>
        </div>
        {sessions.length === 0 ? (
          <div className="focus-empty">还没有专注记录。开始一次，或补记今天。</div>
        ) : (
          sessions.slice(0, 20).map((s) => (
            <div className="focus-row" key={s.id}>
              <div className="focus-row-main">
                <strong>{s.label || '自由专注'}</strong>
                {s.makeup && <span className="chip">补记</span>}
              </div>
              <div className="focus-row-meta">
                {SOURCE_LABEL[s.sourceType]} · {formatClock(s.durationSec)} · {new Date(s.startedAt).toLocaleString('zh-CN')}
              </div>
            </div>
          ))
        )}
        <div className="focus-acts">
          <button type="button" className="btn btn-ghost btn-sm" onClick={makeUp}>
            补记今天
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={clearAll} disabled={sessions.length === 0}>
            清空记录
          </button>
        </div>
      </section>
    </AppShell>
  )
}
