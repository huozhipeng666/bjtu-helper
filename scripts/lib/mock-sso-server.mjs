/**
 * 本地模拟「MIS 门户 + 学校统一身份认证」，用于**离线、可重复**地验证登录流程。
 *
 * 为什么需要它：真实冒烟每次都要访问 mis.bjtu.edu.cn / sso.bjtu.edu.cn，
 * 校园网外经常超时（实测连接超时 10s），每个用例都要重跑一遍，既慢又不可重复，
 * 而且会在学校侧留下真实的失败登录记录。把这几页按真实结构复刻一份，
 * 就能稳定验证我们**自己的解析与提交逻辑**——学校改版时才需要更新这里。
 *
 * 复刻依据（2026-10 实测抓到的页面）：
 *   - `GET {MIS}/auth/nsso/?next=/`  → 302 → `{SSO}/o/authorize/?response_type=code&…`
 *   - 登录页：`<form method="post" id="loginForm" action="/sso/login">`，
 *     可见 input 只有 username / password / submit，
 *     隐藏 input 含 flowId / client_id / redirect_uri / response_type / scope / state …
 *   - SM2 公钥在页面脚本 `var ssoConfig = {…,"sm2":{"enabled":true,"publicKey":"…"}}`
 *   - `POST {SSO}/sso/login` 成功 → 302 → `{MIS}/auth/ncallback/?code=…` → `{MIS}/home/`
 *   - 失败时 HTTP 仍是 200，正文是登录页 + `var error = {"code":40400,"msg":"…"}`
 *
 * ⚠️ **必须起两个独立站点**（MIS 与 SSO 各一个端口）：
 *    登录成功的判据里有一条 `finalUrl.host === MIS_HOST`，如果两边同源，
 *    这条判据就永远成立，测试会退化成"只要没报错就算通过"，失去意义。
 */
import { createServer } from 'node:http'
import { sm2Decrypt, sm2KeyPair } from './sm2-tool.mjs'

/**
 * 每次起 mock 都**新生成一对密钥**，并用它的私钥真解密。
 *
 * 为什么不写死学校那把真实公钥：那把的私钥在学校手里，mock 解不开，
 * 就只能退化成"看字符串像不像密文"——那样连**密码错**都测不出来
 * （错误密码照样加密成合法密文，mock 会放行），失败路径等于没测。
 * 用自己生成的密钥对，才能既走真实的 SM2 加密路径、又验证密码对错。
 */
export const MOCK_KEY_PAIR = sm2KeyPair()

/** 测试账号：只有这些学号能登录成功 */
export const MOCK_ACCOUNTS = new Map([
  ['20231234', { password: 'student-pass-123', name: '张三', identity: '本科生', department: '计算机科学与技术学院' }],
  ['20239999', { password: 'second-pass-456', name: '李四', identity: '本科生', department: '电子信息工程学院' }]
])

const LOGIN_FLOW_ID = 'flow-17efc7553d33423ab5a109da2c1b93fa'
const CLIENT_ID = 'aGex8GLTLueDZ0nW2tD3DwXnSA3F9xeFimirvhfo'

/** SSO 登录页。errorJson 传 'null' 表示没有错误，传 JSON 字符串则渲染成 `var error = {…}` */
function loginPageHtml(errorJson) {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>统一身份认证</title>
<script src="/js/sm2.min.js"></script></head>
<body>
<div id="default" class="container">
  <div class="system">统一身份认证</div>
  <div class="service" id="targetSystem">校园信息门户(MIS)</div>
  <form method="post" id="loginForm" action="/sso/login">
    <div class="form-group"><label><span>用户名</span>
      <input type="text" class="form-control" name="username" id="username"></label></div>
    <div class="form-group"><label><span>密码</span>
      <input type="password" class="form-control" name="password" id="password" autocomplete="off"></label></div>
    <div class="form-group"><input class="btn btn-login" type="submit" name="submit" value="登录"></div>
    <div style="display: none;">
      <input name="loginType" value="username_password"/>
      <input name="flowId" value="${LOGIN_FLOW_ID}"/>
      <input name="client_id" value="${CLIENT_ID}"/>
      <input name="redirect_uri" value="/auth/ncallback/?redirect_to=/"/>
      <input name="response_type" value="code"/>
      <input name="scope" value=""/>
      <input name="state" value="1792484734"/>
      <input name="captcha" value=""/>
      <input name="delegator" value=""/>
      <input name="tokenCode" value=""/>
      <input name="continue" value=""/>
      <input name="asserts" value=""/>
      <input name="pageFrom" value=""/>
    </div>
  </form>
</div>
<div id="captchaParent" style="display: none"></div>
<div id="language" style="display: none">zh_cn</div>
<script type="text/javascript">
    var config = {};
    config.flowId = "${LOGIN_FLOW_ID}";
    var error = ${errorJson};
    var ssoConfig = {"ucAddress":"https://uc.bjtu.edu.cn","hostCheckRegex":"sso\\\\.bjtu\\\\.edu\\\\.cn","sm2":{"enabled":true,"publicKey":${JSON.stringify(MOCK_KEY_PAIR.publicKey)}},"challenge":"56GgKZJqRsmUAc6qP7Fzhg==","loginUi":{"themeTokens":{}}};
</script>
</body></html>`
}

function homePageHtml(account) {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>校园信息门户</title></head>
<body>
<div class="name_right">
  <h3><a href="/home/">${account.name}（${account.identity}）</a></h3>
  <div class="nr_con">
    <span>身份：${account.identity}</span>
    <span>部门：${account.department}</span>
  </div>
</div>
</body></html>`
}

