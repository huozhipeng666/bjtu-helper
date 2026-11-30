/* ============================================================
   手机通知设置卡（个人中心 → 手机通知）
   ============================================================

   这一段要解决的核心体验问题：用户点开开关之后，最想知道的是
   **「它到底会不会响」**。手机的通知权限、渠道被关、精确闹钟没开、
   厂商省电限制——任何一环出问题都表现为「静默」，而我们在服务端
   完全看不到他的系统设置。所以这里的每一步都给了可验证的落点：

     1) 开关 → 真正申请 POST_NOTIFICATIONS（必须由手势触发，否则系统直接拒）
     2) Android 12+ 额外要「闹钟和提醒」权限 → 单独一行 + 直达设置页
     3) 排完告诉你「已排 N 条」+ 最近一次同步时间
     4) 「发一条测试通知」→ 真的弹出来，用户立刻确认链路通了

   权限被**永久拒绝**（blocked）时不能继续喊「再点一次」——系统不会再弹框，
   再点就是「点了没反应」。这种情况只给「去系统设置」一个出口。

   为什么整卡在没有桥（浏览器）时也显示：让用户知道"网页版发不了手机通知、
   装 App 才有"，而不是永远不知道有这个能力。此时只给一句说明，不给开关。
   ============================================================ */

import { useCallback, useEffect, useRef, useState } from 'react'
import Switch from './Switch'
import { IconBell, IconCheck, IconRefresh } from '../icons'
import {
  exactAlarmState, hasNotifyBridge, lastNotifySyncAt, notifyPermissionState,
  openExactAlarmSettings, openNotifySettings, plannedReminderCount, readNotifyPrefs,
  requestNotifyPermission, sendTestNotification, writeNotifyPrefs,
  type NotifyPermission, type NotifyPrefs
} from '../lib/notifyBridge'
import { syncNotifyPlan } from '../lib/notifySync'

/** 课程提前量选项；0 表示不提醒课程（只提醒 DDL） */
const COURSE_LEADS: { m: number; label: string }[] = [
  { m: 0, label: '不提醒' },
  { m: 10, label: '10 分钟' },
  { m: 15, label: '15 分钟' },
  { m: 30, label: '30 分钟' }
]

/**
 * DDL 提前量预设。用"组合"而不是让用户选两个数字：
 * 现实中只有三种真实需求 —— 只要临门一脚、只要提前一天、两个都要。
 * 摆一排数字反而让用户纠结「120 还是 180」。
 */
const DDL_PRESETS: { key: string; label: string; leads: number[] }[] = [
  { key: 'off', label: '不提醒', leads: [] },
  { key: 'soon', label: '提前 2 小时', leads: [120] },
  { key: 'day', label: '提前 1 天', leads: [1440] },
  { key: 'both', label: '1 天 + 2 小时', leads: [1440, 120] }
]

function presetKeyOf(leads: number[]): string {
  const sorted = [...leads].sort((a, b) => a - b).join(',')
  return DDL_PRESETS.find((p) => [...p.leads].sort((a, b) => a - b).join(',') === sorted)?.key ?? 'both'
}

