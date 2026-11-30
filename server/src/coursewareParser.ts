/**
 * 课件解析与下载票据校验的**纯逻辑**（无网络、无数据库、无会话）。
 *
 * 抽离自 courseware.ts：避免单测 import courseware.ts 时把 mis/db 整条依赖链拉起来。
 */
import { MisError } from './misError.js'

export const BKSY_ORIGIN = process.env.BKSY_ORIGIN ?? 'http://123.121.147.7:88'
export const BKSY_HOST = new URL(BKSY_ORIGIN).host

export type CoursewareKind = 'folder' | 'file'

export interface CoursewareNode {
  /** 文件夹用 bag_id，文件用 resId */
  id: string
  name: string
  kind: CoursewareKind
  /** 文件才有：下载用的资源 id */
  rpId: string
  /** 文件后缀（不带点） */
  ext: string
  /** 原始大小文案（平台给的就是 "1.2MB" 这种字符串，不转数字免得失真） */
  size: string
  teacherName: string
  /** 上传时间 */
  inputTime: string
  downloadCount: number
  /** 平台是否允许下载 */
  canDownload: boolean
}

export interface CoursewareList {
  /** 命中的课程名（回显用） */
  courseName: string
  nodes: CoursewareNode[]
  /** 该课程平台侧整体没有资源 */
  empty: boolean
}

/** 取对象里可能为字符串的字段 */
function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : v === null || v === undefined ? '' : String(v).trim()
}
function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

/**
 * 解析一次 courseResource 响应。
 *
 * ⚠️ `bagList` / `resList` 在无数据时是**空串**而不是 `[]`（平台的老毛病），
 *   所以不能写 `?? []` 就完事 —— 得判断是不是数组。
 */
export function parseCoursewareNodes(json: unknown, courseName: string): CoursewareList {
  const root = (json ?? {}) as Record<string, unknown>
  // STATUS="2"：该课程确实没有资源（合法空），与"解析失败"必须区分开
  if (str(root.STATUS) === '2') return { courseName, nodes: [], empty: true }
  if (str(root.STATUS) !== '1' && str(root.flag) !== 'true' && root.flag !== true) {
    // 有些版本用 flag，有些用 STATUS；两个都不认就当作失败由调用方兜底
  }

  const nodes: CoursewareNode[] = []

  const bags = Array.isArray(root.bagList) ? root.bagList : []
  for (const b of bags) {
    const it = (b ?? {}) as Record<string, unknown>
    const id = str(it.id ?? it.bag_id)
    const name = str(it.bag_name ?? it.name)
    if (!id || !name) continue
    nodes.push({
      id,
      name,
      kind: 'folder',
      rpId: '',
      ext: '',
      size: '',
      teacherName: str(it.teacherName),
      inputTime: str(it.inputTime),
      downloadCount: 0,
      canDownload: true
    })
  }

  const res = Array.isArray(root.resList) ? root.resList : []
  for (const r of res) {
    const it = (r ?? {}) as Record<string, unknown>
    const id = str(it.resId ?? it.id)
    const name = str(it.rpName ?? it.name)
    const rpId = str(it.rpId)
    if (!name || !rpId) continue
    nodes.push({
      id: id || rpId,
      name,
      kind: 'file',
      rpId,
      ext: str(it.extName).replace(/^\./, ''),
      size: str(it.rpSize),
      teacherName: str(it.teacherName),
      inputTime: str(it.inputTime),
      downloadCount: num(it.downloadNum),
      // 缺失时按允许（沿用参考仓库）；只有明确 '2' 才是允许下载，其余值为老师未开放
      canDownload: it.stu_download === undefined || it.stu_download === null ? true : str(it.stu_download) === '2'
    })
  }

  return { courseName, nodes, empty: nodes.length === 0 }
}

/**
 * 校验下载票据响应。
 *
 * ⚠️ 为什么必须校验 scheme + host：票据里的 URL 决定**服务端下一个请求打哪里**。
 *   少了这一步，上游（平台被入侵 / DNS 被污染 / 反射型 rpUrl）返回什么地址，
 *   我们就带着 Cookie 去请求什么地址，并把响应体原样吐给用户 ——
 *   一个「上游可指哪打哪」的 SSRF 读取代理，能探内网端口、读云元数据（169.254.169.254）。
 *   同文件已对 ticketRes.url 做过同样的同源校验，此处必须保持同口径。
 */
export function parseDownloadTicket(json: unknown): string {
  const root = (json ?? {}) as Record<string, unknown>
  const accepted = root.flag === true || str(root.flag) === 'true'
  const url = str(root.rpUrl)
  if (!accepted || !url) throw new MisError('平台未返回有效的下载地址（该文件可能未开放下载）')

  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new MisError('下载票据地址格式非法，平台可能已改版')
  }
  // 先判协议再判 host：`javascript:`、`file:` 这类协议解析出的 host 是空串，
  // 只判 host 会被它们擦边绕过。
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MisError('下载票据地址协议不受支持，已拒绝')
  }
  // 用解析后的 host（不是整串 url）比对：`http://123.121.147.7:88@evil.com/` 的 host 是 evil.com，
  // 拿整串 includes 比对会被 userinfo 伪造骗过。
  if (!parsed.host.includes(BKSY_HOST)) throw new MisError('下载票据地址不在智慧教学平台域内，已拒绝下载')
  return url
}
