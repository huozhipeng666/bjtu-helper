/**
 * 学校主机的**请求节流闸门**（对齐上游 v2.0.2 的 `HostRequestPolicy` / `HostRequestGate`）。
 *
 * ## 为什么需要（2026-11-24 实测）
 *
 * 教务 aa 有短窗口限流。用生产机对它连打 12 次不带任何间隔的 GET：
 *
 * ```
 * # 1 302 30ms   # 5 302 6ms   #  9 503 len=592 4ms
 * # 2 302  6ms   # 6 302 6ms   # 10 503 len=592 5ms
 * # 3 302  6ms   # 7 503 592   # 11 503 len=592 4ms
 * # 4 302  6ms   # 8 503 592   # 12 503 len=592 3ms
 * ```
 *
 * —— 约 3 秒内超过 8 个请求就开始 503，而且是**几毫秒就回**（不是真超时）。
 * 这个特征很坑：它看起来像"学校系统挂了"，但其实是我们自己打太快，
 * 1 秒后自动恢复。上游项目为此给 aa 配了「串行 + 400ms 起始间隔 + 503 退避重试」，
 * 本项目一直没做，症状是**偶发、无规律的「教务系统暂时不可用」**，
 * 而用户重试一次往往就好了 —— 正是最难被当成 bug 的那一类。
 *
 * ## 策略来源
 *
 * 与上游逐条对齐（`defaultHostRequestPolicy`）：
 *   · `aa.bjtu.edu.cn`            串行、起始间隔 400ms、GET 的 503 按 1s/2s/4s 退避重试；
 *   · `cas` / `sso`               串行（登录跳转是有状态的，并发会互相踢掉会话）；
 *   · 其它处女座（mis / bksy …）  不额外限制（沿用各模块自己的并发控制）。
 *
 * 只有**串行**这一档需要真正的并发限制；`maxConcurrent > 1` 时闸门等价于放行，
 * 这里仍然保留字段，是为了让"以后想收紧只需改一行策略"。
 *
 * ## 为什么按 host 而不是按模块
 *
 * 限流是**服务端按出口 IP** 施加的，与我们是哪个模块发起的无关：课表、成绩、
 * 教室占用、实验转课表可能在同一秒各打一次 aa，模块内部的串行管不到彼此。
 */

/** 单主机策略 */
export interface HostPolicy {
  /** 同时最多几个在途请求 */
  maxConcurrent: number
  /** 两次请求**起始**之间至少间隔多久（毫秒）；0 = 不限制 */
  minStartIntervalMs: number
  /** 收到 503 后的重试间隔（仅幂等 GET）；空数组 = 不重试 */
  throttleRetryDelaysMs: readonly number[]
}

/** aa 的限流窗口实测值：约 3 秒 8 个请求 */
export const AA_HOST = 'aa.bjtu.edu.cn'

export function policyForHost(host: string): HostPolicy {
  const h = (host ?? '').trim().toLowerCase()
  if (h === AA_HOST) {
    return { maxConcurrent: 1, minStartIntervalMs: 400, throttleRetryDelaysMs: [1000, 2000, 4000] }
  }
  /* CAS / SSO 的每次跳转都在改服务端会话状态，并发会互相把对方踢下线 */
  if (h === 'cas.bjtu.edu.cn' || h === 'sso.bjtu.edu.cn') {
    return { maxConcurrent: 1, minStartIntervalMs: 0, throttleRetryDelaysMs: [] }
  }
  return { maxConcurrent: 0, minStartIntervalMs: 0, throttleRetryDelaysMs: [] }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 一个主机的闸门：信号量 + 起始间隔 + 503 退避。
 *
 * 每个 host 一个实例（见下面的 `gateFor`），进程内共享 —— 这正是"模块各自串行
 * 管不住彼此"的解法。
 */
export class HostGate {
  private active = 0
  private readonly waiting: Array<() => void> = []
  private lastStartAt = 0
  /** 串行化「取许可 + 记起始时间」这一段，避免两个请求同时看到旧值 */
  private spacing: Promise<void> = Promise.resolve()

  constructor(private readonly policy: HostPolicy) {}

  /** 是否需要拦截（maxConcurrent === 0 表示该 host 不限流） */
  get enabled(): boolean {
    return this.policy.maxConcurrent > 0
  }

  private async acquire(): Promise<void> {
    if (this.active < this.policy.maxConcurrent) {
      this.active++
      return
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve))
    this.active++
  }

  private release(): void {
    this.active--
    const next = this.waiting.shift()
    if (next) next()
  }

  /**
   * 跑一次请求。`fn` 会被调用 1~N 次（503 退避重试时多次），
   * 所以它必须是**可重复执行且无副作用**的（GET）。
   */
  async run<T>(execute: () => Promise<{ status: number; value: T }>, retryable: boolean): Promise<T> {
    if (!this.enabled) {
      const first = await execute()
      if (!retryable || this.policy.throttleRetryDelaysMs.length === 0) return first.value
      let current = first
      for (const backoff of this.policy.throttleRetryDelaysMs) {
        if (current.status !== 503) break
        await sleep(backoff)
        current = await execute()
      }
      return current.value
    }

    await this.acquire()
    try {
      let result = await this.spaced(execute)
      if (retryable) {
        for (const backoff of this.policy.throttleRetryDelaysMs) {
          if (result.status !== 503) break
          await sleep(backoff)
          result = await this.spaced(execute)
        }
      }
      return result.value
    } finally {
      this.release()
    }
  }

  private async spaced<T>(execute: () => Promise<{ status: number; value: T }>): Promise<{ status: number; value: T }> {
    /* 起始间隔必须真的等：上游是 400ms，而 aa 的窗口是「3 秒 8 个」——
       400ms 恰好把并发压到 2.5 req/s，落在窗口以内。 */
    if (this.policy.minStartIntervalMs > 0) {
      const run = this.spacing.then(async () => {
        const wait = this.lastStartAt + this.policy.minStartIntervalMs - Date.now()
        if (wait > 0) await sleep(wait)
        this.lastStartAt = Date.now()
      })
      /* 串行化但要吞掉异常，避免一次失败把后面所有请求的 spacing 链断掉 */
      this.spacing = run.catch(() => undefined)
      await run
    }
    return execute()
  }
}

const gates = new Map<string, HostGate>()

/** 取（或建）某个 host 的闸门；同一 host 全进程共用一个 */
export function gateFor(host: string): HostGate {
  const key = (host ?? '').trim().toLowerCase()
  let gate = gates.get(key)
  if (!gate) {
    gate = new HostGate(policyForHost(key))
    gates.set(key, gate)
  }
  return gate
}

/** 仅供测试：清空已建闸门，让用例之间互不影响 */
export function resetHostGatesForTest(): void {
  gates.clear()
}
