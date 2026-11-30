/**
 * 物理在线的人机验证弹层（阿里云 Captcha 4 点选）。
 *
 * ## 为什么网页端也需要它
 *
 * 学校 2026-11 起给 phyvlab 的 Moodle 登录页**恒定**挂上阿里云点选验证
 * （实测背景见 `server/src/phyvlabCaptcha.ts` 顶部）。服务端拿账号密码直接 POST
 * 永远登不上，而旧代码把这件事报成「请检查账号密码」—— 用户改密码改到崩溃也没用。
 *
 * 现在服务端不再替用户"假装能登"，而是如实抛 `captcha-required`，
 * 由这个弹层让用户**亲手**完成那一次点选。
 *
 * ## 安全边界（比"能不能用"更重要）
 *
 * 1. 内嵌的验证页来自本站 `/api/platforms/phyvlab/captcha/page?token=…`，
 *    但 iframe 加了 `sandbox="allow-scripts"`（**故意不带** allow-same-origin）：
 *    页面里跑的第三方脚本（学校 ct4.js + 阿里云）因此处于**不透明源**，
 *    读不到本站 localStorage、cookie，也碰不到父窗口的 DOM。
 * 2. 页面只往回发四个字段（lot_number / captcha_output / pass_token / gen_time），
 *    用 `postMessage`；这里**校验 origin 与 type** 才采纳 —— 否则任意 iframe
 *    （或恶意扩展注入的框架）都能伪造一份"验证已通过"。
 * 3. 账号密码从不进这个 iframe。验证通过后由**父窗口**调
 *    `/captcha/submit`，服务端拿着自己那份 jar 去提交表单。
 * 4. token 单次、5 分钟、绑定用户：拿到别人的 token 也用不了。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { startPhyVlabCaptcha, submitPhyVlabCaptcha, getPhyVlabSnapshot, ApiError, type PhyVlabCaptchaProof, type PhyVlabSnapshot } from '../../api'

export interface PhyVlabCaptchaDialogProps {
  /** 用户此前是因为什么被叫到这里来的（展示用，不参与逻辑） */
  reason?: string
  /** 验证并登录成功，回调带一次全新快照（服务端顺手抓好了） */
  onDone: (snapshot: PhyVlabSnapshot) => void
  onCancel: () => void
}

type Phase = 'starting' | 'ready' | 'verifying' | 'failed'

