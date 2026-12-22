/**
 * 考试壁纸（第一批·功能 A）—— 零依赖 Canvas 绘制，与 shareImage.ts 并列。
 *
 * 为什么固定 1170×2532：
 *   这是常见手机壁纸比例。用 devicePixelRatio 会让不同设备导出尺寸不一致，
 *   用户没法预期"这张图能不能直接设成壁纸"。固定像素是可预期的产物。
 *
 * ⚠️ 倒计时**不许在这里自己算**：全部走 examWindow.ts 的 buildExamTimeline /
 *   countdownOf。那边已经处理了"教务只给开始时间、没给结束时间"、"非法日期"
 *   等真实数据坑。这里另算一份，壁纸与首页就会显示两个不同的数字。
 *
 * ⚠️ 座位号默认关闭：座位 + 考场 + 姓名是可定位到个人的信息，而壁纸天然
 *   会被发到社交平台。开关由调用方传给 opts.showSeat，且打开前要有二次确认。
 */
import type { Exam } from '../types'
import { buildExamTimeline, countdownOf } from './examWindow'
import { roundRect, wrapText, canvasToDataUrl } from './shareImage'
import { weekdayCN } from './date'

/** 壁纸宽高（像素，不随设备 DPR 变化） */
export const WALLPAPER_W = 1170
export const WALLPAPER_H = 2532

const PAD = 76
const FONT = '-apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif'

export interface ExamWallpaperOptions {
  /** 是否显示座位号，默认 false */
  showSeat: boolean
  /** 是否显示考场，默认 true */
  showLocation: boolean
  /** 是否在图上写倒计时，默认 true */
  showCountdown: boolean
  /** 壁纸是对外产物，默认 light */
  theme: 'light' | 'dark'
  /** 指定画哪一场考试；不传则取最近一场未结束的考试 */
  examId?: number
}

const DEFAULT_OPTIONS: ExamWallpaperOptions = {
  showSeat: false,
  showLocation: true,
  showCountdown: true,
  theme: 'light'
}

interface Palette {
  bg: string
  ink: string
  ink2: string
  card: string
  line: string
  accent: string
  accentSoft: string
}

function paletteOf(theme: 'light' | 'dark'): Palette {
  if (theme === 'dark') {
    return {
      bg: '#161b22',
      ink: '#f0f3f7',
      ink2: '#a9b4c2',
      card: '#222a35',
      line: '#35404e',
      accent: '#5ee0b0',
      accentSoft: 'rgba(94,224,176,0.14)'
    }
  }
  return {
    bg: '#ffffff',
    ink: '#17202b',
    ink2: '#5c6875',
    card: '#f4f7fa',
    line: '#e3e9f0',
    accent: '#0f9d76',
    accentSoft: 'rgba(15,157,118,0.10)'
  }
}

/**
 * 倒计时文案（纯函数，供单测与壁纸共用同一口径）。
 * 返回 null 表示没有可用考试——壁纸会画占位图，不能显示 NaN。
 */
export function examCountdownLabel(exams: Exam[], now: Date, examId?: number): string | null {
  const timeline = buildExamTimeline(exams, now)
  const item = examId === undefined ? timeline[0] : timeline.find((x) => x.exam.id === examId)
  return item ? countdownOf(item, now).label : null
}

