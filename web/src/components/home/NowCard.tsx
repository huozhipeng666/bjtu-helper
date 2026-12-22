/**
 * 首页「此刻」卡 —— 只回答一个问题：我现在应该在哪 / 还有多久。
 *
 * 状态机按优先级从上到下匹配，命中即停（顺序不能调换）：
 *   1. 正在上      start <= now < end
 *   2. 下一节      今天还有 start > now 的课
 *   3. 下一个教学日 今天没课了，但本周后面还有课
 *   4. 本周无课    放假周 / 已结课 / 开学前（按 weekState 出文案）
 *   5. 空课表      一节课都没有 → 给导入入口
 *
 * 为什么 1 必须排在 2 前面：用 startTime > now 找「下一节」会把正在上的课排除掉，
 * 于是上课期间首屏显示的是下一节课 —— 那条「正在上 · 还剩 32 分钟」永远走不到。
 * 这个 bug 在本项目的旧版首页里真实存在过（审查 B-M7）。
 */
import { useMemo } from 'react'
import type { Course, WeekData, WeekCourse } from '../../types'
import { daysBetween, parseISODate, toISODate, weekdayCN } from '../../lib/date'
import { periodLabel } from '../../lib/agenda'
import { startFocusFrom } from '../../lib/focusTimer'
import { IconBolt, IconClock, IconDownload, IconMapPin } from '../../icons'

interface NowCardProps {
  week: WeekData
  now: Date
  /** 本周是否有任何课程（含"本学期有课但本周不上"的离散周课程） */
  hasAnyCourse: boolean
  /** 点课程：打开课程编辑（与课表页同一条路径） */
  onOpenCourse?: (course: Course) => void
  onGotoSchedule: () => void
  onImportCourses: () => void
}

type NowState =
  | { mode: 'ongoing' | 'next'; course: WeekCourse; start: Date; end: Date; dayLabel: string }
  | { mode: 'laterDay'; course: WeekCourse; start: Date; end: Date; dayLabel: string }
  | { mode: 'noCourseThisWeek' }
  | { mode: 'empty' }

function dt(dateISO: string, hm: string): Date {
  const d = parseISODate(dateISO)
  const [h, m] = hm.split(':').map(Number)
  d.setHours(h || 0, m || 0, 0, 0)
  return d
}