/**
 * MIS `/module/module/10/` 的自动提交表单（抄真实结构：id 固定 `redirect`）。
 * aaLogin 只取 `form#redirect` 的 action，然后 GET 它 —— 所以这里必须真的
 * 有这个 id，写错成 `redirectForm` 会让"跳转票据获取失败"用例永远失败在
 * 错误的原因上。
 */
function aaRedirectHtml(action) {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>正在跳转…</title></head>
<body>
<form method="get" id="redirect" action="${action}">
  <input type="hidden" name="ticket" value="mock-aa-ticket" />
  <input type="submit" value="继续" />
</form>
<script>document.getElementById('redirect').submit()</script>
</body></html>`
}

/** 一个 49 格占用格子的底色。默认给「周一第 1 节 = 排课」其余空闲的一行。 */
const OCC_CELL_STYLES = {
  free: 'background-color: #fff',
  scheduled: 'background-color: #e46868',
  exam: 'background-color: #394ed6',
  experiment: 'background-color: #77bf6d'
}

const OCC_WEEKDAY_CN = ['一', '二', '三', '四', '五', '六', '日']

/**
 * 教室占用页（`/classroom/timeholdresult/room_view/`）。
 *
 * 结构与真实页面一致：表头行用 `<th>`，之后每行 1 个教室名格 + 49 个
 * 带 `title="星期X 第Y节"` 的格子，占用只看 `background-color`。
 *
 * 默认给两间教室，其中一间周一第 1 节是排课 —— 冒烟脚本据此断言
 * "确实解析出了占用"，而不是只看 rooms 非空（空表也会 rooms 非空地通过）。
 */
export function occupancyPageHtml(rooms = [
  { name: 'SY101 (90)', filled: { 1: OCC_CELL_STYLES.scheduled } },
  { name: 'SY102 (32)', filled: {} }
]) {
  const head = `<tr><th>教室</th>${OCC_WEEKDAY_CN.flatMap((d) =>
    Array.from({ length: 7 }, (_, p) => `<th>周${d}<br>第${p + 1}节</th>`)
  ).join('')}</tr>`
  const body = rooms
    .map((r) => {
      const cells = OCC_WEEKDAY_CN.flatMap((d, di) =>
        Array.from({ length: 7 }, (_, p) => {
          const style = r.filled[p + 1 + di * 0] ?? OCC_CELL_STYLES.free
          return `<td title="星期${d} 第${p + 1}节" style="${style}"></td>`
        })
      ).join('')
      return `<tr><td>${r.name}</td>${cells}</tr>`
    })
    .join('')
  /* 学期下拉：故意让「新到旧」排序且当前项不在第一项 —— 这条正是
     上游踩过的坑（取第一项会拿错学期）。 */
  const select = `<select name="zxjxjhh">
  <option value="2026-2027-2-2">2026-2027-2</option>
  <option value="2026-2027-1-2">2026-2027-1</option>
  <option value="2025-2026-2-2" selected>2025-2026-2</option>
</select>`
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>教室借用查询</title></head>
<body>
<div class="search">${select}</div>
<table class="room-grid"><thead>${head}</thead><tbody>${body}</tbody></table>
</body></html>`
}

/**
 * @typedef {object} MockStats
 * @property {Record<string, string>[]} loginAttempts  SSO 收到的每次登录表单（原样）
 * @property {Map<string, {password:string,name:string,identity:string,department:string}>} sessions  MIS 侧已换出的会话
 * @property {number} homeHits  MIS 首页被成功渲染的次数
 */