/** 画出壁纸 canvas；Canvas 不可用时返回 null，由调用方提示 */
export function drawExamWallpaper(
  exams: Exam[],
  now: Date,
  opts: Partial<ExamWallpaperOptions> = {}
): HTMLCanvasElement | null {
  const o: ExamWallpaperOptions = { ...DEFAULT_OPTIONS, ...opts }
  const p = paletteOf(o.theme)

  const canvas = document.createElement('canvas')
  canvas.width = WALLPAPER_W
  canvas.height = WALLPAPER_H
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  ctx.fillStyle = p.bg
  ctx.fillRect(0, 0, WALLPAPER_W, WALLPAPER_H)
  ctx.textBaseline = 'alphabetic'

  const timeline = buildExamTimeline(exams, now)
  const item = o.examId === undefined ? timeline[0] : timeline.find((x) => x.exam.id === o.examId)
  const exam = item?.exam

  // 顶部装饰条
  ctx.fillStyle = p.accent
  roundRect(ctx, PAD, 150, 96, 10, 5)
  ctx.fill()

  ctx.fillStyle = p.ink2
  ctx.font = `500 34px ${FONT}`
  ctx.fillText('考试冲刺', PAD, 232)

  if (!exam || !item) {
    // 没有可用考试：画占位图，而不是空白/NaN
    ctx.fillStyle = p.ink
    ctx.font = `700 72px ${FONT}`
    ctx.fillText('暂无待考科目', PAD, 370)
    ctx.fillStyle = p.ink2
    ctx.font = `400 32px ${FONT}`
    ctx.fillText('教务公布考试安排后再来生成', PAD, 430)
    ctx.fillStyle = p.ink2
    ctx.font = `400 26px ${FONT}`
    ctx.fillText('bjtu-helper', PAD, WALLPAPER_H - 110)
    return canvas
  }

  // 课程名（最多两行，超出省略）
  ctx.fillStyle = p.ink
  ctx.font = `800 88px ${FONT}`
  let ty = 390
  for (const line of wrapText(ctx, exam.courseName || '未命名考试', WALLPAPER_W - PAD * 2, 2)) {
    ctx.fillText(line, PAD, ty)
    ty += 106
  }

  // 倒计时 chip
  if (o.showCountdown) {
    const label = countdownOf(item, now).label
    ctx.font = `700 38px ${FONT}`
    const chipW = Math.min(WALLPAPER_W - PAD * 2, ctx.measureText(label).width + 64)
    ctx.fillStyle = p.accentSoft
    roundRect(ctx, PAD, ty + 10, chipW, 76, 38)
    ctx.fill()
    ctx.fillStyle = p.accent
    ctx.fillText(label, PAD + 32, ty + 58)
    ty += 120
  }

  // 信息卡
  const cardY = Math.max(ty + 30, 760)
  const cardH = o.showSeat ? 560 : 430
  ctx.fillStyle = p.card
  roundRect(ctx, PAD, cardY, WALLPAPER_W - PAD * 2, cardH, 28)
  ctx.fill()

  let y = cardY + 92
  const labelX = PAD + 46
  const valueX = PAD + 250

  const put = (label: string, value: string) => {
    ctx.fillStyle = p.ink2
    ctx.font = `400 34px ${FONT}`
    ctx.fillText(label, labelX, y)
    ctx.fillStyle = p.ink
    ctx.font = `600 38px ${FONT}`
    for (const [i, line] of wrapText(ctx, value, WALLPAPER_W - PAD * 2 - 300, 2).entries()) {
      ctx.fillText(line, valueX, y + i * 48)
    }
    y += 96
  }

  const dateLabel = `${exam.examDate} (${weekdayCN(item.startDt.getDay() === 0 ? 7 : item.startDt.getDay())})`
  put('日期', dateLabel)

  if (exam.startTime?.includes(':')) {
    put('时间', item.endEstimated ? `${exam.startTime} 开考 · 结束时间待定` : `${exam.startTime} – ${exam.endTime}`)
  } else {
    put('时间', '时间待定')
  }

  if (o.showLocation && exam.location) put('考场', exam.location)
  if (o.showSeat) put('座位', exam.seat ? `${exam.seat} 号` : '教务未公布')

  // 页脚水印（对外产物，标明来源）
  ctx.fillStyle = p.ink2
  ctx.font = `400 26px ${FONT}`
  ctx.fillText('bjtu-helper · 数据来自教务同步，请以学校通知为准', PAD, WALLPAPER_H - 110)

  return canvas
}

/** canvas → dataURL（预览专用，长按保存需要 data URL） */
export function buildExamWallpaper(
  exams: Exam[],
  now: Date,
  opts: Partial<ExamWallpaperOptions> = {}
): string {
  const canvas = drawExamWallpaper(exams, now, opts)
  return canvas ? canvasToDataUrl(canvas) : ''
}

/**
 * 预览 dataURL → Blob。
 *
 * ⚠️ 保存必须走这条，不要重新调 drawExamWallpaper() 重画：重画时 now 变了、
 * 考试列表可能刚刷新过，用户看到的是 A 图、存下来的是 B 图。
 * 预览就是用户确认过的那张图，保存的必须是同一份像素。
 */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) throw new Error('图片数据非法')
  const meta = dataUrl.slice(0, comma)
  const base64 = dataUrl.slice(comma + 1)
  if (!/^data:image\/[\w+-]+;base64$/.test(meta)) throw new Error('图片格式不支持')
  const bin = atob(base64)
  const buf = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i)
  return new Blob([buf], { type: meta.slice(5, -7) })
}
