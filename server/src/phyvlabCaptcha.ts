/**
 * 物理在线（phyvlab）的**人机验证**（阿里云 Captcha 4 点选）中转。
 *
 * ## 为什么必须做（2026-11-24 实测）
 *
 * 学校给 phyvlab 的 Moodle 登录页加了 `initAlicom4`（阿里云点选验证），
 * 而且**不是"可疑时才出现"，是恒定出现**：
 *
 * ```
 * GET /login/index.php     → 200，含 #aliyun-captcha-element 与 initAlicom4({captchaId:'ddbaa08a…'})
 * POST /login/index.php    → 303 回登录页
 * GET  回登录页            → 「验证码错误」
 * POST /login/captcha_verify.php {} → {"ok":false,"msg":"验证参数不完整，请重试"}
 * ```
 *
 * 也就是说：**服务端拿账号密码直接 POST 已经永远登录不上了**。
 * 而旧的错误映射把它归成 `login-failed`（"请检查账号密码"）—— 用户去改密码，
 * 改一百次也没用。这是本次修复要解决的第一件事：把"要人机验证"如实告诉用户。
 *
 * ## 为什么不能服务端自己算
 *
 * 阿里云的 `captcha_output / pass_token` 是浏览器里跑出来的（JS 拼指纹、走
 * `captcha.alicaptcha.com` 的挑战接口）。服务端没有 JS 运行时，理论上能逆向，
 * 但那是在**绕过**学校的人机验证 —— 等于协助刷登录，不能做。
 *
 * ## 所以怎么做：把"人这一步"借给用户，但别让对方脚本碰到我们的凭证
 *
 * 流程：
 *   1. `POST /captcha/start`     服务端开一个干净的 CookieJar、GET 登录页、
 *                                解析出 captchaId，存一份 **待验证挑战**（5 分钟、单次）；
 *   2. `GET  /captcha/page`      返回一个只做一件事的 HTML：加载学校的 ct4.js、
 *                                渲染点选、成功后把 proof 用 postMessage 交给父窗口。
 *                                页面里**没有账号、没有密码、没有本站 cookie**；
 *   3. `POST /captcha/submit`    前端把 proof 交回来，服务端用**同一个 jar**
 *                                调 `captcha_verify.php`，通过后才提交登录表单。
 *
 * 关键安全点：那个 HTML 页面会被放进 `sandbox="allow-scripts"`（**不带**
 * allow-same-origin）的 iframe 里 —— 于是第三方脚本（阿里云 / 学校的 ct4.js）
 * 跑在**不透明源**下，读不到本站的 localStorage 与 cookie。这与上游 KMP 项目
 * 用 `https://app-captcha.invalid/` 假源、桌面端用本机回环地址是同一个思路。
 * 我们做不到换源，但 sandbox 能给出等价的隔离。
 *
 * 挑战 token 是 capability：256 位随机、单次使用、5 分钟过期、**绑定 userId**
 * 且绑定创建时的 CookieJar。即使泄露，别人也只能帮这位用户点一次验证码。
 */
import { randomBytes } from 'node:crypto'

/**
 * 本模块只用到 CookieJar 的 `clear()`。
 *
 * ⚠️ 刻意**不 import** `./mis.js`：那条链会一路拉到 bksy / grades / db，
 * 一 import 就打开数据库文件 —— 而这个模块的单测（scripts/test-host-gate-captcha.mts）
 * 要能在任何机器上裸跑、不产生任何副作用。用结构化类型就够了。
 */
export interface CaptchaJar {
  clear(): void
}

/**
 * 登录页是否要求人机验证。
 *
 * 判据与上游 `phyVlabLoginRequiresCaptcha` 一致，但**两条都要**：
 * `#aliyun-captcha-element` 是页面里的占位容器，`captcha_verify.php` 是提交脚本里的
 * 地址。只看前者会漏掉"容器改名了但校验还在"的改版，只看后者会漏掉纯前端方案。
 *
 * 放在本模块而不是 platformPhyvlab.ts：这两个函数是**纯字符串判定**，
 * 单测要能直接 import 它们而不连带把 db / 平台客户端整条依赖链拉起来
 * （那会打开数据库文件，测试跑起来就有副作用）。
 */
export function phyVlabLoginRequiresCaptcha(html: string): boolean {
  return html.includes('aliyun-captcha-element') || html.includes('/login/captcha_verify.php')
}