/**
 * 起一个模拟站点。
 *
 * @param {object} opts
 * @param {'mis'|'sso'} opts.role  mis = 信息门户，sso = 统一身份认证
 * @param {() => string} [opts.ssoOrigin]  role=mis 时，SSO 站点地址（用于 302 跳过去）
 * @param {() => string} [opts.misOrigin]  role=sso 时，MIS 站点地址（用于回跳）
 * @param {Map<string, {password:string,name:string,identity:string,department:string}>} [opts.accounts]
 *        可登录的账号表，缺省用 MOCK_ACCOUNTS。调用方常需要自己一批学号（限流用例会
 *        故意造很多号），所以这里必须可覆盖，不能写死成模块级常量。
 * @param {string} [opts.homeStatusJson] role=mis 时 `/osys_ajax_wrap/` 的响应体；
 *        缺省给一份正常的三字段 JSON。传畸形 JSON 可测解析失败分支。
 * @returns {Promise<{port:number, origin:string, stats:MockStats, close:()=>Promise<void>}>}
 */export function startMockSite(opts) {
  /** 站点自身的会话表：sid → 账号。MIS 与 SSO 各记各的，跟真实系统一样。 */
  const stats = { loginAttempts: [], sessions: new Map(), homeHits: 0 }
  const accounts = opts.accounts ?? MOCK_ACCOUNTS

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const self = () => `http://127.0.0.1:${server.address().port}`

    /* ───────────────── MIS 门户 ───────────────── */
    if (opts.role === 'mis') {
      /* SSO 入口：必须 302 到**另一台主机**，这样 startMisSession 里
         "最终 URL 是否落在 SSO 主机" 的判据才真正被测到 */
      if (url.pathname === '/auth/nsso/') {
        const sso = opts.ssoOrigin()
        res.writeHead(302, {
          Location:
            `${sso}/o/authorize/?response_type=code&client_id=${CLIENT_ID}` +
            `&state=1792484707&redirect_uri=${encodeURIComponent(self() + '/auth/ncallback/?redirect_to=/')}`
        })
        res.end()
        return
      }

      /* SSO 回跳：用票据换来**本门户自己**的会话 cookie，再落到首页。
         ⚠️ 这一步不能省：cookie 是按主机存的，SSO 那边种的 cookie 发不到 MIS 来。
         真实系统也是在这里换票据，我们照做，登录成功的判据才有意义。 */
      if (url.pathname === '/auth/ncallback/') {
        const code = url.searchParams.get('code') ?? ''
        const username = code.startsWith('tok:') ? code.slice(4) : ''
        const account = accounts.get(username)
        if (!account) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end('<html><body>invalid code</body></html>')
          return
        }
        const sid = 'mis-' + Math.random().toString(36).slice(2)
        stats.sessions.set(sid, account)
        res.writeHead(302, {
          'Set-Cookie': `MISSESSION=${sid}; Path=/; HttpOnly`,
          Location: `${self()}/home/`
        })
        res.end()
        return
      }

      if (url.pathname === '/home/' || url.pathname === '/home') {
        const m = /MISSESSION=([^;]+)/.exec(req.headers.cookie ?? '')
        const account = m ? stats.sessions.get(m[1]) : undefined
        if (!account) {
          res.writeHead(302, { Location: `${opts.ssoOrigin()}/o/authorize/` })
          res.end()
          return
        }
        stats.homeHits++
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(homePageHtml(account))
        return
      }

      /* 首页账户状态：新邮件数 / 校园卡余额 / 校园网余额。
         真实平台这个地址**不带登录态时返回 HTML 登录页**（302 到 SSO），
         所以这里也照做 —— 否则"会话失效"这条分支在 mock 上永远测不到。 */
      if (url.pathname === '/osys_ajax_wrap/' || url.pathname === '/osys_ajax_wrap') {
        const m = /MISSESSION=([^;]+)/.exec(req.headers.cookie ?? '')
        const account = m ? stats.sessions.get(m[1]) : undefined
        if (!account) {
          res.writeHead(302, { Location: `${opts.ssoOrigin()}/o/authorize/` })
          res.end()
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        /* `MOCK_HOME_STATUS` 让用例能换成畸形响应测解析失败分支 */
        res.end(opts.homeStatusJson ?? '{"newmail_count":"3","ecard_yuer":"88.00","net_fee":"19.50"}')
        return
      }

      /* MIS → AA 的免登录跳转页（module/10）：页面里有一个自动提交的
         `form#redirect`，action 指向教务。真实系统也是这张表单，
         我们照原样复刻 —— aaLogin 依赖它的 action 取跳转地址。
         ⚠️ 没有 MISSESSION 就 302 到 SSO：这样"教务跳转票据取不到"这条
         失败分支在 mock 上真的能被测到，而不是永远成功。 */
      if (url.pathname === '/module/module/10/' || url.pathname === '/module/module/10') {
        const m = /MISSESSION=([^;]+)/.exec(req.headers.cookie ?? '')
        const account = m ? stats.sessions.get(m[1]) : undefined
        if (!account) {
          res.writeHead(302, { Location: `${opts.ssoOrigin()}/o/authorize/` })
          res.end()
          return
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(aaRedirectHtml(`${opts.aaOrigin()}/sso/aa/`))
        return
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('mis: not found ' + url.pathname)
      return
    }

    /* ───────────────── 教务（aa）─────────────────
       只复刻教室占用要用到的两个入口：
         - `/sso/aa/`     ：免登录跳转的落点（只要求落在 aa 主机上）
         - `/classroom/timeholdresult/room_view/`：教室 × 7 天 × 7 节占用矩阵
       其余路径 404 —— 让"忘记接线"以 404 的形式暴露，而不是静默返回空页。 */
    if (opts.role === 'aa') {
      if (url.pathname.startsWith('/classroom/timeholdresult/room_view')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(opts.occupancyHtml ?? occupancyPageHtml())
        return
      }
      if (url.pathname.startsWith('/sso/aa')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>aa</body></html>')
        return
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('aa: not found ' + url.pathname)
      return
    }

    /* ───────────────── 统一身份认证 ───────────────── */
    if (url.pathname === '/o/authorize/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(loginPageHtml('null'))
      return
    }

    if (url.pathname === '/sso/login' && req.method === 'POST') {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        const form = Object.fromEntries(new URLSearchParams(body))
        stats.loginAttempts.push(form)

        const username = form.username ?? ''
        const submitted = form.password ?? ''
        const account = accounts.get(username)

        /* 真解密一次：这一步同时验证了三件事 ——
           ① 我们确实做了 SM2 加密；② 用的是登录页下发的公钥；③ 密文格式（C1C3C2）正确。
           任何一环错了，这里解出来就是垃圾或直接抛错，登录不可能成功。 */
        let plain = ''
        try {
          plain = account ? sm2Decrypt(submitted, MOCK_KEY_PAIR.privateKey) : ''
        } catch {
          plain = ''
        }

        if (!account || plain !== account.password) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(loginPageHtml(JSON.stringify({ code: 40400, msg: '账号或密码错误' })))
          return
        }

        /* 票据里带上账号名，让 MIS 的 ncallback 能"换出"它自己的会话 —— 真实
           系统里票据是服务端存的随机串，这里用可见形式只是为了让 mock 无需共享状态。 */
        res.writeHead(302, {
          Location: `${opts.misOrigin()}/auth/ncallback/?code=${encodeURIComponent('tok:' + username)}&redirect_to=/`
        })
        res.end()
      })
      return
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' })
    res.end('sso: not found ' + url.pathname)
  })

  return new Promise((resolve, reject) => {
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      resolve({
        port,
        origin: `http://127.0.0.1:${port}`,
        stats,
        close: () => new Promise((r) => server.close(r))
      })
    })
  })
}

