/**
 * 首页「本周」概览 —— 三个数字 + 一条完成率，代替旧版的三张统计卡 + 独立进度条。
 *
 * 为什么合成一张卡：旧版是 stats-row（三张卡）+ progress-row（一条独立进度条），
 * 两行共占掉首屏近 120px，而它们回答的是同一个问题"这周整体进度如何"。
 * 合成一行数字 + 一条细进度条后，同样的信息量只占 72px 左右。
 *
 * 三个数字的选择有明确分工：
 *   · 待办 = 本周还没做完的（weekPending，按 week.days 统计，含今天的）
 *   · 逾期 = 已经过期的（counts.overdue，跨周累计，欠着的账）
 *   · 完成 = 累计完成率（done / (pending + done)），给一个"这周过得怎么样"的体感
 */
import type { Overview } from '../../types'

interface WeekGlanceProps {
  counts: Overview['counts']
  /** 本周（week.days）里未完成的任务条数 */
  weekPending: number
}

export default function WeekGlance({ counts, weekPending }: WeekGlanceProps) {
  const total = counts.pending + counts.done
  const ratio = total === 0 ? 0 : Math.round((counts.done / total) * 100)

  return (
    <section className="home-section">
      <div className="home-eyebrow">本周</div>
      <div className="card glance-card">
        <div className="glance-nums">
          <div className="glance-item">
            <b>{weekPending}</b>
            <span>待办</span>
          </div>
          <div className={`glance-item${counts.overdue > 0 ? ' danger' : ''}`}>
            <b>{counts.overdue}</b>
            <span>逾期</span>
          </div>
          <div className="glance-item">
            <b>{ratio}%</b>
            <span>完成</span>
          </div>
        </div>
        <div
          className="glance-track"
          role="progressbar"
          aria-valuenow={ratio}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="本周完成进度"
        >
          <div className="glance-fill" style={{ width: `${ratio}%` }} />
        </div>
      </div>
    </section>
  )
}
