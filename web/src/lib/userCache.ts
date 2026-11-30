/**
 * 本地用户快照：让"已经登录过的人"打开 App 时不必等 `me()` 回来才看到界面。
 *
 * 背景（实测数据，4G 限速 + 4x CPU 冷启动）：
 *   骨架壳 393ms 就能画出来，但真实界面（顶栏头像/昵称、底栏）要等到 856ms —
 *   中间那 460ms 里，大头是 `GET /api/auth/me` 这一跳（启动流程必须等它才知道
 *   用户是谁）。可这份数据**上一次打开时就已经在手机上了**，没有任何理由再等一次网络。
 *
 * 做法：把上一次 `me()` 返回的用户行存进 localStorage，下次启动直接用。
 * 随后 `me()` 照常在后台跑一遍校验 —— 拿到结果就覆盖，token 失效（401）就照常
 * 清 token 落回登录/游客态。也就是说：**快照只用于"先画出来"，不用来判断登录是否有效**。
 *
 * ⚠️ 必须按"当前会话"分桶：
 *   同一台手机上换账号（登出→登录别人）后，如果直接读同一份快照，会在顶栏
 *   短暂显示上一个账号的昵称与头像 —— 那是明确的隐私问题，不是"小瑕疵"。
 *   分桶后旧会话的快照读不到，自然回落到骨架壳。
 *
 *   ⚠️ 评审 H5 后**不能再用 token 当桶键**：会话已改为 HttpOnly Cookie，JS 读不到
 *   token（那正是修复目的）。改用 `getLocalSessionScope()` 提供的**本地随机作用域标识** ——
 *   它只是 localStorage 里的一个随机串，服务端不认识它，泄漏它没有任何意义。
 *   登录/登出时由 App 调用 `rotateLocalSessionScope()` 换一个新的作用域，
 *   于是"换号后读到上一个人的快照"这件事依然不会发生。
 *
 * ⚠️ 存的内容只限"顶栏要用的展示字段"。用户行里还有 role（管理员判定）等，
 *   把它们一起缓存会让"本地数据"参与权限判断 —— 权限必须每次由服务端说了算。
 */
import type { User } from '../types'
import { getLocalSessionScope } from '../api'

const KEY_PREFIX = 'bjtu-user-snapshot:'

/** 只保留渲染顶栏所需的字段；其余一概不落盘（见文件头第 2 条 ⚠️） */
type Snapshot = Pick<User, 'id' | 'username' | 'nickname' | 'avatar' | 'isGuest' | 'theme' | 'accent'> & {
  /** 存快照时的作用域标识，用于校验"这份快照还属于当前会话吗" */
  scope: string
}

/** 作用域摘要：不需要密码学强度，只要"不同作用域得到不同短串"。与 sw.js 的 djb2 一致 */
function digest(s: string): string {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

function keyFor(scope: string): string {
  return KEY_PREFIX + digest(scope)
}

/**
 * 读快照。任何异常（隐私模式禁 localStorage、旧版本残留的坏 JSON）都返回 null ——
 * 这条路径失败只等于"没有加速"，绝不能让 App 打不开。
 *
 * 评审 H5：入参从 token 改为可选的 scope（缺省用当前本地作用域），
 * 因为 token 现在是 HttpOnly、JS 读不到。
 */
export function readUserSnapshot(scope?: string): User | null {
  const s0 = scope || getLocalSessionScope()
  if (!s0) return null
  try {
    const raw = localStorage.getItem(keyFor(s0))
    if (!raw) return null
    const s = JSON.parse(raw) as Snapshot
    /* 形状校验：字段缺失或类型不对就整份丢弃。宁可退回骨架壳，也不要把
       半份数据渲染出去（例如 nickname 是 undefined 会在顶栏显示 "undefined"）。 */
    if (s.scope !== digest(s0) || typeof s.id !== 'number' || typeof s.nickname !== 'string') return null
    return {
      id: s.id,
      username: s.username,
      nickname: s.nickname,
      avatar: s.avatar ?? null,
      isGuest: s.isGuest,
      theme: s.theme,
      accent: s.accent ?? null
    } as User
  } catch {
    return null
  }
}

export function writeUserSnapshot(u: User, scope?: string): void {
  const s0 = scope || getLocalSessionScope()
  if (!s0) return
  try {
    const s: Snapshot = {
      id: u.id,
      username: u.username,
      nickname: u.nickname,
      avatar: u.avatar ?? null,
      isGuest: u.isGuest ?? false,
      theme: u.theme,
      accent: u.accent ?? null,
      scope: digest(s0)
    }
    localStorage.setItem(keyFor(s0), JSON.stringify(s))
  } catch {
    /* 配额满 / 隐私模式：不影响功能 */
  }
}

/** 登出或凭据失效时清掉**当前作用域**的快照（不清别的账号的，避免误伤） */
export function clearUserSnapshot(scope?: string): void {
  const s0 = scope || getLocalSessionScope()
  if (!s0) return
  try {
    localStorage.removeItem(keyFor(s0))
  } catch {
    /* 忽略 */
  }
}

/* 存快照会留下历史残留（每次重新签发游客 token 都是一个新作用域）。
   启动时顺手清理：只保留当前作用域那一份，其余全删。
   为什么值得做：游客会话有效期 14 天，一个活跃访客一年能攒下二十几个桶，
   每个几百字节，虽不致命但属于纯垃圾 —— 而清理成本是一次 localStorage 遍历。 */
export function pruneUserSnapshots(keepScope?: string): void {
  try {
    const keepScopeVal = keepScope ?? getLocalSessionScope()
    const keep = keepScopeVal ? keyFor(keepScopeVal) : ''
    const dead: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k && k.startsWith(KEY_PREFIX) && k !== keep) dead.push(k)
    }
    for (const k of dead) localStorage.removeItem(k)
  } catch {
    /* 忽略 */
  }
}
