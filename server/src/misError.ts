/**
 * MisError 的类别（评审 A9，2026-10-23）：决定 fail()/misFail() 的 HTTP 状态码。
 * 此前统一映射 400 —— 学校门户宕机时用户收到「400 请求有问题」，排障方向全错。
 *   - input   用户输入 / 本地会话状态问题（密码错、会话过期、缺字段）→ 400
 *   - network 连不上学校门户（超时、拒连、DNS）→ 503，用户该「换个网络 / VPN / 稍后再试」
 *   - upstream 学校门户响应异常（页面改版、内容过大、跳转异常）→ 502，重试通常无解
 *
 * 独立放在零依赖模块里，供纯解析器（如 coursewareParser.ts）直接引用而不拉起 db/fetch 依赖链。
 */
export type MisErrorKind = 'input' | 'network' | 'upstream'

export class MisError extends Error {
  readonly kind: MisErrorKind
  /**
   * 是否为「本地错误」：请求尚未发出到学校门户就失败（会话不存在、参数缺失、
   * 本地加密失败等）。2026-11-29 高危修复 H-2：登录失败闸门必须区分这类错误，
   * 否则攻击者用随机 sid 即可把任意学号计到 429，形成定向 DoS 并毒化 NAT 出口。
   *
   * 刻意**不**新增 MisErrorKind 枚举值：kind 决定 HTTP 状态码（见 MIS_ERROR_STATUS），
   * 本地错误与真实密码错同为 400，只是"是否计入失败额度"不同，是两个正交维度。
   */
  readonly local: boolean
  constructor(message: string, kind: MisErrorKind = 'input', local = false) {
    super(message)
    this.kind = kind
    this.local = local
  }
}
