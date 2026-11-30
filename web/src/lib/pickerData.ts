/**
 * 自研日期 / 时间选择器的**纯数据层**。
 *
 * 为什么要单独拆一层、而不是把月历算法写在组件里：
 *   月历排布（跨月的首尾空格、周一开头、闰年、月末 31 号）是这次改造里唯一
 *   有真实出错风险的算法，而它完全是纯函数。抽出来后可以进 `npm run test:units`
 *   逐条断言（2026-11-09 加的就是 scripts/test-units.mts 里那组 picker 用例），
 *   组件本身只剩渲染与事件，改样式不会碰到日期算错的可能。
 *
 * 为什么不用 `<input type="date">` / `type="time"`：
 *   这个 App 主要跑在自家 Android WebView 壳里，原生 date/time 控件点一下会
 *   弹**系统**选择器：样式与 App 完全无关、深色主题对不上、部分机型还是
 *   那个难用的滚轮 + 需要点两三次「确定」。用户要的是"像 App 自己的一部分"。
 *   自研后还有个隐性收益：日期/时间与「今天/明天/23:59」这些快捷项能在同一屏里，
 *   点两下就选定，比系统控件少几次弹层往返。
 */
import { addDays, parseISODate, startOfWeek, toISODate, weekdayCN } from './date'

/** 月历一行 7 天，固定 6 行 —— 行数固定后切换月份时面板高度不会跳，手指不会点错位 */
export const WEEKS_IN_GRID = 6

/** 周一开头（与课表、`startOfWeek`、`WEEKDAY_CN` 全站口径一致） */
export const WEEKDAY_HEAD = ['一', '二', '三', '四', '五', '六', '日']

export interface DayCell {
  /** YYYY-MM-DD */
  iso: string
  /** 几号 */
  day: number
  /** 是否属于当前展示的月份（false = 上/下月的补位格，视觉上淡出且不可选） */
  inMonth: boolean
  /** 1=周一 … 7=周日 */
  weekday: number
}

/**
 * 某年某月的 6×7 月历格。
 * @param year  四位年份
 * @param month 1-12（**不是** JS 的 0-11：调用方从 `YYYY-MM-DD` 拆出来的就是 1-12，
 *              在边界上转换两次是这类日期 bug 的常见来源，所以这里直接收 1-12）
 */
export function monthGrid(year: number, month: number): DayCell[] {
  const first = new Date(year, month - 1, 1)
  const gridStart = startOfWeek(first)
  const cells: DayCell[] = []
  for (let i = 0; i < WEEKS_IN_GRID * 7; i++) {
    const d = addDays(gridStart, i)
    cells.push({
      iso: toISODate(d),
      day: d.getDate(),
      /* 用「年月都相等」判同月，而不是比日期字符串前缀：
         跨年时 `2026-12` 与 `2027-01` 前缀本就不同，比字符串也能过，但显式比数值更好读 */
      inMonth: d.getFullYear() === year && d.getMonth() === month - 1,
      weekday: ((d.getDay() + 6) % 7) + 1
    })
  }
  return cells
}

export interface QuickDate {
  iso: string
  label: string
  /** 副标题（`周三` 这种），让用户不必自己去数日历格 */
  hint: string
}

/**
 * 日期快捷项：今天 / 明天 / 后天 / 本周日 / 下周一。
 *
 * 为什么是这几项：DDL 的截止日绝大多数落在一周内，而这五项恰好覆盖
 * 「今天要交」「明天要交」「周末前」「下周一上课交」四种真实场景。
 * 按 iso 去重 —— 今天如果是周日，「今天」和「本周日」是同一天，
 * 重复出现两个一样的按钮只会让人怀疑哪个才是对的。
 */
export function quickDates(todayISO: string): QuickDate[] {
  const today = parseISODate(todayISO)
  const candidates: { iso: string; label: string }[] = [
    { iso: toISODate(today), label: '今天' },
    { iso: toISODate(addDays(today, 1)), label: '明天' },
    { iso: toISODate(addDays(today, 2)), label: '后天' },
    { iso: toISODate(addDays(startOfWeek(today), 6)), label: '本周日' },
    { iso: toISODate(addDays(startOfWeek(today), 7)), label: '下周一' }
  ]
  const seen = new Set<string>()
  const out: QuickDate[] = []
  for (const c of candidates) {
    if (seen.has(c.iso)) continue
    seen.add(c.iso)
    const d = parseISODate(c.iso)
    out.push({ ...c, hint: weekdayCN(((d.getDay() + 6) % 7) + 1) })
  }
  return out
}

/* ---------------- 时间 ---------------- */

export interface TimeParts {
  h: number
  m: number
}

/** `HH:mm` → {h,m}；空串/非法 → null（调用方决定回退，比如用 23:59 起步） */
export function parseTimeValue(v: string | null | undefined): TimeParts | null {
  if (!v) return null
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (!Number.isInteger(h) || h < 0 || h > 23) return null
  if (!Number.isInteger(min) || min < 0 || min > 59) return null
  return { h, m: min }
}

/** {h,m} → `HH:mm`（补零；服务端 server/src/date.ts 的 isValidTime 就是这个形状） */
export function formatTimeValue(h: number, m: number): string {
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/**
 * 分钟候选：5 分钟一档 + 59。
 *
 * 为什么不是 60 档：一屏塞 60 个格子在手机上每个只有 20px 宽，必然点错；
 * 5 分钟档已经覆盖「几点几分交」的全部真实精度需求。
 * 为什么单独补一个 59：新建 DDL 的默认截止时间是 `23:59`（见 TaskForm），
 * 而 59 不是 5 的倍数 —— 不补进去，默认值打开面板时没有任何一个分钟格是选中态，
 * 用户会以为"当前时间没被读出来"。
 * 为什么还要收 `current`：库里的历史时间可能是 17:37 这种任意分钟，
 * 面板必须能把当前值渲染成选中态，否则一打开就"看不到自己现在选的是几点"，
 * 用户随手一点就会把它改掉。
 */
export function minuteOptions(current?: number | null): number[] {
  const base: number[] = []
  for (let m = 0; m <= 55; m += 5) base.push(m)
  base.push(59)
  if (current != null && !base.includes(current)) {
    base.push(current)
    base.sort((a, b) => a - b)
  }
  return base
}

/** 小时快捷项：上课/交作业最常撞的时间点 */
export const QUICK_TIMES: { value: string; label: string }[] = [
  { value: '08:00', label: '上午 8:00' },
  { value: '12:00', label: '中午 12:00' },
  { value: '18:00', label: '傍晚 18:00' },
  { value: '23:59', label: '当天结束 23:59' }
]