/** 从登录页里取阿里云 captchaId（32 位十六进制）；取不到返回 null */
export function parsePhyVlabCaptchaId(html: string): string | null {
  if (!phyVlabLoginRequiresCaptcha(html)) return null
  const m = /initAlicom4\s*\(\s*\{\s*captchaId\s*:\s*['"]([a-fA-F0-9]{32})['"]/.exec(html)
  return m ? m[1] : null
}

/** 挑战有效期：够用户点完，又短到不会被长期滥用 */
const CHALLENGE_TTL_MS = 5 * 60 * 1000
/** 同时在等的挑战上限（防止有人不停 start 把内存撑爆） */
const MAX_PENDING = 200

/**
 * 待验证挑战。`J` 是调用方传进来的 jar 的具体类型 ——
 * 本模块只用 `clear()`，但取回挑战的一方（platformPhyvlab）要拿它去发请求，
 * 不能丢掉原始类型。用泛型既保持了本模块的零依赖，又不强迫调用方做类型断言。
 */
export interface PendingCaptcha<J extends CaptchaJar = CaptchaJar> {
  token: string
  userId: number
  /** 与登录页同源的会话（cookie 必须和 captcha_verify / 登录 POST 是同一份） */
  jar: J
  /** 登录页上的 captchaId，前端渲染时要用 */
  captchaId: string
  /** 登录表单的隐藏字段（logintoken / anchor 等），验证通过后直接拿来提交 */
  loginFields: Record<string, string>
  loginUrl: string
  createdAt: number
  /** 单次使用：提交过一次就置位，无论成功失败都不允许重放 */
  consumed: boolean
}

const pending = new Map<string, PendingCaptcha<CaptchaJar>>()

/** 顺手清掉过期的（每次写入时调用，不需要额外的定时器） */
function sweep(now: number): void {
  for (const [token, item] of pending) {
    if (now - item.createdAt > CHALLENGE_TTL_MS) {
      /* 过期就把 jar 一起丢掉 —— 里面的 cookie 是学校站点的会话，留着没用且敏感 */
      item.jar.clear()
      pending.delete(token)
    }
  }
}

/**
 * 登记一个待验证挑战。
 *
 * 返回 token。同一用户重复 start 时先清掉旧的：手机上一刷新就会重新点一次，
 * 留着旧挑战只会让内存里堆一串再也用不到的 jar。
 */
export function createCaptchaChallenge(input: {
  userId: number
  jar: CaptchaJar
  captchaId: string
  loginFields: Record<string, string>
  loginUrl: string
}): string {
  const now = Date.now()
  sweep(now)
  for (const [token, item] of pending) {
    if (item.userId === input.userId) {
      item.jar.clear()
      pending.delete(token)
    }
  }
  /* 上限兜底：Map 保序，最早插入的就是最旧的 */
  if (pending.size >= MAX_PENDING) {
    const oldest = pending.keys().next().value
    if (oldest) {
      pending.get(oldest)?.jar.clear()
      pending.delete(oldest)
    }
  }
  const token = randomBytes(32).toString('base64url')
  pending.set(token, {
    token,
    userId: input.userId,
    jar: input.jar,
    captchaId: input.captchaId,
    loginFields: input.loginFields,
    loginUrl: input.loginUrl,
    createdAt: now,
    consumed: false
  })
  return token
}

/**
 * 取出一个挑战并**立即作废**（单次使用）。
 *
 * 所有失败原因都返回 null，由路由层统一回一句"验证会话已失效，请重新验证" ——
 * 不区分"不存在 / 过期 / 别人的 / 已用过"，避免这个接口变成探测他人挑战的工具。
 */
export function takeCaptchaChallenge<J extends CaptchaJar = CaptchaJar>(
  token: string,
  userId: number
): PendingCaptcha<J> | null {
  const now = Date.now()
  sweep(now)
  const item = pending.get(token)
  if (!item) return null
  /* 绑定校验：拿到别人的 token 也用不了 */
  if (item.userId !== userId) return null
  if (item.consumed) return null
  if (now - item.createdAt > CHALLENGE_TTL_MS) {
    item.jar.clear()
    pending.delete(token)
    return null
  }
  item.consumed = true
  pending.delete(token)
  /* 这里的断言是安全的：Map 里存的 jar 就是 createCaptchaChallenge 收到的那个对象，
     泛型只是把它的具体类型从调用方一路带回来（本模块从不新建 jar）。 */
  return item as PendingCaptcha<J>
}

/**
 * 只读地取回挑战的 captchaId（不消费）。
 *
 * 用途：验证页可能被刷新/重开，每次都要重新渲染同一份 captchaId；
 * 消费权留在 submit 那一步。captchaId 本身不是秘密 —— 它就明写在学校的登录页里。
 */
export function peekCaptchaId(token: string): string | null {
  sweep(Date.now())
  const item = pending.get(token)
  if (!item) return null
  if (item.consumed) return null
  return item.captchaId
}

/** 仅供测试：清空（并顺手释放 jar） */
export function resetCaptchaChallengesForTest(): void {
  for (const item of pending.values()) item.jar.clear()
  pending.clear()
}

/** 仅供测试/排障：当前待验证数量 */
export function pendingCaptchaCount(): number {
  return pending.size
}

/**
 * 验证页 HTML。
 *
 * 这份文档**刻意极简**：一个状态行 + 一个重试按钮 + 学校的 ct4.js。
 * 它不接收任何本站数据（token 只在父窗口里），也不读 cookie ——
 * 成功时只把 `{lot_number, captcha_output, pass_token, gen_time}` 交给父窗口。
 *
 * `captchaId` 必须校验成 32 位十六进制再拼进脚本：这个值是服务端从学校页面解析来的，
 * 正常不会出问题，但"把上游内容拼进 HTML"是本项目一贯要挡的一类注入
 * （评审里同样的坑出现过三次），所以宁可多一行断言。
 */
export function captchaPageHtml(captchaId: string): string {
  if (!/^[a-fA-F0-9]{32}$/.test(captchaId)) throw new Error('invalid captchaId')
  const scriptUrl = 'https://phyvlab.bjtu.edu.cn/login/ct4.js'
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>物理在线人机验证</title>
<style>
  :root { color-scheme: dark light; }
  body { font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; margin: 16px; }
  #msg { margin: 0 0 12px; }
  #box { min-height: 44px; }
  button { font: inherit; padding: 8px 14px; border-radius: 8px; cursor: pointer; }
  button[disabled] { opacity: .5; cursor: default; }
  .hint { opacity: .7; font-size: 13px; margin-top: 10px; }
</style>
</head>
<body>
<p id="msg" role="status">正在加载学校验证码…</p>
<div id="box"></div>
<button id="reload" type="button" disabled>重新加载</button>
<p class="hint">验证只用于这一次登录，结果直接交给本应用，不会保存。</p>
<script>
(function () {
  var msg = document.getElementById('msg');
  var box = document.getElementById('box');
  var reload = document.getElementById('reload');
  var widget = null;
  var timer = null;

  function say(t) { msg.textContent = t; }
  function fail(t) { clearTimeout(timer); say(t); reload.disabled = false; }

  function send(proof) {
    /* 只把四个字段交出去，不透传整个对象 —— 免得把阿里云塞进来的其它字段
       （可能含设备指纹）也带出去 */
    var payload = {
      lot_number: String(proof.lot_number || ''),
      captcha_output: String(proof.captcha_output || ''),
      pass_token: String(proof.pass_token || ''),
      gen_time: String(proof.gen_time || '')
    };
    if (!payload.pass_token || !payload.captcha_output) { fail('没有拿到验证结果，请重新加载。'); return; }
    parent.postMessage({ type: 'bjtu-phyvlab-captcha', proof: payload }, '*');
    say('已完成验证，正在登录，请稍候…');
  }

  function start() {
    say('正在加载学校验证码…');
    reload.disabled = true;
    box.innerHTML = '';
    widget = null;
    clearTimeout(timer);
    timer = setTimeout(function () { fail('学校验证码加载超时，请点「重新加载」。'); }, 15000);

    /* 2026-11-25 加的"渲染体检"。
       背景：首版 CSP 漏了 style-src 的阿里云域，SDK 的外链 CSS 被拦，
       而 SDK **照样触发 onReady**、只在控制台抛一个 Captcha4Error，
       页面上什么反应都没有 —— 用户看到的就是"验证码加载不出来"。
       光靠 onReady/onError 判断不出这种"能跑但画不出来"，所以这里在 ready
       之后补一次几何检查：SDK 根容器的可见面积为 0 就明确告诉用户是我们的问题，
       而不是让他对着空白框干等。 */
    function renderedArea() {
      var nodes = document.querySelectorAll('[class*=captcha4], [class*=aliyun]');
      var best = 0;
      for (var i = 0; i < nodes.length; i++) {
        var r = nodes[i].getBoundingClientRect();
        if (r.width * r.height > best) best = r.width * r.height;
      }
      return best;
    }

    function init() {
      if (typeof window.initAlicom4 !== 'function') { fail('学校验证码脚本加载失败，请点「重新加载」。'); return; }
      window.initAlicom4({ captchaId: '${captchaId}', product: 'bind', https: true }, function (obj) {
        widget = obj;
        var ready = function () {
          clearTimeout(timer);
          reload.disabled = false;
          /* 给 SDK 一帧时间把 DOM 挂上去再说 */
          setTimeout(function () {
            if (renderedArea() > 2000) { say('按提示完成点选验证。'); return; }
            fail('验证框没能显示出来。请点「重新加载」；若一直这样，请把这句话反馈给管理员（附带浏览器控制台的报错）。');
          }, 300);
        };
        var hook = obj.onReady || obj.onNextReady;
        if (typeof hook === 'function') hook.call(obj, ready); else ready();
        obj.onError(function () { say('验证码出现异常，请点「重新加载」。'); });
        obj.onSuccess(function () {
          var proof = null;
          try { proof = obj.getValidate(); } catch (e) { proof = null; }
          if (!proof) { fail('没有拿到验证结果，请重新加载。'); return; }
          send(proof);
        });
        try { obj.showCaptcha(); } catch (e) { /* 需要用户点一下才出，忽略 */ }
      });
    }
    if (typeof window.initAlicom4 === 'function') init();
    else {
      var s = document.createElement('script');
      s.src = '${scriptUrl}';
      s.onload = init;
      s.onerror = function () { fail('学校验证码脚本加载失败（校园网外不可用），请连接校园网后重试。'); };
      document.head.appendChild(s);
    }
  }

  reload.onclick = function () {
    if (widget && typeof widget.reset === 'function') { try { widget.reset(); } catch (e) {} }
    start();
  };
  start();
})();
</script>
</body>
</html>`
}

/**
 * 验证页的 CSP。
 *
 * 与全站那份（`default-src 'self'`）**必须不同** —— 这个页面本来就要加载学校的
 * ct4.js 和阿里云的挑战组件，用全站策略会直接白屏。所以只在**这一条路由**上
 * 覆盖，其余仍然锁死：`default-src 'none'`、`base-uri 'none'`、`form-action 'none'`。
 *
 * ## 2026-11-25 修正：漏了 `style-src-elem` 的阿里云域
 *
 * 首版只写了 `style-src 'unsafe-inline'`，没有放行 `static.alicaptcha.com`。
 * 阿里云 Captcha4 会注入一张外链样式表：
 *
 * ```
 * https://static.alicaptcha.com/v4/static/v1.0.0-aly/css/gcaptcha4.css
 * ```
 *
 * 被 CSP 拦掉之后，SDK 把它归成"资源加载失败"，直接抛
 * `Captcha4Error: 网络不给力` —— 用户看到的就是一个**空白框加一句网络错误**，
 * 而真实原因是我们的策略写漏了一个域。这个错误信息极具误导性（会让人去查网络），
 * 所以这里把 `img` / `style` / `font` / `connect` 四类都按阿里云实际用到的域写全。
 *
 * ## 域清单怎么来的
 *
 * 不是猜的，是从 `ct4.js` 里提取的字面量 + 实测被拦的请求：
 * `static.alicaptcha.com`（JS/CSS）、`captcha.alicaptcha.com` 与
 * `captchabak.alicaptcha.com`（挑战接口，`connect-src`）、`monitor.geetest.com`（埋点）。
 *
 * ## 为什么 style 仍然要 'unsafe-inline'
 *
 * 阿里云组件用内联 style 布局（点选图、滑块位置都在 style 属性里），
 * 而那属于 `style-src-attr`，没法算哈希。放开它不会引入脚本执行面 ——
 * 这个页面不接收任何用户输入拼进 HTML（captchaId 已断言 32 位十六进制）。
 */
export function captchaPageCsp(): string {
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline' https://phyvlab.bjtu.edu.cn https://*.alicaptcha.com https://*.geetest.com",
    "connect-src https://*.alicaptcha.com https://*.geetest.com",
    "img-src https://*.alicaptcha.com https://*.geetest.com data: blob:",
    /* ⚠️ 必须有 alicaptcha：SDK 的外链 CSS 就挂在这里，漏了会得到"网络不给力" */
    "style-src 'unsafe-inline' https://*.alicaptcha.com https://*.geetest.com",
    "font-src https://*.alicaptcha.com https://*.geetest.com data:",
    "frame-src https://*.alicaptcha.com https://*.geetest.com",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join('; ')
}