/** 「3 分钟前 / 昨天」这种相对时间。超过 7 天直接给日期 —— 那时用户的疑问是「多久没打开过了」 */
function relTime(ms: number): string {
  if (!ms) return '还没同步过'
  const diff = Date.now() - ms
  if (diff < 60_000) return '刚刚'
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`
  if (diff < 7 * 86400_000) return `${Math.floor(diff / 86400_000)} 天前`
  const d = new Date(ms)
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

export default function NotifySettingsCard({ onToast }: { onToast?: (msg: string) => void }) {
  const [prefs, setPrefs] = useState<NotifyPrefs>(() => readNotifyPrefs())
  const [perm, setPerm] = useState<NotifyPermission>('unknown')
  const [exact, setExact] = useState<'granted' | 'denied' | 'unknown'>('unknown')
  const [planned, setPlanned] = useState(0)
  const [lastSync, setLastSync] = useState(0)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  /** 正在等系统授权框（Android 13+）。期间开关显示"等待授权"而不是反复弹框 */
  const [awaiting, setAwaiting] = useState(false)
  /** 轮询授权结果的定时器；组件卸载/取消时要清掉，否则会对已卸载组件 setState */
  const pollRef = useRef<number | null>(null)

  const available = hasNotifyBridge()

  const refreshStatus = useCallback(() => {
    setPerm(notifyPermissionState())
    setExact(exactAlarmState())
    setPlanned(plannedReminderCount())
    setLastSync(lastNotifySyncAt())
  }, [])

  useEffect(() => {
    if (!available) return
    refreshStatus()
    /* 用户可能去系统设置里开了权限又回来：回到前台时重查一次，
       否则界面会一直显示"未授权"直到他手动刷新页面。 */
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshStatus()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      if (pollRef.current !== null) window.clearInterval(pollRef.current)
    }
  }, [available, refreshStatus])

  /** 申请权限并等结果。系统框弹出后网页拿不到回调，只能轮询权限状态 */
  const askPermission = useCallback((): Promise<NotifyPermission> => {
    const r = requestNotifyPermission()
    if (r !== 'pending') return Promise.resolve(r)
    setAwaiting(true)
    return new Promise((resolve) => {
      let tries = 0
      if (pollRef.current !== null) window.clearInterval(pollRef.current)
      pollRef.current = window.setInterval(() => {
        tries += 1
        const s = notifyPermissionState()
        /* 拿到 granted 或变成 blocked 就停；20 秒（40 次）还没结果就放弃轮询，
           但界面仍停在"未授权"，用户可以再点一次 —— 不假装成功。 */
        if (s === 'granted' || s === 'blocked' || tries > 40) {
          window.clearInterval(pollRef.current!)
          pollRef.current = null
          setAwaiting(false)
          resolve(s)
        }
      }, 500)
    })
  }, [])

  /** 用当前偏好重算并推给原生，然后把状态刷到界面 */
  const sync = useCallback(
    async (p: NotifyPrefs) => {
      const r = await syncNotifyPlan(p)
      refreshStatus()
      if (!r) return null
      if (!r.push.ok) {
        setMsg(`排程失败：${r.push.message || '未知原因'}`)
        return r
      }
      if (r.push.count === 0) {
        setMsg('已开启，但未来一段时间没有需要提醒的课程或 DDL')
      } else {
        const skipped = r.plan.skippedCourses > 0 ? `（${r.plan.skippedCourses} 门课因缺少节次时间未排）` : ''
        setMsg(`已排 ${r.push.count} 条提醒：课程 ${r.plan.courseCount} 条、DDL ${r.plan.taskCount} 条${skipped}`)
      }
      return r
    },
    [refreshStatus]
  )

  async function handleToggle(next: boolean) {
    setMsg('')
    if (!next) {
      const p = { ...prefs, enabled: false }
      setPrefs(p)
      writeNotifyPrefs(p)
      await sync(p) // enabled=false 时 syncNotifyPlan 会 cancelAll
      setPlanned(0)
      setMsg('已关闭，手机不会再收到提醒')
      return
    }

    setBusy(true)
    try {
      const s = await askPermission()
      setPerm(s)
      if (s === 'denied') {
        /* 用户刚点了"不允许"。不自动重弹（系统可能已计入"拒绝两次"），
           只提示可以再开一次，避免骚扰。 */
        setMsg('未获得通知权限。可以再点一次开关重试，或到系统设置里开启。')
        return
      }
      if (s === 'blocked') {
        setMsg('通知权限已被系统禁用（不再弹框）。请点下面的「去系统设置」手动开启。')
        return
      }
      /* granted / unsupported（≤Android 12 无需该权限）都继续 */
      const p = { ...prefs, enabled: true }
      setPrefs(p)
      writeNotifyPrefs(p)
      await sync(p)

      /* 精确闹钟没开：提醒仍会发，但可能晚最多十分钟。这条必须说出来，
         否则用户会觉得"8:00 的课 8:07 才提醒，这功能不准"。 */
      if (exactAlarmState() === 'denied') {
        setMsg((m) => `${m}另外「闹钟和提醒」权限未开启，提醒可能延迟几分钟。`)
      }
    } finally {
      setBusy(false)
    }
  }

  function savePrefs(patch: Partial<NotifyPrefs>) {
    const p = { ...prefs, ...patch }
    setPrefs(p)
    writeNotifyPrefs(p)
    if (p.enabled) void sync(p)
  }

  function handleTest() {
    if (sendTestNotification()) {
      onToast?.('已发送测试通知，看看通知栏有没有')
      setMsg('已发送测试通知。没看到的话，检查系统里本应用的通知是否被关掉。')
    } else {
      setMsg('发不出去：通知权限还没开。')
    }
  }

  if (!available) {
    return (
      <>
        <div className="profile-section-title">手机通知</div>
        <div className="card profile-card">
          <div className="notif-head">
            <IconBell size={18} />
            <div>
              <div className="notif-title">课程与 DDL 提醒</div>
              <div className="notif-sub">
                网页版发不了手机通知。装 Android App 后打开这个开关，上课前与 DDL 截止前会直接弹到通知栏。
              </div>
            </div>
          </div>
        </div>
      </>
    )
  }

  return (
    <>
      <div className="profile-section-title">手机通知</div>
      <div className="card profile-card">
        <div className="notif-head">
          <IconBell size={18} />
          <div style={{ flex: 1 }}>
            <div className="notif-title">课程与 DDL 提醒</div>
            <div className="notif-sub">
              {prefs.enabled
                ? '上课前、DDL 截止前会弹到手机通知栏，App 不在前台也能收到'
                : '打开后，上课前与 DDL 截止前会弹到手机通知栏'}
            </div>
          </div>
          <Switch
            checked={prefs.enabled}
            onChange={(v) => void handleToggle(v)}
            label="课程与 DDL 提醒"
            disabled={busy || awaiting}
          />
        </div>

        {awaiting && <div className="notif-msg">请在系统弹出的授权框里点「允许」…</div>}

        {/* 权限被永久拒绝：只给"去系统设置"，不再提"再点一次" */}
        {!prefs.enabled && perm === 'blocked' && (
          <button className="btn btn-ghost btn-block" type="button" onClick={() => openNotifySettings()}>
            去系统设置开启通知权限
          </button>
        )}

        {prefs.enabled && (
          <>
            <div className="field-label is-spaced">课程提醒</div>
            <div className="chip-row">
              {COURSE_LEADS.map((o) => (
                <button
                  key={o.m}
                  type="button"
                  className={`chip${prefs.courseLeadMinutes === o.m ? ' is-on' : ''}`}
                  onClick={() => savePrefs({ courseLeadMinutes: o.m })}
                >
                  {o.label}
                </button>
              ))}
            </div>

            <div className="field-label is-spaced">DDL 提醒</div>
            <div className="chip-row">
              {DDL_PRESETS.map((o) => (
                <button
                  key={o.key}
                  type="button"
                  className={`chip${presetKeyOf(prefs.ddlLeadMinutes) === o.key ? ' is-on' : ''}`}
                  onClick={() => savePrefs({ ddlLeadMinutes: o.leads })}
                >
                  {o.label}
                </button>
              ))}
            </div>

            <div className="notif-actions">
              <button className="btn btn-ghost btn-sm" type="button" onClick={handleTest}>
                <IconBell size={15} /> 发一条测试通知
              </button>
              <button
                className="btn btn-ghost btn-sm"
                type="button"
                onClick={async () => {
                  await sync(prefs)
                  onToast?.('已按最新课表与 DDL 重新排程')
                }}
              >
                <IconRefresh size={15} /> 重新排程
              </button>
            </div>

            {/* Android 12+ 的「闹钟和提醒」：不授权也能提醒，但会晚几分钟。
                单独一行常驻显示，因为它是"提醒不准"最常见的真实原因。 */}
            {exact === 'denied' && (
              <div className="notify-warn">
                <div>
                  系统未允许「闹钟和提醒」，提醒可能延迟几分钟。
                </div>
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => openExactAlarmSettings()}>
                  去开启
                </button>
              </div>
            )}

            <div className="notify-status">
              <IconCheck size={14} />
              <span>
                已排 <b>{planned}</b> 条 · 上次排程 {relTime(lastSync)}
              </span>
            </div>
            <div className="field-hint">
              {/* 必须写清楚这个机制的固有边界：本地闹钟只排到「下次打开 App 之后的几周」，
                  长期不开 App 就不会有新提醒。不写这句，用户关掉 App 两个月后会认为功能坏了。 */}
              提醒由这台手机本地排程，覆盖未来 8 周（DDL 覆盖 90 天）。
              太久没打开 App 时，超过这个窗口的提醒不会出现 —— 定期打开一次即可自动补齐。
            </div>
          </>
        )}

        {msg && <div className="notif-msg">{msg}</div>}
      </div>
    </>
  )
}
