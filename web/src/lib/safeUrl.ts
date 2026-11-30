/**
 * 外链白名单 —— 评审 M11 的前端一侧收口。
 *
 * ## 为什么服务端已经修了，前端还要再来一遍
 *
 * 服务端把从学校站点抓到的 href 收敛成了 http(s)（见 platformHttp.ts 的
 * `absoluteUpstreamUrl`），但那条防线有前提：**所有渲染路径都得从那里过**。
 * 而前端拿到的数据还有别的来源 —— 旧的本地缓存、PWA 离线快照、
 * 用户自己导出的备份文件、日后新增的接口。任何一条绕过去的路，
 * 落到 `<a href={t.url}>` 上就是一次同源脚本执行。
 *
 * 也就是说：服务端是「不让坏数据产生」，前端是「坏数据也不让它变成可点的链接」。
 * 两层都便宜，缺一层就等于只有一层。
 *
 * ## 这里做什么
 *
 * `safeExternalUrl(raw)` 返回可以直接放进 href 的字符串，或者 null（调用方不渲染链接）。
 * 规则收得很紧：
 *   · 只认 http / https；
 *   · 拒带 `user:pass@` 的地址（钓鱼的经典形状）；
 *   · **拒非 80/443 的端口** —— 学校这几个站都在标准端口上，
 *     而 `https://x.bjtu.edu.cn:8443` 这种写法没有任何正当用途，
 *     却常被用来绕过基于 host 的检测。
 *
 * 不接受外链的场景（比如只该指向本站内部的图片）应该用 `safeSameOriginPath`。
 */

/**
 * 是否含控制字符（C0 段与 DEL）。
 *
 * 为什么不用正则字面量：仓库 eslint 开了 `no-control-regex`，历史上有两处
 * 用 `\u0000-\u001f` 字面量的写法一直被报错。新增的校验不再复制那种写法，
 * 改成逐字符判断 —— 语义相同，也不会给 CI 添新错误。
 */
export function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

/** 只允许这两个 scheme；`javascript:` / `data:` / `blob:` / `vbscript:` 全部拒掉 */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])
/** 常用端口。空字符串表示"URL 里没写端口"，等价于默认端口。 */
const ALLOWED_PORTS = new Set(['', '80', '443'])

/**
 * 校验一个**绝对 URL** 是否可以安全地渲染成外链。
 *
 * 相对地址（如 `/mod/assign/view.php?id=1`）在这里返回 null ——
 * 外链位置不该出现相对地址，真的需要站内跳转请用 safeSameOriginPath。
 */
export function safeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text) return null
  /* 长度上限：MySQL/SQLite 都不拦，但一个 8KB 的 href 只可能是攻击载荷 */
  if (text.length > 2048) return null
  /* 显式的控制字符检查：URL 解析器会把制表符/换行**静默剥掉**，
     于是 "java\nscript:alert(1)" 会被解析成 javascript:alert(1)。
     先拦一遍再交给 URL，避免依赖实现的宽松行为。 */
  if (hasControlChar(text)) return null

  let u: URL
  try {
    u = new URL(text)
  } catch {
    return null
  }
  if (!ALLOWED_PROTOCOLS.has(u.protocol)) return null
  if (u.username || u.password) return null
  if (!ALLOWED_PORTS.has(u.port)) return null
  if (!u.hostname) return null
  return u.toString()
}

/**
 * 校验一个"**必须落到本站**"的地址（下载链接、安装包之类）。
 *
 * 与 `safeExternalUrl` 的差别是**同源要求**，而不是"任意 http(s)"：
 * 这里的调用点都把 URL 交给浏览器去下载/安装，用户看到的是一个"下载"按钮，
 * 点下去拿到的却是外站的东西 —— 这类问题任何前端校验都发生在**导航之后**，
 * 事后无法补救（安装包一旦装上是另一回事）。
 *
 * 允许两种输入：
 *   · 站内相对路径（`/download/latest`，按当前 origin 解析）；
 *   · 与当前 origin 完全相同的绝对地址（含协议与端口，避免 http/https 混用绕过）。
 * 其余一律返回 null，调用方保留 HTML 里写死的兜底地址。
 */
export function sameOriginUrlOrNull(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text || text.length > 2048) return null
  if (hasControlChar(text)) return null

  let u: URL
  try {
    /* 传 base 让相对路径也能解析；绝对地址的 origin 不受 base 影响 */
    u = new URL(text, window.location.origin)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  if (u.origin !== window.location.origin) return null
  return u.toString()
}

/**
 * 校验一个**站内相对路径**是否安全。用于"必须指向本站资源"的位置
 * （例如反馈里的截图）。
 *
 * 规则：必须以单个 `/` 开头（不能是 `//host`，那是协议相对 URL，会跳到外站），
 * 不能含 `..` 段，不能含反斜杠或控制字符。
 */
export function safeSameOriginPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const text = raw.trim()
  if (!text || text.length > 2048) return null
  if (!text.startsWith('/') || text.startsWith('//')) return null
  if (hasControlChar(text) || text.includes('\\')) return null
  /* 逐段检查 .. —— 只看字符串里有没有 ".." 会误伤 "a..b.png" 这种合法文件名 */
  for (const seg of text.split('/')) {
    if (seg === '..') return null
  }
  return text
}