export default function NowCard({ week, now, hasAnyCourse, onOpenCourse, onGotoSchedule, onImportCourses }: NowCardProps) {
  const state = useMemo<NowState>(() => {
    const nowMs = now.getTime()
    const all: { c: WeekCourse; start: Date; end: Date; isToday: boolean; date: string; weekday: number }[] = []
    for (const d of week.days) {
      for (const c of d.courses) {
        all.push({
          c,
          start: dt(d.date, c.startTime),
          end: dt(d.date, c.endTime),
          isToday: d.isToday,
          date: d.date,
          weekday: d.weekday
        })
      }
    }
    /* week.days 本身已按日期升序、每天的课也已按节次排好，这里不再排序 ——
       排序是 agenda.ts 的职责，此刻卡只需要"下一个"。 */

    /* ① 正在上：start <= now < end */
    const ongoing = all.find((x) => x.start.getTime() <= nowMs && nowMs < x.end.getTime())
    if (ongoing) {
      return {
        mode: 'ongoing',
        course: ongoing.c,
        start: ongoing.start,
        end: ongoing.end,
        dayLabel: dayPhrase(ongoing.isToday, ongoing.date, ongoing.weekday, now)
      }
    }

    /* ② 今天还有课：今天 + start > now（"今天"用服务端给的 isToday，不用 week.date 推算） */
    const nextToday = all.find((x) => x.isToday && x.start.getTime() > nowMs)
    if (nextToday) {
      return {
        mode: 'next',
        course: nextToday.c,
        start: nextToday.start,
        end: nextToday.end,
        dayLabel: '今天'
      }
    }

    /* ③ 本周后面的教学日 */
    const later = all.find((x) => x.start.getTime() > nowMs)
    if (later) {
      return {
        mode: 'laterDay',
        course: later.c,
        start: later.start,
        end: later.end,
        dayLabel: dayPhrase(false, later.date, later.weekday, now)
      }
    }

    return hasAnyCourse ? { mode: 'noCourseThisWeek' } : { mode: 'empty' }
  }, [week, now, hasAnyCourse])

  if (state.mode === 'empty') {
    return (
      <section className="home-section">
        <div className="home-eyebrow">此刻</div>
        <div className="card now-card">
          <div className="now-title">还没有课表</div>
          <p className="now-hint">导入后这里会显示正在上的课、剩余时间与下一节课。</p>
          <div className="now-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={onImportCourses}>
              <IconDownload size={15} />
              一键导入课表
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onGotoSchedule}>
              去课表页
            </button>
          </div>
        </div>
      </section>
    )
  }

  if (state.mode === 'noCourseThisWeek') {
    const text =
      week.weekState === 'holiday'
        ? '本周放假，没有课程安排'
        : week.weekState === 'before'
          ? '还没开学，课表按第 1 周预览'
          : week.weekState === 'after'
            ? `本学期已结课（共 ${week.semester.totalWeeks} 周）`
            : '本周没有更多课程了'
    return (
      <section className="home-section">
        <div className="home-eyebrow">此刻</div>
        <div className="card now-card">
          <div className="now-title">{text}</div>
          <p className="now-hint">课表页可以查看整周安排，或切换到其他周次。</p>
        </div>
      </section>
    )
  }

  const ongoing = state.mode === 'ongoing'
  const remainMin = Math.max(0, Math.ceil((state.end.getTime() - now.getTime()) / 60_000))
  const startInMin = Math.max(0, Math.ceil((state.start.getTime() - now.getTime()) / 60_000))
  const pct = ongoing
    ? Math.min(100, Math.max(0, ((now.getTime() - state.start.getTime()) / (state.end.getTime() - state.start.getTime())) * 100))
    : 0

  return (
    <section className="home-section">
      <div className="home-eyebrow">此刻</div>
      {/* 结构说明（2026-12-09 改）：卡片本身是容器 div，里面 .now-main 才是
          「看这门课」的按钮。为什么不能继续让整张卡是 <button>：
          专注入口要落在卡片内部（挂在卡片外会像一块飘出来的标签），
          而 HTML 不允许 <button> 嵌套 <button>。 */}
      <div className={`card now-card now-${state.mode}`}>
        <button
          type="button"
          className="now-main"
          onClick={() => onOpenCourse?.(state.course)}
          aria-label={`${ongoing ? '正在上' : '下一节'}：${state.course.name}`}
        >
          <div className="now-head">
            <span className="now-tag">
              <span className="now-dot" style={{ background: state.course.color }} />
              {ongoing ? '正在上' : state.mode === 'next' ? '下一节' : `${state.dayLabel}第一节`}
            </span>
            <span className="now-when">
              {state.course.startTime}-{state.course.endTime}
            </span>
          </div>
          <div className="now-title">{state.course.name}</div>
          <div className="now-meta">
            {/* 右上角已经写了起止时间，这里不再重复一遍 —— 只留"第几节"（课表页的语言）
                与地点。同一个时间在一个区块里出现两次，是旧版首页被诟病的毛病之一。 */}
            <span>
              <IconClock size={14} />
              {periodLabel(state.course)}
            </span>
            {state.course.location && (
              <span>
                <IconMapPin size={14} />
                {state.course.location}
              </span>
            )}
          </div>

          {ongoing ? (
            <>
              <div className="now-count">
                还剩 <b>{remainMin}</b> 分钟
              </div>
              <div className="now-progress" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="本节课进度">
                <div className="now-progress-fill" style={{ width: `${pct}%` }} />
              </div>
            </>
          ) : (
            <div className="now-count">
              {state.mode === 'next' ? (
                startInMin >= 60 ? (
                  <>还有 <b>{Math.floor(startInMin / 60)}</b> 小时 <b>{startInMin % 60}</b> 分</>
                ) : (
                  <>还有 <b>{startInMin}</b> 分钟</>
                )
              ) : (
                <>还有 <b>{daysBetween(toISODate(now), toISODate(state.start))}</b> 天 · {state.dayLabel}</>
              )}
            </div>
          )}
        </button>

        {/* 卡片内的次要操作区：细分隔线 + 右对齐的文字按钮，视觉上属于这张卡 */}
        <div className="now-focus-row">
          <button
            type="button"
            className="now-focus-btn"
            title="打开专注计时，以这节课为标题"
            onClick={() =>
              startFocusFrom({ sourceType: 'course', sourceId: state.course.id, label: state.course.name })
            }
          >
            <IconBolt size={13} />
            为这节课专注
          </button>
        </div>
      </div>
    </section>
  )
}

/** 「今天 / 明天 / 周三」—— 用于"今天没课了"之后指路 */
function dayPhrase(isToday: boolean, date: string, weekday: number, now: Date): string {
  if (isToday) return '今天'
  const diff = daysBetween(toISODate(now), date)
  if (diff === 1) return '明天'
  return weekdayCN(weekday)
}