export default function PhyVlabCaptchaDialog({ reason, onDone, onCancel }: PhyVlabCaptchaDialogProps) {
  const [phase, setPhase] = useState<Phase>('starting')
  const [token, setToken] = useState('')
  const [captchaId, setCaptchaId] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  /** 已经提交过一次就不再重复提交：点选回调可能连发（阿里云在某些机型会重放一次） */
  const submittedRef = useRef(false)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone
  /** 自动重开挑战时保留上一次失败的原因（否则 effect 首行 setError('') 会直接抹掉提示） */
  const pendingErrorRef = useRef('')

  /* 开挑战：拿 token + captchaId。每次 attempt++ 都重开一份（换 jar、换 logintoken），
     因为失败过一次之后旧挑战已经作废了（服务端单次消费）。 */
  useEffect(() => {
    let cancelled = false
    submittedRef.current = false
    setPhase('starting')
    setError(pendingErrorRef.current)
    pendingErrorRef.current = ''
    startPhyVlabCaptcha()
      .then(async (r) => {
        if (cancelled) return
        /* 学校撤掉了验证码：服务端已顺手登录完成，直接拉快照收工 */
        if (r.alreadyLoggedIn || !r.token || !r.captchaId) {
          const snap = await getPhyVlabSnapshot(true)
          if (!cancelled) onDoneRef.current(snap.data)
          return
        }
        setToken(r.token)
        setCaptchaId(r.captchaId)
        setPhase('ready')
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '无法开始人机验证')
        setPhase('failed')
      })
    return () => {
      cancelled = true
    }
  }, [attempt])

  /* 接验证页的结果。origin 必须是本站（iframe 是不透明源，浏览器给的
     origin 会是 "null"，所以这里同时允许 null —— 但仍然要求 event.source
     是本组件那个 iframe，这是比 origin 更可靠的判据）。 */
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  useEffect(() => {
    function onMessage(ev: MessageEvent) {
      const data = ev.data as { type?: unknown; proof?: unknown } | null
      if (!data || data.type !== 'bjtu-phyvlab-captcha') return
      /* 只认自家 iframe 发来的：别的窗口/扩展即便知道 type 也过不去 */
      if (!iframeRef.current || ev.source !== iframeRef.current.contentWindow) return
      if (submittedRef.current || phase === 'verifying') return
      const p = data.proof as Partial<PhyVlabCaptchaProof> | undefined
      if (!p || typeof p.pass_token !== 'string' || typeof p.captcha_output !== 'string') {
        setError('没有收到有效的验证结果，请重新验证')
        setPhase('failed')
        return
      }
      submittedRef.current = true
      setPhase('verifying')
      setError('')
      submitPhyVlabCaptcha(token, {
        lot_number: String(p.lot_number ?? ''),
        captcha_output: p.captcha_output,
        pass_token: p.pass_token,
        gen_time: String(p.gen_time ?? '')
      })
        .then((snap) => onDoneRef.current(snap))
        .catch((err) => {
          submittedRef.current = false
          /* 验证码过期/没通过：服务端给的是 captcha-required，重开一份挑战并保留失败原因。
             其它错误（网络、绑定丢了）如实显示，让用户知道不是"再点一次就行"。 */
          const code = err instanceof ApiError ? err.code : undefined
          const msg = err instanceof Error ? err.message : '验证失败'
          if (code === 'captcha-required') {
            pendingErrorRef.current = msg
            setAttempt((n) => n + 1)
          } else {
            setError(msg)
            setPhase('failed')
          }
        })
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [token, phase])

  const retry = useCallback(() => {
    pendingErrorRef.current = ''
    setAttempt((n) => n + 1)
  }, [])

  const pageSrc = token
    ? `/api/platforms/phyvlab/captcha/page?token=${encodeURIComponent(token)}`
    : 'about:blank'

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="物理在线人机验证">
      {/* ⚠️ 这里的排版和全站其它弹层刻意不同：**iframe 必须尽量占满屏宽**。
          原因：阿里云点选面板是**定宽 302px**，再加大约 32px 的内边距 → 至少需要 334px。
          而 `.modal` 默认左右各 20px 内边距、外层还留 24px，360px 手机上 iframe 只剩
          296px —— 面板右侧会被裁掉一截，边上的图点不到，用户看到的就是"验证码加载不出来"
          （2026-11-25 线上首版的真实问题之一）。
          所以：`.modal` 的横向内边距改成 0，文字与按钮各自加 padding，iframe 直接铺满。 */}
      <div
        className="modal"
        style={{
          maxWidth: 'min(480px, 100vw)',
          padding: '18px 0 calc(18px + var(--safe-bottom))'
        }}
      >
        <div style={{ padding: '0 18px' }}>
          <h3>物理在线需要人机验证</h3>
          <p className="muted" style={{ marginTop: 0 }}>
            {reason || '学校要求每次登录前完成一次点选验证，完成后会自动继续登录。'}
          </p>
        </div>

        {phase === 'starting' && <p className="muted" style={{ padding: '0 18px' }}>正在准备验证…</p>}

        {(phase === 'ready' || phase === 'verifying') && captchaId && (
          <iframe
            ref={iframeRef}
            title="物理在线人机验证"
            /* 关键：**不加** allow-same-origin。页面里的第三方脚本因此跑在不透明源下，
               拿不到本站 cookie / localStorage，也不能通过 window.parent 读 DOM。
               只给 allow-scripts（点选组件本身必须执行 JS）。
               刻意不加 allow-top-navigation / allow-popups / allow-forms —— 这个页面
               不需要导航，给了反而是一个"用验证页把用户带去别处"的口子。 */
            sandbox="allow-scripts"
            src={pageSrc}
            /* 高 380：实测 SDK 面板 261px 高、距顶 37px，再加状态行与按钮，
               340 会贴边；380 留出余量。宽度铺满（见上面那段注释）。 */
            style={{ display: 'block', width: '100%', height: 380, border: 0, background: 'transparent' }}
          />
        )}

        <div style={{ padding: '0 18px' }}>
          {phase === 'verifying' && <p className="muted">验证通过，正在登录物理在线…</p>}
          {error && <div className="form-error">{error}</div>}

          <div className="modal-actions">
            {phase !== 'verifying' && (
              <button type="button" className="btn" onClick={retry}>
                {phase === 'failed' ? '重新开始验证' : '换一张验证码'}
              </button>
            )}
            <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={phase === 'verifying'}>
              取消
            </button>
          </div>

          <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
            验证只在这次登录中使用；页面运行在隔离沙箱里，读不到你的账号与本站数据。
          </p>
        </div>
      </div>
    </div>
  )
}