/** 一次起好 MIS + SSO + AA 三个站点并互相接线，返回 { mis, sso, aa, close }
 *  @param {{homeStatusJson?: string, occupancyHtml?: string}} [overrides] 透传给 MIS / AA 站点的覆盖项
 */
export async function startMockSsoPair(overrides = {}) {
  /* 三台站点的地址要互相引用，而它们的端口是 listen 之后才知道的，
     所以先用可变容器占位、拿到地址后再填 —— 直接写 `() => mis.origin`
     会让 MIS 把自己当成 SSO，302 原地打转。 */
  const addr = { mis: '', sso: '', aa: '' }
  const mis = await startMockSite({
    role: 'mis',
    ssoOrigin: () => addr.sso,
    aaOrigin: () => addr.aa,
    ...(overrides.homeStatusJson !== undefined ? { homeStatusJson: overrides.homeStatusJson } : {})
  })
  const sso = await startMockSite({ role: 'sso', misOrigin: () => addr.mis })
  const aa = await startMockSite({
    role: 'aa',
    ...(overrides.occupancyHtml !== undefined ? { occupancyHtml: overrides.occupancyHtml } : {})
  })
  addr.mis = mis.origin
  addr.sso = sso.origin
  addr.aa = aa.origin
  return {
    mis,
    sso,
    aa,
    close: async () => {
      await Promise.all([mis.close(), sso.close(), aa.close()])
    }
  }
}
