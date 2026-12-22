import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Course, CourseEvaluationsResponse, Grade, Settings, SkinMode, Task, ThemeMode, User } from './types'
import {
  clearToken, getSettings, logout, markOnboarded, me, setToken, getUnreadMessageCount,
  ensureGuestSession, getGuestPending, claimGuest, getHome, getTasks,
  getLocalSessionScope, rotateLocalSessionScope, type GuestDataCounts, type GuestClaimMode
} from './api'
import AuthView from './pages/AuthView'
import HomeView from './pages/HomeView'
import ErrorBoundary from './components/ErrorBoundary'
import Modal from './components/Modal'
import BootShell from './components/BootShell'
import { useRecognizer } from './lib/recognizer'
import NavBar from './components/NavBar'
/* 骨架屏只有两百来字节，且首页本来就要用 HomeSkeleton；用它给懒加载的 tab 做
   fallback，比复用空块 .page-loading 好得多 —— 切 tab 时先看到形状再看到内容，
   不会有"点了没反应"的空窗。 */
import { ScheduleSkeleton, TaskListSkeleton, HomeSkeleton } from './components/Skeleton'
import { useBackStep, armRootBackGuard, useEdgeSwipeBack, consumeInternalPop } from './lib/back'
import { applyAccent, applySkin, applyGlassCapability, storeAccent, storeSkin, applyTheme, storeTheme, watchSystemTheme, readStoredTheme, readStoredSkin, DEFAULT_ACCENT } from './lib/theme'
import { mountGlassRefract } from './lib/glassRefract'
import { initialOf } from './lib/avatar'
import { IconGrid, IconHome, IconList, IconSchedule } from './icons'
import { useOnlineStatus, useOfflineCapable, onServiceWorkerUpdate } from './lib/pwa'
import { BOOT_REASSURANCE, bootFailureMessage, decideBootFailure, statusOf, withTransientRetry } from './lib/authRecovery'
import { findEntry } from './lib/appRegistry'
import { hasWidgetBridge, pushWidgetSnapshot } from './lib/widgetBridge'
import { createNotifySyncScheduler } from './lib/notifySync'
import { cancelAllNotifications, hasNotifyBridge } from './lib/notifyBridge'
import { createCalendarSyncScheduler } from './lib/calendarSync'
import { hasNativeCalendarBridge } from './lib/calendarBridge'
import { readUserSnapshot, writeUserSnapshot, clearUserSnapshot, pruneUserSnapshots } from './lib/userCache'
import { purgeApiCaches } from './lib/privacyCache'
/* 会话作用域同步（评审 S-01/S-05）：SW 的离线缓存按身份分桶，桶键只能由页面告知。 */
import { syncSwScope } from './lib/swScope'
/* 滚动期摘 backdrop-filter 的标记（评审 A-02），CSS 侧由 styles.css 消费。 */
import { useScrollFlag } from './lib/viewport'
/* 软键盘遮挡量写进 CSS 变量 --kb-inset（评审 U-02）。 */
import { useKeyboardInset } from './lib/useKeyboardInset'
/* 账号信息自动更新：冷启动后台触发 + 陈旧提示 + 本次更新报告。规则全在服务端，这里只调度。 */
import StaleNoticeBar from './components/StaleNoticeBar'
import UpdateReportBar from './components/UpdateReportBar'
import ReleaseNoticeBar from './components/ReleaseNoticeBar'
import { hasSeenReleaseNotice, markReleaseNoticeSeen } from './lib/releaseNotice'
import type { CourseDetailSubject } from './lib/evalHelpers'
import SyncStatusButton from './components/SyncStatusButton'
import { startDeviceRelay } from './lib/deviceRelay'
import {
  clearWarmSnapshots, getAutoRefreshReport, getAutoRefreshState, getWarmSnapshots,
  markAutoRefreshReportRead, readAutoRefreshPref, readStaleDismissed,
  runAutoRefresh, stashWarmSnapshots, writeStaleDismissed,
  type AutoRefreshReport, type AutoRefreshStateResponse, type AutoRefreshRunResult
} from './lib/autoRefresh'

/* ---------------- 低频页面按需加载 ----------------
 *
 * 这几个页面的源码合计约占 web/src 的 40%（实测 321KB / 795KB），但绝大多数用户
 * 一周都不会打开一次：管理后台只有管理员用，情侣课表/空闲课表是"一学期几次"，
 * 应用目录里的 6 个工具各自低频。此前它们全部被打进首屏那唯一的 chunk（461KB），
 * 每个访客都要下载、解析、执行一遍。
 *
 * 拆成动态 import 后，它们在真正打开时才拉。Vite 会自动给它们各自切出独立 chunk
 * （文件名带 hash，可长缓存）。注意这些组件都有 default export，`lazy` 才能直接用。 */
const AdminView = lazy(() => import('./pages/AdminView'))
const SettingsView = lazy(() => import('./pages/SettingsView'))
const ShareView = lazy(() => import('./pages/ShareView'))
const CoupleView = lazy(() => import('./pages/CoupleView'))
const AppEntryHost = lazy(() => import('./components/AppEntryHost'))
const PhotoReviewModal = lazy(() => import('./components/PhotoReviewModal'))

/* ---------------- 首屏只留「首页」，其余三个常驻 tab 也按需加载 ----------------
 *
 * 为什么连底栏 tab 也要拆：底栏 4 个 tab 只是"入口常驻"，不代表"代码必须常驻"。
 * 实测（esbuild metafile）首屏 chunk 里 ScheduleView 13.7KB、DDLView 8.5KB、
 * ProfileView 18.3KB 的压缩前代码，加上它们专属的依赖（WeekGrid / MonthView /
 * CourseMisImport / ExamMisImport / FeedbackForm / MessageCenter …）合计约 90KB。
 * 而启动后**只会渲染其中一个 tab**，另外三个是纯下载 + 解析 + 执行开销。
 * 「应用」目录同样拆出来（AppsView 是纯静态目录，但带着 16 个磁贴图标与搜索逻辑）。
 *
 * ⚠️ 代价是切 tab 时会有一次几百毫秒的 chunk 拉取。因此配合两件事缓解：
 *   1. `idlePrefetch()` —— 首屏画完后在浏览器空闲时把这些 chunk 预热进 HTTP 缓存，
 *      用户真去点时是从缓存里读，几乎无感（见下方 useEffect）。
 *   2. 每个 tab 都有骨架屏 fallback，不会出现空白页。
 * 语义上这仍是 SPA 的懒路由，只是把"必须等"换成了"先看见、后填充"。 */
const ScheduleView = lazy(() => import('./pages/ScheduleView'))
const DDLView = lazy(() => import('./pages/DDLView'))
const AppsView = lazy(() => import('./pages/AppsView'))
/* 个人中心：本轮从"底栏 tab"降级为"应用页之上的覆盖层"，但**仍然按需加载** ——
   绝大多数会话从头到尾都不会打开它，没有理由让它进首屏 chunk。 */
const ProfileView = lazy(() => import('./pages/ProfileView'))

/* 浮层与表单：全部只在用户触发时才需要，没有理由进首屏。
 * CourseForm 7.9KB / TaskForm 5.5KB / CoursePhotoImport 4.4KB / LoginSheet(含 AuthForm)
 * 9KB+ / OnboardingGuide 2.5KB —— 合计约 30KB，而首屏一次都用不到。
 * LoginSheet 尤其值得拆：它带着整块 AuthForm（登录/注册/学号登录/验证码）。 */
const CourseForm = lazy(() => import('./components/CourseForm'))
const TaskForm = lazy(() => import('./components/TaskForm'))
const CoursePhotoImport = lazy(() => import('./components/CoursePhotoImport'))
const CourseMisImport = lazy(() => import('./components/CourseMisImport'))
const LoginSheet = lazy(() => import('./components/LoginSheet'))
const OnboardingGuide = lazy(() => import('./components/OnboardingGuide'))
const RecogFab = lazy(() => import('./components/RecogFab'))
const CourseDetailModal = lazy(() => import('./components/CourseDetailModal'))
const EvaluationModal = lazy(() => import('./components/EvaluationModal'))
const TeacherReviewsModal = lazy(() => import('./components/TeacherReviewsModal'))

/**
 * 空闲时预热 chunk：首屏画完后，在浏览器空闲里把上面这些动态 import 提前拉下来。
 *
 * 为什么必须等 idle 而不是紧跟首屏：这些 chunk 会和白屏无关，但会**抢带宽**。
 * 4G 下单条连接的有效吞吐有限，首屏还没落定时就并发拉 90KB，等于把 LCP 往后推。
 * requestIdleCallback 的 timeout 兜底保证最迟 2.5s 内一定开始 —— 即使用户在
 * 完全空闲前就点了 tab，那次 import 也是幂等的（同一个 promise，不会重复下载）。
 */
function idlePrefetch(tasks: (() => Promise<unknown>)[]) {
  const run = () => {
    for (const t of tasks) void t().catch(() => {})
  }
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number })
    .requestIdleCallback
  if (typeof ric === 'function') ric(run, { timeout: 2500 })
  else setTimeout(run, 1200)
}

/** 懒加载 chunk 的占位：不做骨架屏，只留一个与内容区同色的空块，避免闪烁 */
function PageFallback() {
  return <div className="page-loading" aria-busy="true" />
}

/**
 * 每个页面外面的一层「隔离带」：ErrorBoundary + Suspense。
 *
 * 为什么要按页面隔离：整页只有一个边界时，任何一个页面的渲染异常都会让**整个应用**
 * 变成错误页（底栏也没了，用户连切走都做不到）。按页隔离后，坏的是"这一页"，
 * 底栏还能用、可以切到别的 tab —— 这对"某条脏数据导致某页必崩"的场景是决定性的。
 * `key` 由调用方给（各分支已经有稳定的 key），保证切页时边界自动复位。
 *
 * `fallback` 默认是空块；三个常驻 tab 现在都是懒加载的，切过去要等一次 chunk
 * 下载，空白几百毫秒会被当成"点了没反应"，所以它们各自传了同构骨架屏。
 */
function Page({ title, children, fallback }: { title?: string; children: React.ReactNode; fallback?: React.ReactNode }) {
  return (
    <ErrorBoundary title={title}>
      <Suspense fallback={fallback ?? <PageFallback />}>{children}</Suspense>
    </ErrorBoundary>
  )
}

/* ---------------- 底栏四个目的地（2026-12-02 UI 改版） ----------------
 *
 * 改版前：本周 / 课表 / DDL / 我的
 * 改版后：首页 / 课表 / DDL / 应用
 *
 * 三个层级被重新划定：
 *   · 底栏  = 每天都要用的四个动作（首页回答"我现在该干什么"）
 *   · 应用  = 低频入口的索引（作业 / 成绩 / 校园卡 / 空闲课表…）
 *   · 个人中心 = 账号事务的**覆盖层**（不再是目的地 tab，与设置页同级）
 *
 * ⚠️ 不保留 `week` 作为内部别名：hash 写 `#/home`、代码里判断 `week` 的
 * 双口径会让下一个改这块的人必然踩坑。旧书签由 parseTabHash 显式迁移。 */
type Tab = 'home' | 'schedule' | 'ddl' | 'apps'

/** 底栏从左到右的顺序。页面切换动画靠它判断"往左切还是往右切"，
 *  必须与 navItems 里的顺序保持一致（两者都只增不减地挂在底栏上）。 */
const TAB_ORDER: Tab[] = ['home', 'schedule', 'ddl', 'apps']

/* ---------------- hash 深度链接（评审 C8 / 功能 F6，2026-10-23） ----------------
 * URL 形态：`#/home` `#/schedule` `#/ddl` `#/apps`、具体应用 `#/apps/<entryId>`、
 * 个人中心覆盖层 `#/profile`。带来的能力：刷新不丢页面、可分享"第 8 周课表"
 * 这类入口、系统返回键/浏览器后退可以回到上一个 tab。
 * 设置/管理/空闲课表/情侣课表这些**一次性全屏层**不进 hash（打开时 hash 落回底层
 * tab）—— 它们是覆盖态不是目的地，塞进 URL 会让分享出去的链接落在层内空白页。
 * 个人中心是例外：它虽然是覆盖层，但旧版曾是 tab（`#/profile` 已被大量收藏），
 * 且"打开账号页"本身是可分享的意图，所以保留该 hash 并映射到 应用页 + 覆盖层。 */
const HASH_TABS: readonly Tab[] = ['home', 'schedule', 'ddl', 'apps']

function parseTabHash(): { tab: Tab; appPage: string | null; profile: boolean } {
  const h = window.location.hash.replace(/^#\/?/, '')
  if (!h) return { tab: 'home', appPage: null, profile: false }
  const [head, sub] = h.split('/')
  /* 旧书签兼容 ①：改版前首页是第 1 个 tab，hash 写的是 `#/week`。
     不映射的话它会落到最后的兜底分支 —— 结果虽然也是 home，但那是"碰巧对"，
     一旦兜底策略变化（比如将来加引导页）就会静默走错。 */
  if (head === 'week') return { tab: 'home', appPage: null, profile: false }
  /* 旧书签兼容 ②：个人中心曾经是 tab，现在降级为应用页之上的覆盖层。
     只映射 hash、不改 URL 形态 —— 用户收藏的链接仍然能直接落到那一屏。 */
  if (head === 'profile') return { tab: 'apps', appPage: null, profile: true }
  if (head === 'apps') {
    /* entryId 需要是注册过的应用，防随机串落进兜底分支 */
    const entry = sub && findEntry(sub) ? sub : null
    return { tab: 'apps', appPage: entry, profile: false }
  }
  if ((HASH_TABS as readonly string[]).includes(head)) {
    return { tab: head as Tab, appPage: null, profile: false }
  }
  return { tab: 'home', appPage: null, profile: false }
}

/**
 * 需要登录才能用的动作。
 *
 * 为什么是这几个：它们要么花**真钱或真额度**，要么**跨账号共享数据** ——
 * 课表导入会登录学校门户（消耗学校侧风控额度、也是撞库放大器），
 * 拍照导入会调用视觉大模型（按次计费），教务导入考试同理；
 * 空闲课表 / 情侣课表则是把课表交给**别人**看，而游客账号 14 天不活跃即被回收，
 * 用它加入群组等于给群主塞进一个随时会消失的成员（服务端 requireRealUser 同样拦）。
 * 其余功能（看课表、加课、记 DDL、改学期设置、反馈）游客都能正常用。
 *
 * ⚠️ 这里只是前端的**引导**：真正的拦截在服务端 requireRealUser（返回 403）。
 * 前端藏按钮挡不住任何人，所以任何"安全"判断都不要只写在这里。
 */
type GuestAction = 'mis' | 'photo' | 'exam' | 'share' | 'couple' | 'eval'

/** 几个动作对应的引导文案：说清"登录能得到什么"，而不是干巴巴一句"请先登录" */
const LOGIN_REASON: Record<GuestAction, string> = {
  mis: '登录后即可用学号一键导入本学期课表，自动读取课名、时间、教室与学分。',
  photo: '登录后即可拍照识别课表截图，自动生成课程。',
  exam: '登录后即可从教务系统抓取本学期考试安排，并一键生成 DDL。',
  share: '登录后即可创建/加入空闲课表群组 —— 共享需要稳定账号，游客身份会被定期回收。',
  couple: '登录后即可绑定情侣课表，两个人的课表会保存在各自账号里。',
  eval: '登录后即可查看全站同学匿名评价，并在教务同步课程中发表评价。'
}

/* ---------------- toast 计时（评审 A-06/U-12）----------------
 *
 * 这三个数必须成组理解，散落成裸数字就会再次被改成"只多留 20ms"：
 *   DWELL  —— 完整可见的停留时间，用户真正读完这句话的窗口；
 *   EXIT   —— 退场动画时长，**必须与 styles.css 里 .toast.leaving 的
 *             `animation: toastOut 0.2s` 对齐**（220 是 200 + 20，给关键帧缓冲）；
 *   SLACK  —— 动画结束后到真正卸载 DOM 之间的余量。
 *
 * ⚠️ 为什么需要 SLACK（原来这里是 2720 − 2500 = 20ms）：setTimeout 只保证
 * "不早于"，低端机/主线程繁忙时回调可能被推迟几十毫秒；余量不足时会出现
 * 「DOM 在动画播到一半时被摘掉」—— 视觉上就是一次可见的跳变，而不是淡出。
 * 80ms 是"几乎不影响下一次 toast 的响应速度、又足够吸收一次长任务"的折中。
 */
const TOAST_DWELL_MS = 2500
const TOAST_EXIT_MS = 220
const TOAST_EXIT_SLACK_MS = 80

/** 迁移结果 → toast 文案 */
function claimToast(r: { courses: number; tasks: number; exams: number }): string {
  const parts: string[] = []
  if (r.courses > 0) parts.push(`${r.courses} 门课程`)
  if (r.tasks > 0) parts.push(`${r.tasks} 条 DDL`)
  if (r.exams > 0) parts.push(`${r.exams} 场考试`)
  return parts.length > 0 ? `已保留未登录期间的${parts.join('、')}` : '登录成功'
}

export default function App() {
  const [user, setUser] = useState<User | null>(null)
  const [booted, setBooted] = useState(false)
  /* 评审 C8：初始 tab / 应用子页 / 个人中心覆盖层从 URL hash 恢复 —— 刷新不再恒落回首页，
     分享 #/apps/mailbox 这类链接能直达。 */
  const [tab, setTab] = useState<Tab>(() => parseTabHash().tab)
  /** 上一次的 tab 在底栏里的序号，用来判断"往左切还是往右切、跳了几格"。
   *  只给页面切换动画挑方向用（见 .anim-content 的 data-nav-dir / --nav-shift），
   *  不参与任何业务逻辑，所以用 ref 而不是 state —— 换 tab 本身已经会触发重渲染。 */
  const prevTabIdxRef = useRef(TAB_ORDER.indexOf(parseTabHash().tab))
  /**
   * 入场动画的方向与位移量，一次算完（两件事都依赖"和上一格差了几步"，
   * 拆成两个 useMemo 就得靠两条 ref 各自记账，先后顺序一错就会算出错误的方向）。
   *
   * 用 useMemo 在渲染期算而不是放 effect —— effect 要等一帧后才跑，
   * 那时 .anim-content 的入场动画已经开始播了，挂上去的属性也赶不上。
   *
   * 位移量随"跳了几格"变大：1 格 18px、2 格 24px、3 格 30px。
   * 和底栏那颗水珠同一个道理 —— 从「首页」直接点到「应用」，
   * 水珠是横穿三格甩过去的，内容如果只挪 18px 就接不上那个动势。
   * 上限 30px：再大页面就像在"整屏滑动"，而这里只是换 tab，不是分页器。
   */
  const navMotion = useMemo(() => {
    const next = TAB_ORDER.indexOf(tab)
    const prev = prevTabIdxRef.current
    prevTabIdxRef.current = next
    if (prev < 0 || next < 0 || prev === next) return { dir: 0, shift: 18 }
    const steps = Math.min(3, Math.abs(next - prev))
    return { dir: next > prev ? 1 : -1, shift: 18 + (steps - 1) * 6 }
  }, [tab])
  const [showSettings, setShowSettings] = useState(false)
  /** 管理员后台：入口在个人中心（底栏保持 4 个常用 tab） */
  const [showAdmin, setShowAdmin] = useState(false)
  /**
   * 空闲课表 / 情侣课表：两个全屏子页。
   * 改版目标是把它们迁进应用目录（模块 C），个人中心的「时间协作」分组随之删除；
   * 在迁移完成前，个人中心与课表页的入口仍然有效 —— 本轮（A）只改壳体，不动它们。
   */
  const [showShare, setShowShare] = useState(false)
  const [showCouple, setShowCouple] = useState(false)
  /**
   * 个人中心覆盖层（2026-12-02 改版）。
   *
   * 它从"底栏第 4 个 tab"降级为**账号事务的覆盖层**，与设置页、管理后台同级：
   * 打开时隐藏底栏、压一条历史，返回键先关它。入口有两个 ——
   * 应用页顶部的个人中心卡片、以及顶栏头像。
   *
   * 为什么不是 tab：底栏四个位置要留给每天都会用的动作，而"改昵称 / 看消息 /
   * 调主题"是一周几次的事务；把它留在底栏等于永久占掉一个高频入口（本轮让给了「应用」）。
   */
  const [showProfile, setShowProfile] = useState<boolean>(() => parseTabHash().profile)
  /**
   * 从「应用」目录进入的具体应用子页（null = 停在目录页）。
   * 为什么不给每个应用建一个 `showXxx` 布尔量：应用会持续增加，
   * 每加一个就要在 App 里加一个 state + 一个渲染分支，很快就失控。
   * 用一个联合类型字符串收敛，新增应用只改这里和下面那处 switch。
   *
   * 与改版前的关键差异：应用子页现在是 **tab 内的二级页**（底栏保持显示），
   * 不再是全屏覆盖层 —— 进到某个应用后仍然可以直接切到课表或 DDL。
   */
  const [appPage, setAppPage] = useState<string | null>(() => parseTabHash().appPage)
  /**
   * 打开情侣课表时默认停在哪个页签。
   * 从「消息通知」的共同计划通知点进来时置 `'plan'`（直接看计划）；
   * 其余入口（「我的」页的入口按钮）保持 `undefined`，即默认的「今日」。
   */
  const [coupleInitialTab, setCoupleInitialTab] = useState<'today' | 'free' | 'plan' | undefined>(undefined)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [refreshKey, setRefreshKey] = useState(0)
  /** 启动时的暂时性失败（限流/服务端故障/断网）。有值时显示重试页，**且本地 token 不会被清** */
  const [bootFailure, setBootFailure] = useState<{ message: string; status: number } | null>(null)
  /** 点「重试」时 +1，重新跑一遍启动流程 */
  const [bootRetryKey, setBootRetryKey] = useState(0)
  /**
   * 用户明确要求「使用其他账号登录」。
   *
   * 为什么需要单独一个状态，而不是"清掉 token 再跑一遍启动流程"：
   *   启动流程在无 token 时会**自动签发游客账号**。所以"清 token 重跑"的结果是
   *   用户静默变成了游客、直接进了主界面，根本看不到登录页 —— 按钮的承诺没兑现。
   *   网络不通时更糟：游客也建不出来，又弹回失败页，看起来像按钮坏了。
   *   这个标记让启动流程**跳过游客建号**，直接把登录页露出来。
   */
  const [forceLogin, setForceLogin] = useState(false)
  const [toast, setToast] = useState('')
  /** toast 退场中：先播 200ms 下沉淡出，再真正卸载 */
  const [toastLeaving, setToastLeaving] = useState(false)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const toastHideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    setToastLeaving(false)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    if (toastHideTimer.current) clearTimeout(toastHideTimer.current)
    toastTimer.current = setTimeout(() => setToastLeaving(true), TOAST_DWELL_MS)
    /* 卸载时刻 = 停留 + 退场动画 + 余量。少一项都会在动画中途摘 DOM（评审 A-06）。 */
    toastHideTimer.current = setTimeout(() => {
      setToast('')
      setToastLeaving(false)
    }, TOAST_DWELL_MS + TOAST_EXIT_MS + TOAST_EXIT_SLACK_MS)
  }, [])

  // 卸载时清掉 toast 定时器
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current)
      if (toastHideTimer.current) clearTimeout(toastHideTimer.current)
    },
    []
  )

  /* ---------------- 视口/滚动信号（评审 A-02 / U-02）----------------
   *
   * 两个 hook 都只往 documentElement 上写信号、不返回任何值、也不进 state：
   *   · useScrollFlag()  → html[data-scrolling]      （CSS 侧摘掉 backdrop-filter）
   *   · useKeyboardInset() → 变量 --kb-inset（px）      （CSS 侧让 fixed 元素让位）
   * 放在 App 顶层调用一次即可覆盖全部页面 —— 它们改的是根元素上的全局状态，
   * 与当前在哪个 tab 无关。 */
  useScrollFlag()
  useKeyboardInset()

  /* ---------------- 把会话作用域同步给 Service Worker（评审 S-01）----------------
   *
   * SW 的离线接口缓存按身份分桶，而桶键**只能由页面告知**（Cookie 认证下 SW
   * 从请求头猜不出身份，见 sw.js 里 sessionScope 的注释）。
   *
   * 为什么要单独一个"冷启动同步"：登录/登出时都会调 syncSwScope()，但**刷新的
   * 那一刻没有登录动作** —— SW 刚被浏览器重新唤醒，sessionScope 回到默认的
   * 'anon'。不同步的话，断网首屏会全部 miss（比串号安全，但体验是"离线打不开"）。
   *
   * 为什么要监听 controllerchange：首访（或 SW 刚更新完）时页面脚本跑得比 SW
   * 接管早，此刻 `navigator.serviceWorker.controller` 还是 null，上面的同步会
   * 静默空转。接管那一刻浏览器会发 controllerchange，补上这一次即可。
   *
   * 为什么要监听 visibilitychange / pageshow：SW 是**会因空闲被浏览器终止**的
   * （约 30s 无事件即回收），而 sessionScope 是模块级变量 —— SW 重启后它回到
   * 'anon'，但页面这边没有任何感知，于是页面重启之后的请求全部落到空桶、
   * 断网时表现为"明明刚才还看得到，现在打不开了"。页面每次回到前台/从往返缓存
   * 恢复时补一次同步，成本是一次 postMessage，换掉这个静默退化。
   *
   * 依赖数组为空：syncSwScope 是模块级函数，身份稳定；此逻辑与用户无关
   * （它读的是 localStorage 里的当前作用域，登出时作用域已被 rotate 过）。 */
  useEffect(() => {
    syncSwScope()
    const sw = navigator.serviceWorker
    const onControllerChange = () => syncSwScope()
    /* 页面隐藏期间 SW 极可能已被回收；回到前台先补同步，再让页面去拉数据。 */
    const onVisible = () => {
      if (document.visibilityState === 'visible') syncSwScope()
    }
    if (sw) sw.addEventListener('controllerchange', onControllerChange)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pageshow', onVisible)
    return () => {
      if (sw) sw.removeEventListener('controllerchange', onControllerChange)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pageshow', onVisible)
    }
  }, [])

  /* ---------------- 未读站内信角标 ----------------

     为什么必须放在 App 层：站内信是**权威通知链路**（管理员回复、成绩/作业变动、
     共同计划提醒都走它），但此前只有进「我的」页才拉一次未读数 ——
     用户不点进去就永远不知道有新消息，"主动提醒"变成了"主动查看"。
     现在底栏「我的」上直接带数字，登录后拉一次，回到前台再拉（30s 节流）。

     ⚠️ 红点必须"读完就消失"，所以这里直接用服务端未读数，不做本地水位线。
     曾经把它改成"本次进入应用以来的最高未读数（只增不减）"，结果是：
     用户在消息通知里读完了所有消息，底栏红点却要等重新进入应用才消失 ——
     看起来像"红点坏了"。红点的语义就是"现在还有未读"，读完就该灭。
     真正会让红点"卡住"的不是这里，而是**读消息后没人通知 App 重新拉一次**：
     MessageCenter 读完消息只回调给 ProfileView 刷新它自己的小徽标，
     App 层的 unread 完全不知情，只能等 30s 节流或切后台再回前台。
     现在 ProfileView 把 onUnreadChanged 一路透传到 App（见 handleUnreadChanged），
     读完消息立刻强制重拉。 */
  const [unread, setUnread] = useState(0)
  const unreadFetchedAt = useRef(0)

  const refreshUnread = useCallback((force = false) => {
    const now = Date.now()
    if (!force && now - unreadFetchedAt.current < 30_000) return
    unreadFetchedAt.current = now
    getUnreadMessageCount()
      /* ⚠️ 接口返回的是 `{ count: number }`（见 api.ts 的 getUnreadMessageCount），不是裸数字。
         这里曾经写成 `typeof n === 'number' ? n : 0` —— 那个判断恒为假，未读数永远是 0，
         底栏「我的」上的红点从来没亮过：站内信、共享申请、管理员回复全部静默送达。
         现在取 `.count`，并对形状不符/负数做兜底。 */
      .then((r) => {
        const n = typeof r?.count === 'number' && r.count > 0 ? r.count : 0
        setUnread(n)
      })
      .catch(() => {
        /* 未读数拿不到不影响任何功能，静默 */
      })
  }, [])

  useEffect(() => {
    /* 身份变化（登录 / 切号 / 退出）时立即重拉一次未读数 */
    setUnread(0)
    if (!user) return
    refreshUnread(true)
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshUnread()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [user?.id, refreshUnread])

  /** 读消息后由 ProfileView / MessageCenter 一路透传过来的"未读变了"信号。
      必须**强制**重拉（跳过 30s 节流），否则用户读完消息底栏红点要等半分钟才灭。 */
  const handleUnreadChanged = useCallback(() => {
    refreshUnread(true)
  }, [refreshUnread])

  /* ---------------- 桌面小组件数据推送（Android 壳 v1.8+） ----------------

     触发时机：登录态变化（user.id）与任何数据变更（refreshKey，所有页面的
     onMutated 都汇到这里）。断网 / 限流时静默放弃 —— 小组件继续显示上一次快照，
     绝不能因为小组件而打扰网页内的用户。

     为什么在 App 层单独取数而不复用 HomeView 的数据：
     - 各页面只持有自己那一份（本周页有课表、DDL 页只有任务），谁都不完整；
     - 用户在 DDL 页勾完一条就切走时，本周页根本没挂载，没有可复用的取数时机。
     仅在壳里（有 BjtuWidget 桥）才发这两个请求，浏览器用户零开销；
     600ms 防抖把"批量导入/连续勾选"的变更风暴合并成一次推送。 */
  const widgetUserId = user?.id
  useEffect(() => {
    if (widgetUserId === undefined || !hasWidgetBridge()) return
    let cancelled = false
    const timer = setTimeout(() => {
      Promise.all([getHome(), getTasks()])
        .then(([home, tasks]) => {
          if (!cancelled) pushWidgetSnapshot(home, tasks)
        })
        .catch(() => {
          /* 静默：取数失败保留小组件上一次的快照 */
        })
    }, 600)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [widgetUserId, refreshKey])

  /* ---------------- 手机通知排程（Android 壳 v1.9+） ----------------

     触发时机与小组件一致（登录态变化 + 任何数据变更），但**多一个前提**：
     用户必须在「我的 → 手机通知」里打开过开关。开关关着时这几个请求一条都不发
     （syncNotifyPlan 只有 enabled 才取数），浏览器里更是完全 no-op。

     为什么每次都要重新取数、不复用页面数据：见 lib/notifySync.ts 顶部注释 ——
     用户在哪一页改数据是随机的，唯一稳定拿到"完整课表 + 全部 DDL"的地方就是 App 层。

     为什么 600ms 防抖：批量导入课表会连续触发几十次 refreshKey，
     每次都推 400 条闹钟既费电又会让原生侧反复 cancel+schedule。 */
  const notifyUserId = user?.id
  useEffect(() => {
    if (notifyUserId === undefined || !hasNotifyBridge()) return
    const scheduler = createNotifySyncScheduler()
    scheduler.schedule()
    return () => scheduler.dispose()
  }, [notifyUserId, refreshKey])

  /* ---------------- DDL → 系统日历（原生 WebView 壳） ----------------

     为什么放在 App 层而不是 DDL 页：CITEL 作业是**服务端自动导入**的，
     用户可能压根没打开 DDL 页。日历事件属于"写一次就长期生效"的东西，
     必须在任何一次数据变更后统一补齐。

     与通知排程是两个独立能力：
       · 通知 = BjtuNotify 桥的闹钟，需要用户在「手机通知」里打开开关；
       · 日历 = BjtuCalendar 桥的事件，仅在**已授权**时静默写（自动流程不弹授权框）。
     两者都挂 refreshKey，所以一次导入会同时刷新两份提醒。 */
  const calendarUserId = user?.id
  useEffect(() => {
    if (calendarUserId === undefined || !hasNativeCalendarBridge()) return
    const scheduler = createCalendarSyncScheduler()
    scheduler.schedule()
    return () => scheduler.dispose()
  }, [calendarUserId, refreshKey])

  /* 新版本已接管：提示用户刷新（懒加载 chunk 换名后，旧页面可能拉到不存在的文件） */
  useEffect(() => {
    return onServiceWorkerUpdate(() => {
      showToast('已更新到新版本，刷新后生效')
    })
  }, [showToast])

  const [courseOpen, setCourseOpen] = useState(false)
  const [courseInitial, setCourseInitial] = useState<Course | null>(null)
  const [detailSubject, setDetailSubject] = useState<CourseDetailSubject | null>(null)
  const [detailRefreshTick, setDetailRefreshTick] = useState(0)
  const [evalModalTarget, setEvalModalTarget] = useState<{
    data: CourseEvaluationsResponse
    initialTeacher?: string
  } | null>(null)
  const [teacherModalTarget, setTeacherModalTarget] = useState<{
    teacherName: string
    initialCourseKey?: string
  } | null>(null)
  const [teacherRefreshTick, setTeacherRefreshTick] = useState(0)
  const pendingEvalSubjectRef = useRef<CourseDetailSubject | null>(null)
  const [releaseSeen, setReleaseSeen] = useState(() => hasSeenReleaseNotice())
  const [taskOpen, setTaskOpen] = useState(false)
  const [taskInitial, setTaskInitial] = useState<Task | null>(null)
  const [photoImportOpen, setPhotoImportOpen] = useState(false)
  /** 课表导入弹窗（智慧课程平台 / 本科教务）。挂在 App 层而不是课表页，
      这样新手指引、本周页空态引导卡都能直接打开它，不依赖当前 tab。 */
  const [misImportOpen, setMisImportOpen] = useState(false)
  /** 新用户引导浮层：me()/登录返回 onboarded=0 时弹出一次（**游客不弹**，见 boot 处注释） */
  const [showOnboarding, setShowOnboarding] = useState(false)

  /* ---------------- 未登录游客模式 ---------------- */

  /** 游客点了需要登录的入口时弹出的登录层；null = 没弹 */
  const [loginPrompt, setLoginPrompt] = useState<{ reason: string } | null>(null)
  /** 被登录打断的那个动作，登录+迁移完成后自动续跑（避免用户再点一次） */
  const [pendingAction, setPendingAction] = useState<GuestAction | null>(null)
  /**
   * 让子页面自动打开某个导入弹窗。
   * 为什么不用 pendingAction 直接驱动：课表导入的 open 状态在 ScheduleView 内部、
   * 考务导入在 DDLView 内部，App 拿不到 setter。用一个一次性信号交给对应页面消费。
   */
  const [autoImport, setAutoImport] = useState<GuestAction | null>(null)
  /** 登录后双方都有数据时的三选一（合并 / 覆盖 / 不用了）
   *  ⚠️ 评审 H5：不再携带游客 token —— 它现在是 HttpOnly Cookie，JS 拿不到。
   *  迁移时服务端从 `bjtu_guest` carry Cookie 里认人。 */
  const [claimDialog, setClaimDialog] = useState<{
    guest: GuestDataCounts
    target: GuestDataCounts
  } | null>(null)

  // 课表拍照识别：后台统一轮询 + 课表页悬浮球（jobId 持久化，刷新可恢复）
  const { job: recogJob, claim: claimRecog, dismiss: dismissRecog } = useRecognizer()
  const [fabReviewOpen, setFabReviewOpen] = useState(false)

  /* 各页面（本周 / DDL / 月视图）都自带 getOverview 拉取，App 层不再重复缓存一份 overview：
     之前这份数据唯一用途是驱动浏览器通知，通知入口移除后即为死状态。 */

  const loadAppData = useCallback(() => {
    getSettings()
      .then(setSettings)
      .catch(() => {})
  }, [])

  /* 评审 C3（2026-10-23）：会话中途 401 的统一出口。token 被吊销（管理员重置密码 /
     学号接管 —— 都是已实现的机制）后，api.ts 会派发全局事件，这里弹登录引导。
     此前所有页面只会显示各自的「加载失败」，用户不知道自己已被登出。
     事件本身已在 api.ts 排除登录/游客通道自身的 401，不会连环弹窗。

     ⚠️ 2026-12-02 修的缺陷：**只有"真的登录过"的人，才谈得上"登录状态失效"**。
     首次访问时 `getLocalSessionScope()` 会就地生成一个作用域，启动流程据此认为
     "有历史会话"，于是并行发起 `me()` 与 `getSettings()`；两者都没有 Cookie，
     必然 401。`api.ts` 只排除了 `/api/auth/*`，`/api/settings` 的 401 照样派发事件，
     结果新访客一进门就被弹「登录状态已失效（密码可能被重置…）」——他从来没登录过。

     为什么用 user 判断、而不是"启动是否结束"（booted）：
     401 的响应体是异步读的（`await res.json()` 之后才派发），回调可能晚于
     游客建号完成 —— 那一刻 booted 已经是 true，闸门形同虚设。
     实测同一份构建里首访偶尔仍会弹窗（冷启动主线程繁忙时复现）。
     而 `user` 的口径与时间无关：null / 游客 ⇒ 不存在"登录态失效"，静默重建即可；
     真实用户 ⇒ 会话被吊销，必须提示。guest 是服务端签发的一次性账号，
     过期了直接换一个新的，对用户没有任何影响。 */
  useEffect(() => {
    const onSessionExpired = () => {
      if (!user || user.isGuest) return
      setLoginPrompt({ reason: '登录状态已失效（密码可能被重置，或账号已在其他设备重新登录），请重新登录以继续。' })
    }
    window.addEventListener('bjtu:session-expired', onSessionExpired)
    return () => window.removeEventListener('bjtu:session-expired', onSessionExpired)
  }, [user])

  /* 评审 C8：hash ↔ {tab, appPage, profile} 单向写同步（replaceState，不压历史条目）。
     为什么不用 pushState：lib/back.ts 已经用 pushState/popstate 自管一套"应用内
     返回步骤"（弹层、应用子页的 Android 返回键），再往同一历史栈压 hash 条目会
     让两层机制互相吞返回键。所以 hash 只承担"刷新保持 + 可分享"，
     返回键语义完全交给 back.ts。外部导航（书签/别的 tab 切回来）用 hashchange
     把 hash 读回状态，保证不出现"URL 是 A、页面是 B"。

     ⚠️ 判断顺序不能反：个人中心覆盖层压在「应用」之上，它开着时 URL 必须是
     `#/profile` 而不是底下的 `#/apps`，否则刷新回来会看到目录页而不是用户
     正在看的那一屏。 */
  /* 当前状态"应该"对应的 hash，供 hashchange 在内部回退后校正 URL。
     为什么需要：UI 主动关掉一层时（back.ts 的 useBackStep 清理）会 history.back()，
     而浏览器回退到的那条历史条目携带的是**关闭前**的 URL。若这期间用户已经切走了
     （典型：在应用子页里直接点底栏切到课表），那条 URL 就是过期的 ——
     不校正就会出现「页面是课表、地址栏是 #/apps/mailbox」，刷新还回到旧页。 */
  const desiredHashRef = useRef('#/home')

  useEffect(() => {
    const h = showProfile
      ? '#/profile'
      : tab === 'apps'
        ? appPage
          ? `#/apps/${appPage}`
          : '#/apps'
        : `#/${tab}`
    desiredHashRef.current = h
    if (window.location.hash !== h) history.replaceState(null, '', h)
  }, [tab, showProfile, appPage])

  useEffect(() => {
    const onHashChange = () => {
      /* 这次回退如果是 UI 关浮层自己造的（见 lib/back.ts 的 internalPopPending），
         它带回的 URL 是关浮层之前那一页，拿它重置状态会把用户刚点开的页面顶掉
         （典型：消息通知点「校园邮箱」→ 又被切回个人中心）。跳过状态同步，
         但要把 URL 校正回当前状态对应的 hash（见 desiredHashRef 的注释）。 */
      if (consumeInternalPop()) {
        if (window.location.hash !== desiredHashRef.current) {
          history.replaceState(null, '', desiredHashRef.current)
        }
        return
      }
      const p = parseTabHash()
      setTab(p.tab)
      setAppPage(p.appPage)
      setShowProfile(p.profile)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  /* 快捷专注导航：lib/focusTimer 的 startFocusFrom 只发 focus-intent 事件，
     由这里统一切页。为什么不让调用方直接改 hash —— TaskDetailModal 关闭时
     useBackStep 会 history.back() 并标记"内部回退"，那次真正的 hash 跳转会被
     连坐跳过，表现为点了按钮没反应（详见 focusTimer.ts 里 startFocusFrom 注释）。
     状态是权威，hash 由上面的 desiredHashRef effect 自动镜像成 #/apps/focus。 */
  useEffect(() => {
    const onFocusIntent = () => {
      setShowProfile(false)
      setTab('apps')
      setAppPage('focus')
    }
    window.addEventListener('focus-intent', onFocusIntent)
    return () => window.removeEventListener('focus-intent', onFocusIntent)
  }, [])

  /* 启动流程（2026-10-04 起未登录也能用）：
       有 token → me() 校验
         ├─ 成功 → 正常进入（游客 token 也走这条，user.isGuest 决定界面差异）
         └─ 失败 → 清 token，落到「无 token」分支
       无 token → 静默签发一个游客账号
         ├─ 成功 → 正常进入
         └─ 失败 → 整页 AuthView 兜底（断网 / 被限流 / 隐私模式禁 localStorage）

     ⚠️ AuthView 这条兜底**不能删**：它是"游客建号失败时唯一的可用入口"，
     也是"我就是要直接登录老账号"的正式路径。 */
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      /* 评审 H5：会话已改为 HttpOnly Cookie，`getToken()` 在浏览器里永远是空串，
         所以**不能再用"有没有 token"当作"有没有历史会话"**。
         改用 getLocalSessionScope()：本地作用域存在 ⇔ 这台浏览器上出现过会话。 */
      const scope = getLocalSessionScope()
      /* 先把上一次的用户快照画上去，再去校验会话。
         实测：不这么做时，真实界面要等到 me() 回来（冷启动 4G 下多 460ms）。
         快照只用于"先画出来"，**不参与任何权限判断** —— 见 lib/userCache.ts。
         pruneUserSnapshots 顺手清掉过期会话留下的桶（游客每次重签都是新作用域）。 */
      const snapshot = readUserSnapshot(scope)
      if (snapshot) {
        setUser(snapshot)
        applyUserAppearance(snapshot)
        /* 立即放行到主界面：顶栏头像/昵称、底栏、骨架化的首页都能画了。
           数据接口会各自发请求，拿到就填、失败就显示各自的错误态。 */
        setBooted(true)
      }
      pruneUserSnapshots(scope)
      /* 有本地作用域就试着校验一次会话：Cookie 由浏览器自动携带，
         有效则 me() 200，无效则 401（下面的 clear-token 分支会清快照）。 */
      if (scope && scope !== 'no-storage') {
        try {
          /* 对暂时性失败做有限重试：每次发布都会重启服务约 1~3 秒，
             恰好在这窗口打开页面的用户不该因此被登出（更不该被清 token）。 */
          /* ⚠️ me() 与 getSettings() 必须**并行**：getSettings 不依赖 me() 的返回值。
             此前是 me() → 再 getSettings()，等于在 4G 上白丢一个 RTT（100ms 左右），
             而且首屏要等这两跳都结束才开始渲染。
             getSettings 失败不影响登录流程（设置拿不到就用默认值）。 */
          const [{ user }, settings] = await Promise.all([
            withTransientRetry(() => me()),
            getSettings().catch(() => null)
          ])
          if (cancelled) return
          setUser(user)
          writeUserSnapshot(user, scope)
          if (settings) setSettings(settings)
          /* 新手指引只给**真实账号**弹：游客是"路过看看"，上来先甩一个全屏引导
             反而挡住他想看的东西；等他真注册/登录了，再按 onboarded 弹一次。 */
          if (!user.onboarded && !user.isGuest) setShowOnboarding(true)
          applyUserAppearance(user)
          return
        } catch (err) {
          /* ⚠️ 这里曾经是 `catch { clearToken() }` —— 一把抓的写法造成过一个真实事故：
             校园网抖动/被限流（429）/服务端 5xx 都会被当成"登录失效"，直接把本地凭据抹掉，
             用户被静默登出且无法自愈（重开还是登录页，而本校学生多用学号+教务密码，多数不记得密码）。
             现在只认 401：只有凭据**真的**无效才清会话；其余一律保留并提示重试。 */
          const status = statusOf(err)
          if (decideBootFailure(status) === 'clear-token') {
            /* 评审 H5：token 是 HttpOnly Cookie，前端**删不掉**它，
               必须让服务端回一个 Set-Cookie: Max-Age=0 才能真的清掉。
               否则"本地看起来登出了，Cookie 还在，下次刷新又自动登录" —
               这正是评审里"登出必须服务端参与"的那条。 */
            void logout().catch(() => {})
            clearToken()
            clearUserSnapshot(scope)
            rotateLocalSessionScope()
            /* 这是"凭据真的失效"导致的被动登出，身份同样变了 —— SW 的桶要跟着切，
               否则下一个（可能是游客重建的）会话会继续读写上一个账号的缓存（评审 S-01）。 */
            syncSwScope()
            if (!cancelled) setUser(null)
          } else {
            /* 有快照时**不**弹重试整页：用户已经进到界面里了，再把他拽回"暂时没能加载"
               是一次明显的倒退。各页面自己的请求失败会显示各自的提示，那是更合适的位置。 */
            if (!cancelled && !snapshot) setBootFailure({ message: bootFailureMessage(status), status })
            return
          }
        }
      }
      /* 用户已明确要求"用其他账号登录"：跳过游客建号，直接把登录页露出来。
         这一步不能省 —— 否则会静默签发游客账号，用户根本看不到登录页。 */
      if (forceLogin) return

      try {
        const res = await ensureGuestSession()
        if (cancelled) return
        /* 评审 H5：token 已经由服务端写进 HttpOnly Cookie，这里只留一份内存副本
           （只写内存，不落 localStorage —— 见 api.ts 的 setToken 注释）。 */
        setToken(res.token)
        setUser(res.user)
        /* 游客身份也存快照：它同样要等一次网络往返才能拿到，而游客是**首访用户**
           的默认状态 —— 恰恰是最需要"打开就能看见界面"的那批人。 */
        writeUserSnapshot(res.user, scope)
        loadAppData()
      } catch (err) {
        /* 游客账号签发失败（断网 / 被限流 / 隐私模式禁 localStorage）：
           user 保持 null，下面会退回整页 AuthView —— 那是最后一道可用入口。
           但要把原因说清楚，否则用户只看到登录页会以为"我的账号没了"。 */
        if (!cancelled) {
          const status = statusOf(err)
          if (status !== 401) setBootFailure({ message: bootFailureMessage(status), status })
        }
      }
    })().finally(() => {
      if (!cancelled) setBooted(true)
    })
    return () => {
      cancelled = true
    }
  }, [loadAppData, bootRetryKey, forceLogin])

  /* 空闲预热其余 tab 的 chunk。
   *
   * 时机刻意放在 booted 之后：此时首屏的结构已经提交，用户看到的是「加载中…」
   * 或骨架屏；再晚一点（等数据回来、首屏内容填满）也更好，但那时用户可能已经
   * 自己去点 tab 了，预热的收益就浪费了。booted 之后立刻排一个 idle 任务，
   * 浏览器空闲（通常就是等数据的网络空窗）时开始下载，理论上不抢首屏带宽。
   *
   * 预热清单 = 底栏另外三格 + 个人中心覆盖层：ScheduleView / DDLView / AppsView / ProfileView。
   * 个人中心虽然不是 tab 了，但它的入口（顶栏头像、应用页卡片）就在首屏，命中率不低。
   * 表单类（CourseForm 等）用户可能几十秒后才点，交给 HTTP 缓存按需拉；
   * 一次预热 90KB 已经会占掉 4G 两百多毫秒的带宽，不宜再多。 */
  useEffect(() => {
    if (!booted) return
    idlePrefetch([
      () => import('./pages/ScheduleView'),
      () => import('./pages/DDLView'),
      () => import('./pages/AppsView'),
      () => import('./pages/ProfileView')
    ])
  }, [booted])

  /* 评审 C6（2026-10-23）：getSettings 只在**会改写 settings** 的操作后才有意义
     （MIS 整表导入写官方学分/学期、切换学期）。勾 DDL、删任务这类纯业务写操作
     附带的那一跳是纯浪费 —— 现在按需触发：调用方传 { settings: true } 才刷。 */
  const handleMutated = useCallback((opts?: { settings?: boolean }) => {
    setRefreshKey((k) => k + 1)
    if (opts?.settings) {
      getSettings()
        .then(setSettings)
        .catch(() => {})
    }
  }, [])

  /* ---------------- 账号信息自动更新 ----------------
   * 冷启动/重新登录触发一轮后台更新；失败静默，只在下次进入显示一条陈旧提示。
   * 与手动更新的唯一差别：自动成功**不**调 handleMutated（D7 静默入库）。 */
  const [autoState, setAutoState] = useState<AutoRefreshStateResponse | null>(null)
  const [autoBusy, setAutoBusy] = useState(false)
  const [staleDismissed, setStaleDismissed] = useState(false)
  /** 自动更新报告：只在真实数据变化时由服务端生成，进入应用展示一次后打标已读。 */
  const [updateReport, setUpdateReport] = useState<AutoRefreshReport | null>(null)
  /* 记录本次会话内已主动关闭的报告 (id -> updatedAt)，防止在途的 GET /report 竞态把刚关掉的提示条复活。 */
  const dismissedReportsRef = useRef<Map<number, number>>(new Map())
  /* 一个用户会话只触发一轮；用 ref 避免 effect 因自身 setState 反复重跑。 */
  const autoTriggeredFor = useRef('')

  const acceptUpdateReport = useCallback((rep: AutoRefreshReport | null | undefined) => {
    if (!rep) return
    if (dismissedReportsRef.current.get(rep.id) === rep.payload.updatedAt) return
    setUpdateReport(rep)
  }, [])

  const doAutoRefresh = useCallback(async (opts?: { force?: boolean; target?: string }): Promise<AutoRefreshRunResult | null> => {
    setAutoBusy(true)
    /* 物理平台（物理实验/演示实验/物理在线）只对校园网开放：服务端抓取期间
       需要 App 的原生桥临时充当出口。只在涉及这些来源时启停，CITEL/教务直连。
       startDeviceRelay 在无 BjtuNet 的浏览器里返回空函数，零副作用。 */
    const target = opts?.target
    const involvesLab = !target || target === 'all' || target === 'stale' ||
      target === 'physicslab' || target === 'phydemo' || target === 'phyvlab'
    const stopRelay = involvesLab ? startDeviceRelay() : () => {}
    try {
      const res = await runAutoRefresh(opts)
      /* 自动轮次已经拿回的第三方快照交给应用页首屏复用，
         用户进到 CITEL / 实验页时不再显示一次"正在拉取"。 */
      stashWarmSnapshots(res?.snapshots)
      const st = await getAutoRefreshState().catch(() => null)
      if (st) {
        setAutoState(st)
        if (!st.staleIds.length) setStaleDismissed(false) // 全部转 FRESH：提示程序化清除（S09）
      }
      /* 不再按"接口成功"弹 toast：数据没变就不打扰。
         只有服务端基于 diff 生成了报告，才更新这条一次性提示。 */
      if (res?.refreshUnread) refreshUnread(true)
      const latestReport = res?.report ?? (await getAutoRefreshReport().catch(() => null))?.report ?? null
      acceptUpdateReport(latestReport)
      return res
    } catch {
      /* 失败一律静默：不发通知、不改页面 */
      return null
    } finally {
      stopRelay()
      setAutoBusy(false)
    }
  }, [refreshUnread, acceptUpdateReport])

  const dismissUpdateReport = useCallback(() => {
    const current = updateReport
    setUpdateReport(null)
    if (current) {
      dismissedReportsRef.current.set(current.id, current.payload.updatedAt)
      void markAutoRefreshReportRead(current.id).catch(() => { /* 服务端打标失败不影响本次关闭 */ })
    }
  }, [updateReport])

  const handleRefreshFromReport = useCallback(() => {
    handleMutated()
    dismissUpdateReport()
  }, [handleMutated, dismissUpdateReport])

  const handleStaleRefresh = useCallback(async () => {
    const res = await doAutoRefresh({ force: true, target: 'stale' })
    if (res && res.successCount > 0) {
      handleMutated() // D8：手动成功 → 立即刷新当前页相关展示，页面不跳转
      setStaleDismissed(false)
    }
  }, [doAutoRefresh, handleMutated])

  /* 顶栏同步按钮的逐项操作。重试走 force（手动入口，不受 3h 冷却限制，
     服务端 decide 的 force 语义保持不变）；验证类跳到对应应用页完成交互。 */
  const handleSyncRetry = useCallback(async (source: 'mis' | 'exams' | 'mailbox' | 'citel' | 'phyvlab' | 'physicslab' | 'phydemo') => {
    const target = source === 'mis' || source === 'exams' || source === 'mailbox' ? 'mis_group' : source
    const res = await doAutoRefresh({ force: true, target })
    if (res && res.successCount > 0) handleMutated()
  }, [doAutoRefresh, handleMutated])

  const handleMisVerify = () => {
    /* 2026-12-07：这里**不能**再弹 LoginSheet。触发这个提示的用户本来就是登录状态，
       缺的是"教务会话"而不是"站内会话"；弹登录框只会让他再输一遍站内密码，
       输完照样没有 MIS 会话（用户反馈"点了没用"）。
       正确去处是承载 MisLoginForm 的应用页（课程平台作业），那里用学号 + 教务密码
       登录一次，会话会写进服务端会话池，教务三件套共用。 */
    openAppEntry({ id: 'homework' })
    showToast('请用学号 + 教务密码登录一次，成功后回到这里点「重试」即可补齐考试与邮箱')
  }

  const handleCaptchaVerify = () => {
    /* 物理在线的人机验证必须在应用页完成（点选控件与会话都在那里） */
    openAppEntry({ id: 'phyvlab' })
  }

  useEffect(() => {
    if (!user || user.isGuest) {
      setAutoState(null)
      setStaleDismissed(false)
      setUpdateReport(null)
      dismissedReportsRef.current.clear()
      clearWarmSnapshots()
      autoTriggeredFor.current = ''
      return
    }
    const who = String(user.id)
    if (autoTriggeredFor.current === who) return
    autoTriggeredFor.current = who

    let cancelled = false
    void (async () => {
      /* 页面刷新/新标签打开时先取回 3 小时内的服务端快照，填充暖快照缓存，
         保证"已同步过的来源"点进去依然秒开（方案 4.2）。 */
      stashWarmSnapshots((await getWarmSnapshots().catch(() => null))?.snapshots)
      /* "进入应用"与"触发更新"是两个独立动作（6.1 注）：
         先按持久化状态决定是否显示陈旧提示，再按开关决定是否发起后台更新。 */
      const st = await getAutoRefreshState().catch(() => null)
      if (cancelled) return
      if (st) {
        setAutoState(st)
        setStaleDismissed(readStaleDismissed())
        if (!st.staleIds.length) setStaleDismissed(false) // 状态已 FRESH，提示不能残留
      }
      /* 即使本次关掉了自动更新开关，上一轮留下但还没看过的报告也要展示。 */
      const rep = await getAutoRefreshReport().catch(() => null)
      if (cancelled) return
      acceptUpdateReport(rep?.report)
      if (!readAutoRefreshPref()) return // 开关关闭：完全跳过，手动入口仍可用
      await doAutoRefresh()
    })()
    return () => { cancelled = true }
  }, [user?.id, doAutoRefresh, acceptUpdateReport])

  /* ---------------- 登录 + 游客数据迁移 ---------------- */

  /**
   * 登录/注册成功后的统一入口。
   *
   * ⚠️ 评审 H5 之后这里**拿不到游客 token 了**（会话是 HttpOnly Cookie，JS 读不到）。
   *   游客数据迁移靠服务端在登录响应里下发的 `bjtu_guest` carry Cookie 完成 ——
   *   服务端在签发新会话之前把旧游客会话记下来，随后 `/api/auth/guest/pending`
   *   与 `/claim` 在没有显式 token 时回落到它（见 server/src/index.ts 的
   *   carryOverGuestSession / guestTokenFrom）。
   *
   *   所以前端这里的职责变小了：不再传 token，只按服务端给出的
   *   "有没有可迁移数据 / 目标账号是否为空"做决策。
   */
  async function handleAuthed(token: string, u: User) {
    const wasGuest = !!user?.isGuest
    /* 换号：换一个新的本地作用域，顶栏快照分桶随之切换，
       不会出现"登录后短暂显示上一个游客的昵称"。 */
    const scope = rotateLocalSessionScope()
    /* 作用域换了就要立刻告知 SW（评审 S-01）：此刻 SW 还停在"上一个身份"的桶上，
       若用户登录完马上断网（地铁里很常见），下一个请求就可能命中旧桶。 */
    syncSwScope()
    setToken(token)
    setUser(u)
    /* 新账号立刻落一份快照：下次打开就不用等 me() 了。 */
    writeUserSnapshot(u, scope)
    /* 登录成功了，登录页的强制态要撤掉，否则它会在登出后一直压着游客流程 */
    setForceLogin(false)
    setBootFailure(null)
    if (!u.onboarded) setShowOnboarding(true)
    applyUserAppearance(u)
    setLoginPrompt(null)
    /* 有被登录打断的动作时**不要切到「首页」**：用户是在课表页点「课表导入」被拦下的，
       把他扔回首页再自动弹导入框，上下文是断的。 */
    if (!pendingAction) setTab('home')
    loadAppData()

    /* 之前不是游客（例如直接在登录页登录一个老账号）→ 没有可迁移的数据 */
    if (!wasGuest) {
      finishAuthFlow()
      return
    }

    /* 把未登录期间的数据迁到新账号。失败不能影响登录本身 —— 最坏情况是
       "数据没迁过来"，而"登录失败"要严重得多。 */
    try {
      const pending = await getGuestPending()
      if (!pending.hasGuest) {
        // 游客什么都没做（只是逛了逛）：直接把它扔掉，不打扰用户
        await claimGuest('discard').catch(() => {})
        finishAuthFlow()
        return
      }
      const target = pending.target!
      const targetHasData = target.courses + target.tasks + target.exams > 0
      if (!targetHasData) {
        /* 目标账号是空的（新注册 / 老账号还没建过课表）→ 静默整体接管。
           这是最常见也最该"无感"的一条路径：用户不该为了一件必然的事做选择。 */
        const r = await claimGuest('merge')
        showToast(claimToast(r))
        finishAuthFlow()
        return
      }
      // 两边都有数据 → 必须问：覆盖会删掉他账号里已有的课表，不能替他决定
      setClaimDialog({ guest: pending.guest!, target })
    } catch {
      showToast('登录成功，但未登录期间的数据未能自动保留')
      finishAuthFlow()
    }
  }

  /** 迁移流程结束后的收尾：刷新数据 + 续跑被登录打断的那个动作 */
  function finishAuthFlow() {
    handleMutated()
    const a = pendingAction
    if (!a) return
    setPendingAction(null)
    /* 空闲课表 / 情侣课表是整页，不能走 autoImport（那是给"页面内弹窗"用的一次性信号）——
       直接在这里把对应页面打开，效果同样是"用户不必再点一次"。 */
    if (a === 'share') {
      setShowShare(true)
      return
    }
    if (a === 'couple') {
      setShowCouple(true)
      return
    }
    /* 课表导入弹窗也直接在 App 层打开。
       绝不能靠 autoImport 切到课表页再让那页开弹窗：引导层关闭时会 history.back()，
       历史回退触发的 hashchange 会把 tab 重设回「本周」，刚切过去的课表页立刻被卸掉，
       表现为「点了导入什么都没发生」。 */
    if (a === 'mis') {
      setMisImportOpen(true)
      return
    }
    /* 拍照导入同理，也必须在 App 层直接开弹窗（评审 B-M6）。
       此前 'photo' 落到下面的 setAutoImport(a)，但全仓唯一消费 autoImport 的是
       DDLView 的 autoOpenImport，且只认 'exam' —— 于是"登录后帮我把这张照片导进去"
       的意图永不被消费：用户登录完什么也没发生，照片还在相册里，只能再点一遍。
       setPhotoImportOpen 就是 `{photoImportOpen && <CoursePhotoImport .../>}` 的开关，
       与课表页里的「拍照导入」按钮走同一个入口。 */
    if (a === 'photo') {
      setPhotoImportOpen(true)
      return
    }
    if (a === 'eval') {
      if (pendingEvalSubjectRef.current) {
        setDetailSubject(pendingEvalSubjectRef.current)
        pendingEvalSubjectRef.current = null
      }
      return
    }
    setAutoImport(a)
  }

  /** 用户在「合并 / 覆盖 / 不用了」里做出选择 */
  async function resolveClaim(mode: GuestClaimMode) {
    const d = claimDialog
    setClaimDialog(null)
    if (!d) return
    try {
      const r = await claimGuest(mode)
      showToast(mode === 'discard' ? '已登录' : claimToast(r))
    } catch {
      showToast('数据保留失败，可在「我的」页重试或联系管理员')
    }
    finishAuthFlow()
  }

  /** 用户按 Esc / 点遮罩 / 返回键关闭弹窗：仅退出弹窗，绝不执行 destructive 的 discard */
  function cancelClaim() {
    setClaimDialog(null)
    showToast('已登录（暂未合并未登录期间的数据）')
    finishAuthFlow()
  }

  /**
   * 需要登录的入口统一走这里。
   * @returns true = 已登录可继续；false = 已弹出登录层，调用方应立即返回
   */
  function requireLogin(action: GuestAction): boolean {
    if (!user?.isGuest) return true
    setPendingAction(action)
    setLoginPrompt({ reason: LOGIN_REASON[action] })
    return false
  }

  /**
   * 「应用」目录 → 具体应用：置 appPage，由 tab 内的分支渲染。
   * （校园邮箱曾是「外链新标签打开」；2026-10-14 起改为站内只读客户端，
   *  在页面内完成 登录 → 回收箱列表 → 详情 → 附件。）
   *
   * ⚠️ 必须同时做三件事，少一件就会出现"点了没反应"：
   *   1. setTab('apps') —— 「消息通知」顶部的校园邮箱行等入口不经过 AppsView，
   *      当前可能停在首页/课表；
   *   2. setAppPage(id) —— 决定渲染目录还是子页；
   *   3. setShowProfile(false) —— 入口可能来自个人中心覆盖层（消息通知里的邮箱、
   *      「全部应用」），覆盖层不关的话底下切了 tab 用户也看不见。
   */
  function openAppEntry(entry: { id: string }) {
    setShowProfile(false)
    setTab('apps')
    setAppPage(entry.id)
  }

  /**
   * 打开个人中心覆盖层（顶栏头像 / 应用页的个人中心卡片）。
   *
   * 为什么顺带 setTab('apps')：个人中心是「应用」之上的覆盖层，
   * 关掉它应当落回应用页，而不是莫名其妙回到用户几屏之前待着的 tab。
   * 这也是旧 `#/profile` 链接映射的目标形态（见 parseTabHash）。
   */
  function openProfile() {
    setTab('apps')
    setShowProfile(true)
  }

  // 主题监听器句柄：仅「跟随系统」时需要常驻监听，切换或登出时回收
  const themeWatchRef = useRef<() => void>()
  /** 把主题偏好落到页面，并持久化 + 视情况挂系统监听 */
  function applyThemePref(mode: ThemeMode) {
    applyTheme(mode)
    storeTheme(mode)
    themeWatchRef.current?.()
    themeWatchRef.current = undefined
    if (mode === 'system') {
      themeWatchRef.current = watchSystemTheme(() => applyTheme(readStoredTheme()))
    }
  }

  /** 把皮肤偏好落到页面并持久化（与 applyThemePref 同构，没有系统监听这一层） */
  function applySkinPref(mode: SkinMode) {
    applySkin(mode)
    storeSkin(mode)
    /* 低端机降级标记只在 iOS 皮肤下有意义；顺手打上，切回默认皮肤时留着也无害
       （CSS 里所有降级选择器都同时要求 [data-skin='ios']） */
    if (mode === 'ios') applyGlassCapability()
  }

  /** 深浅色 + 皮肤 + 自选主题色一起落地（登录 / 资料保存后调用） */
  function applyUserAppearance(u: User) {
    applyThemePref(u.theme)
    applySkinPref(u.skin ?? 'default')
    const accent = u.accent && u.accent !== '' ? u.accent : DEFAULT_ACCENT
    applyAccent(accent)
    storeAccent(accent)
  }

  /* 真折射增强（Chromium 专属，默认关闭）：皮肤切到 iOS 且被**显式开启**时才挂载。
     挂在 App 层而不是 NavBar 里，是为了让它跟皮肤生命周期绑定 ——
     切回默认皮肤立刻卸载，不留 SVG 节点、不留 ResizeObserver。

     依赖 user?.skin 而不是只跑一次：换账号/切皮肤都要重新判定。
     读 localStorage 而不是读 user.skin，是为了覆盖"游客态但本地选了 iOS"的情况
     （游客没有服务端 skin 字段，皮肤只存在本地）。 */
  useEffect(() => {
    if (readStoredSkin() !== 'ios') return
    return mountGlassRefract()
  }, [user?.skin])

  /** 个人中心保存资料（昵称/头像/主题）后回写顶部状态 */
  function handleProfileSaved(u: User) {
    setUser(u)
    applyUserAppearance(u)
  }

  async function handleLogout() {
    /* C07：主动退出登录要清陈旧提示的本地状态；服务端 /api/auth/logout
       同步清除该用户的 auto_refresh_state，重新登录不会残留旧提示。 */
    writeStaleDismissed(false)
    setStaleDismissed(false)
    setAutoState(null)
    setUpdateReport(null)
    dismissedReportsRef.current.clear()
    clearWarmSnapshots()
    autoTriggeredFor.current = ''
    try {
      await logout()
    } catch {
      /* 忽略 */
    }
    clearToken()
    /* 快照必须跟着会话一起清：否则在同一台设备上"登出→另一个人登录"时，
       新账号的启动快照还没写入前，理论上仍可能读到上一份。
       评审 H5：分桶键换成本地作用域，这里先清当前桶再换作用域 ——
       顺序反了就会漏清（换完作用域就找不到旧桶了）。 */
    clearUserSnapshot()
    /* 退出即抹掉本机上的个人数据：Service Worker 缓存的课表/DDL/考试（Cache API），
       以及这台设备上其它账号留下的顶栏快照。共用电脑或手机被借用时，
       这一步比"服务端销毁会话"更能保护下一个拿到这台设备的人。
       pruneUserSnapshots 无参 = 只保留当前作用域，其余全删；下一行换作用域后即"一个都不留"，
       随后游客会话会重建属于自己的那一份。 */
    pruneUserSnapshots()
    rotateLocalSessionScope()
    pruneUserSnapshots()
    /* ⚠️ 必须 await（评审 S-05）：原来的 `void purgeApiCaches()` 是"发出去就不管"，
       而登出之后紧接着就会导航/重建游客态，用户甚至可能立刻关掉标签页 ——
       浏览器的 CacheStorage 写入/删除不保证在页面销毁后继续，清理常常做一半，
       于是旧账号的课表/DDL 就留在设备上了。
       purgeApiCaches 内部整体 try/catch，await 它不会抛，所以不会阻断登出。 */
    await purgeApiCaches()
    /* 清完再让 SW 切桶：SW 此刻的 sessionScope 还是"上一个人的"，它那边的
       分桶清理（purgeOtherBuckets）会顺带把除新桶以外的 API 条目一起删掉。
       两件事顺序不能反 —— 先切桶再清缓存也能用，但会漏掉"SW 唤醒期间新写入"的窗口。 */
    syncSwScope()
    /* 手机通知排的是**上一个账号的课与 DDL**（标题里连课程名都有）：
       登出时不清，换人登录前这段空窗期就会把别人的课表弹到通知栏。
       总开关偏好（enabled）刻意保留 —— 同一台手机换自己的另一个账号登录时，
       下次刷新会按新数据重排，不必让用户再点一次开关。 */
    cancelAllNotifications()
    /* 皮肤同属「上一个人的视觉残留」：不清的话，登出后的游客页会继续用上一位
       用户的玻璃材质，直到新用户登录才被 applyUserAppearance 纠正。
       写回 localStorage 也一并做掉，下次冷启动的首屏就是默认材质，不会闪。 */
    applySkinPref('default')
    setUser(null)
    setSettings(null)
    setFabReviewOpen(false)
    setDetailSubject(null)
    setEvalModalTarget(null)
    setTeacherModalTarget(null)
    pendingEvalSubjectRef.current = null
    setLoginPrompt(null)
    setClaimDialog(null)
    setPendingAction(null)
    setAutoImport(null)
    setShowShare(false)
    setShowCouple(false)
    /* 个人中心/应用子页也要一起收掉：它们显示的是**上一个账号**的昵称、头像、
       未读消息与管理员入口。换人登录前留着，等于把前一个人的账号页摊在屏幕上。 */
    setShowProfile(false)
    setAppPage(null)
    dismissRecog() // 清理后台识别轮询与该用户留下的任务

    /* 登出后回到**游客态**而不是登录页：未登录本来就能用，
       把人推到登录页等于登出一次就用不了 App 了。
       拿不到游客账号时（断网/限流）才退回整页登录。 */
    try {
      const res = await ensureGuestSession()
      setToken(res.token)
      setUser(res.user)
      writeUserSnapshot(res.user)
      setTab('home')
    } catch {
      /* 拿不到游客账号 → user 保持 null，退回整页登录（见渲染分支） */
    }
  }

  function openNewTask() {
    setTaskInitial(null)
    setTaskOpen(true)
  }
  function openEditTask(t: Task) {
    setTaskInitial(t)
    setTaskOpen(true)
  }
  function openNewCourse() {
    setCourseInitial(null)
    setCourseOpen(true)
  }
  function openEditCourse(c: Course) {
    setCourseInitial(c)
    setCourseOpen(true)
  }
  function closeCourse() {
    setCourseOpen(false)
    setCourseInitial(null)
  }
  function closeTask() {
    setTaskOpen(false)
    setTaskInitial(null)
  }

  /* ---------------- 底栏四个动作（2026-12-02 改版） ----------------
   *
   * 首页 / 课表 / DDL / 应用。
   *
   * · 「本周」改名为「首页」并沿用 IconHome：语义从"这一周的周报"变成
   *   "此刻 + 接下来"（见 HomeView 的三段式）。
   * · 「我的」换成「应用」：个人中心是账号事务，不是每天要点的动作；
   *   而作业 / 成绩 / 校园卡 / 空闲课表这些入口需要一个稳定的索引页。
   *
   * ⚠️ 未读站内信角标**不再挂在这里**（原第 4 项带 badge: unread）。
   *    它迁到了顶栏头像（.brand-badge）与应用页的个人中心卡片：
   *    站内信是管理员回复与数据变动的唯一送达渠道，底栏没有「我的」之后，
   *    如果不在头像上给信号，"主动提醒"就退化成"进设置才看得到"。
   *    读完后立即消失的链路不变：MessageCenter → ProfileView → App.handleUnreadChanged。 */
  const navItems: { key: Tab; label: string; icon: React.ReactNode; badge?: number }[] = [
    { key: 'home', label: '首页', icon: <IconHome size={22} /> },
    { key: 'schedule', label: '课表', icon: <IconSchedule size={22} /> },
    { key: 'ddl', label: 'DDL', icon: <IconList size={22} /> },
    { key: 'apps', label: '应用', icon: <IconGrid size={22} /> }
  ]

  /** 结束新手指引：点「开始使用」与按返回键走同一条路径，避免跳过的人下次登录又被拦一次 */
  const finishOnboarding = useCallback(async () => {
    setShowOnboarding(false)
    try {
      await markOnboarded()
      setUser((prev) => (prev ? { ...prev, onboarded: 1 } : prev))
    } catch {
      /* 引导已关闭，标记失败不影响使用，下次登录可能再弹一次 */
    }
  }, [])

  /**
   * 一键导入课表：新手指引第二步、首页空课表引导卡、游客被拦下后补开，都走这里。
   *
   * 为什么由 App 直接渲染 CourseMisImport，而不是切到课表页再发一次性信号：
   * 引导层（以及 Modal、UseBackStep 管理的浮层）关闭时会 `history.back()` 撤销自己压入的
   * 历史条目，随之而来的 hashchange 会把 tab 从 schedule 重设回 home ——
   * 刚切过去的课表页当场被卸掉，用户看到的是"点了导入没有任何反应"。
   * 弹窗由 App 渲染就没有这个问题：它不依赖当前 tab，关掉引导也不影响它。
   */
  function startImportCourses() {
    if (showOnboarding) void finishOnboarding()
    if (!requireLogin('mis')) return
    setMisImportOpen(true)
  }

  /* 移动端返回：按打开顺序逐层回退（管理/设置/个人中心/应用子页/新手指引），
     最上层不退出应用。弹层类（Modal / 课程表单…）在各自组件内部注册；
     个人中心的子页（消息 / 反馈…）由 ProfileView 内部注册，这里不管。

     ⚠️ 注册顺序 = 压栈顺序的兜底。后注册的先出栈，所以这里把「更浅的一层」
        写在前面：「应用子页」先于「个人中心」。两者同时打开时（进入某个应用后
        点顶栏头像进个人中心），实际压栈顺序由打开时机决定，但声明顺序与
        "个人中心 → 应用页"的回退方向一致，读代码的人不会看反。 */
  useBackStep(showAdmin, () => setShowAdmin(false))
  useBackStep(showSettings, () => setShowSettings(false))
  useBackStep(showShare, () => setShowShare(false))
  useBackStep(showCouple, () => setShowCouple(false))
  /* 应用子页：返回键回目录，而不是直接回主界面 —— 与用户的空间感一致。
     改造前这条**根本没有注册**（AppShell 的注释提到 useBackStep，实际没调用），
     靠 App 层的根守卫兜底，表现为"按返回直接弹再按一次退出"。 */
  useBackStep(tab === 'apps' && appPage !== null, () => setAppPage(null))
  /* 个人中心覆盖层：漏掉这一条的后果不是"返回没反应"，而是**直接退出应用** ——
     armRootBackGuard 会把它当成根层返回，弹出「再按一次退出」。 */
  useBackStep(showProfile, () => setShowProfile(false))
  /* 新手指引是全屏浮层，不注册的话返回键会被最上层守卫吞掉 —— 用户既退不出也关不掉浮层，
     看起来就是"按返回没反应"。这里让返回等价于「开始使用」（跳过引导）。 */
  useBackStep(showOnboarding, () => void finishOnboarding())

  /* 页面内左缘右滑兜底：系统手势（Android 全面屏 / iOS 边缘）不接管边缘时才由它接手，
     两者互斥，不会同一次滑动触发两次返回。详见 lib/back.ts。 */
  useEdgeSwipeBack()

  /* 把顶栏实测高度写进 --topbar-h，供吸顶元素（详情页返回栏 / 评论输入条）算 top。
     为什么不用纯 CSS：顶栏高度里含 env(safe-area-inset-top)，刘海机 47px、普通机 0，
     而且昵称长短会让内容换行改变高度。只有实测才能在所有机型上都对齐。
     ResizeObserver 而非 resize 事件：顶栏高度也会因字体加载、横竖屏、折叠屏展开而变化，
     这些都不触发 window.resize。 */
  const topbarRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = topbarRef.current
    if (!el) return
    const apply = () => {
      const h = Math.round(el.getBoundingClientRect().height)
      if (h > 0) document.documentElement.style.setProperty('--topbar-h', `${h}px`)
    }
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    return () => ro.disconnect()
  }, [user])

  /* 最上层再返回：只有在 App 壳提供了退出桥时才做「再按一次退出」。
     浏览器里无法关闭标签页（也不该关），保持静默吞掉即可，不要假装能退出。 */
  const exitArmedRef = useRef(false)
  useEffect(() => {
    if (!user) return
    armRootBackGuard(() => {
      const bridge = (window as unknown as { BjtuApp?: { exit?: () => void } }).BjtuApp
      if (!bridge?.exit) return true
      if (exitArmedRef.current) {
        bridge.exit() // 第二次：真正退出（返回值已无意义，不再补历史）
        return false
      }
      exitArmedRef.current = true
      showToast('再按一次退出')
      setTimeout(() => {
        exitArmedRef.current = false
      }, 2000)
      return true
    })
  }, [user, showToast])

  /* 网络与离线能力。
     ⚠️ 这两个 hook 必须放在下面的提前 return **之前**。
        App 有 3 个渲染阶段：booted=false → user=null → user 就绪。若写在 `if (!user) return`
        之后，前两个阶段根本执行不到它们，第三阶段 hook 数量突然从 N 变成 N+2，
        React 会抛 "Rendered more hooks than during the previous render" 并卸载整棵树 ——
        表现就是首屏"加载中"闪一下后整页变成深色空白（body 背景还在，但 #root 空了）。
        这个现象极易被误诊成"Service Worker 缓存坏了 / JS 没加载"。
        常驻防护见 scripts/test-hook-order.mts（已接入 verify.mjs）。 */
  const isOnline = useOnlineStatus()
  const offlineCapable = useOfflineCapable()

  if (!booted) {
    /* 与 web/index.html 里 #root 内的静态骨架是**同一个东西**（BootShell 与那段
       标记同构）。HTML 到达时浏览器画的是静态那份；React 接管后再画这份。
       此前这里是一行「加载中…」，问题在于：静态骨架画出来之后 JS 一执行，
       屏幕会先退化成一行灰字、再变成骨架、最后才是内容 —— 三次跳变，
       每次都像"页面重载了"。同一个外壳就不会有这种回退。 */
    return <BootShell />
  }

  /* 暂时性启动失败（限流 / 5xx / 断网）：**保留本地 token**，只提示重试。
     绝不能落到下面的 AuthView —— 那会让用户以为"我的账号被退出了"，
     而实际上他只是遇到了一次网络抖动。 */
  if (bootFailure && !user && !forceLogin) {
    return (
      <div className="auth-screen" style={{ justifyContent: 'center', textAlign: 'center' }}>
        <div style={{ fontSize: 40, marginBottom: 4 }}>📡</div>
        <h1 style={{ fontSize: 19, margin: '0 0 8px' }}>暂时没能加载</h1>
        <p style={{ color: 'var(--text-2)', fontSize: 13.5, margin: '0 0 6px', lineHeight: 1.65 }}>
          {bootFailure.message}
        </p>
        <p style={{ color: 'var(--text-3)', fontSize: 12.5, margin: '0 0 18px' }}>{BOOT_REASSURANCE}</p>
        <button
          className="btn btn-primary"
          style={{ width: '100%' }}
          onClick={() => {
            setBootFailure(null)
            setBooted(false)
            setBootRetryKey((k) => k + 1)
          }}
        >
          重试
        </button>
        <button
          className="btn btn-ghost"
          style={{ width: '100%', marginTop: 10 }}
          onClick={() => {
            /* 用户明确要求换号：这时才清会话，属于用户自己的选择。
               评审 H5：Cookie 前端删不掉，必须让服务端回 Set-Cookie 才能真清 ——
               否则"以为换了号，下次刷新又自动登录成原来那个"。
               同时置 forceLogin 让启动流程**不要**再自动签发游客 —— 否则用户
               会静默变成游客直接进主界面，压根看不到登录页。 */
            void logout().catch(() => {})
            clearToken()
            clearUserSnapshot()
            rotateLocalSessionScope()
            /* 切号也是身份变更：作用域刚换过，必须让 SW 立刻跟着换桶（评审 S-01）。
               这里**不能**等 purgeApiCaches —— 此路径的目标是尽快跳到登录页，
               残留的旧桶条目由 SW 在收到这次 SESSION_SCOPE 后自行清掉
               （见 sw.js 的 purgeOtherBuckets）。 */
            syncSwScope()
            setBootFailure(null)
            setForceLogin(true)
          }}
        >
          使用其他账号登录
        </button>
      </div>
    )
  }

  /* !user 现在只发生在一种情况：**游客账号也拿不到**（断网 / 被限流 / 隐私模式禁 localStorage）。
     正常访客启动时会静默拿到游客身份，走下面的主界面。 */
  if (!user) {
    return <AuthView onAuthed={handleAuthed} />
  }

  const isGuest = !!user.isGuest

  return (
    <div className="app">
      <div className="topbar" ref={topbarRef}>
        {/* 顶栏头像 = 个人中心入口（2026-12-02 改版）。
            个人中心从底栏 tab 降级为覆盖层后，这里是它最主要、也最容易找到的入口；
            另一处在应用页顶部的个人中心卡片。
            未读站内信角标跟着头像走：底栏不再有「我的」，头像角标是唯一的常驻信号。
            aria-label 里带上未读数，读屏用户不靠视觉也能知道有几条。 */}
        <button
          className="brand"
          onClick={openProfile}
          aria-label={unread > 0 ? `个人中心（${unread} 条未读）` : '个人中心'}
          title="个人中心"
        >
          <span className="brand-avatar-wrap">
            {user.avatar ? (
              <img className="brand-avatar" src={user.avatar} alt={user.nickname || user.username} />
            ) : (
              <span className="brand-avatar-fallback">{initialOf(user.nickname || user.username)}</span>
            )}
            {/* key 挂数字：未读数一变就重挂载，入场动画自动重播（与底栏角标同一手法）。
                上限写 99+ 而不是 9+：头像是 34px，两位数仍放得下。 */}
            {unread > 0 && (
              <span className="brand-badge" aria-hidden="true" key={unread}>
                {unread > 99 ? '99+' : unread}
              </span>
            )}
          </span>
          <span className="brand-text">
            <span className="brand-name">
              {user.nickname || user.username}
              {/* 游客账号的昵称本身就是「游客」（服务端建号时写死的），
                  再挂一枚「游客」小标签就会变成「游客 游客」。
                  只在用户改过昵称之后才需要这枚标签去提示身份。 */}
              {isGuest && user.nickname !== '游客' && <span className="guest-chip">游客</span>}
            </span>
            {/* 游客态把副标题改成一句说明，承担"告诉用户数据现在只在这台设备上"的职责 */}
            <span className="brand-sub">{isGuest ? '未登录 · 数据待保存' : '个人中心'}</span>
          </span>
        </button>
        {isGuest && (
          <button className="guest-login-btn" onClick={() => setLoginPrompt({ reason: '登录后课表、DDL、考试都会保存到你的账号，换设备也能看到。' })}>
            登录 / 注册
          </button>
        )}
        {!isGuest && (
          <SyncStatusButton
            state={autoState}
            syncing={autoBusy}
            onRetry={handleSyncRetry}
            onMisVerify={handleMisVerify}
            onCaptchaVerify={handleCaptchaVerify}
          />
        )}
      </div>

      {!isOnline && (
        <div
          role="status"
          style={{
            /* 必须用主题里真实存在的变量：--warn-soft / --warn 在深浅两套主题下都有定义，
               而临时编造的 --warn-bg 之类并不存在，只能靠硬编码兜底 —— 浅色主题下会很难看。 */
            background: 'var(--warn-soft)',
            color: 'var(--warn)',
            borderBottom: '1px solid var(--warn)',
            padding: '7px 14px',
            fontSize: 12,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 6,
            fontWeight: 500
          }}
        >
          <span>📡</span>
          <span>
            {offlineCapable
              ? '离线模式 · 显示的是上次缓存的数据，修改需联网后才会保存'
              : '当前没有网络连接 · 联网后即可继续使用'}
          </span>
        </div>
      )}

      {/* Web 端版本新功能提示：仅在发版版本号变化时展示一次，不弹冷启动重导提示 */}
      {!showOnboarding && !releaseSeen && (
        <ReleaseNoticeBar
          onDismiss={() => {
            markReleaseNoticeSeen()
            setReleaseSeen(true)
          }}
        />
      )}

      {/* 自动更新报告：只在服务端记录了真实数据变化时显示一次，关闭即打标已读。 */}
      {!isGuest && updateReport && (
        <UpdateReportBar
          report={updateReport}
          onDismiss={dismissUpdateReport}
          onRefreshView={handleRefreshFromReport}
        />
      )}

      {/* 账号信息自动更新：陈旧提示条（非模态、不抢焦点）。
          关闭只隐藏本次（writeStaleDismissed 不改服务端 STALE），下次进入仍会显示。 */}
      {!isGuest && autoState && !staleDismissed && autoState.staleIds.length > 0 && (
        <StaleNoticeBar
          state={autoState}
          busy={autoBusy}
          onRefresh={handleStaleRefresh}
          onDismiss={() => {
            writeStaleDismissed(true)
            setStaleDismissed(true)
          }}
        />
      )}

      {showSettings ? (
        <div className="content anim-content" key="settings">
          <Page title="设置页出了点问题">
            <SettingsView
              settings={settings}
              onBack={() => setShowSettings(false)}
              onSaved={(s) => {
                setSettings(s)
                showToast('设置已保存')
                /* s 就是刚保存的最新设置，无需再打一跳 getSettings（评审 C6） */
                handleMutated()
              }}
              /* 切换当前学期后：课表/本周/月视图都要按新学期重新取数，
                 handleMutated({ settings: true }) 会 bump refreshKey 并重取 settings，正好覆盖 */
              onTermChanged={() => {
                showToast('已切换学期')
                handleMutated({ settings: true })
              }}
              onLogout={handleLogout}
            />
          </Page>
        </div>
      ) : showAdmin ? (
        <div className="content anim-content" key="admin">
          <Page title="管理页出了点问题">
            <AdminView currentUser={user} onBack={() => setShowAdmin(false)} />
          </Page>
        </div>
      ) : showShare ? (
        <div className="content anim-content" key="share">
          <Page title="空闲课表页出了点问题">
            <ShareView
              onBack={() => setShowShare(false)}
              onToast={showToast}
              onRequireLogin={() => requireLogin('share')}
            />
          </Page>
        </div>
      ) : showCouple ? (
        <div className="content anim-content" key="couple">
          <Page title="情侣课表页出了点问题">
            <CoupleView
              onBack={() => setShowCouple(false)}
              onToast={showToast}
              onRequireLogin={() => requireLogin('couple')}
              onMutated={handleMutated}
              initialTab={coupleInitialTab}
            />
          </Page>
        </div>
      ) : showProfile ? (
        /* 个人中心覆盖层（2026-12-02 改版）：从"底栏目的地"变成"账号事务的覆盖层"，
           与设置页、管理后台同级 —— 打开时隐藏底栏、压一条历史，返回键先关它。

           ⚠️ 渲染优先级必须排在 showShare / showCouple **之后**：
           从个人中心点「空闲课表」「情侣课表」时，两个状态会同时为真，
           只有让子页胜出才能真的打开；顺序反过来的表现是
           「点了情侣课表，画面纹丝不动」——因为个人中心又把它盖住了。 */
        <div className="content anim-content" key="profile">
          <Page title="个人中心出了点问题">
            <ProfileView
              user={user}
              onBack={() => setShowProfile(false)}
              onSaved={handleProfileSaved}
              onLogout={handleLogout}
              onToast={showToast}
              onOpenAdmin={() => setShowAdmin(true)}
              onOpenCouplePlans={() => {
                if (!requireLogin('couple')) return
                setCoupleInitialTab('plan')
                setShowCouple(true)
              }}
              /* 「全部应用」：先关覆盖层再切 tab。顺序反了会看到一帧空白 ——
                 覆盖层还盖在上面，底下 tab 已经换掉了。 */
              onOpenApps={() => {
                setShowProfile(false)
                setTab('apps')
                setAppPage(null)
              }}
              onOpenMailbox={() => openAppEntry({ id: 'mailbox' })}
              onUnreadChanged={handleUnreadChanged}
              onRequireLogin={() => {
                setLoginPrompt({ reason: '登录后课表、DDL、考试都会保存到你的账号，换设备也能看到。' })
              }}
            />
          </Page>
        </div>
      ) : (
        <div
          className="content anim-content"
          key={tab}
          data-nav-dir={navMotion.dir}
          style={{ '--nav-shift': `${navMotion.shift}px` } as React.CSSProperties}
        >
          {/* fallback 按当前 tab 选骨架：四个 tab 都是懒加载的，切过去时要等一次
              chunk 下载。空白几百毫秒会被当成"点了没反应"，骨架屏则和内容同构。
              「应用」用默认的空块（PageFallback）：目录页没有数据请求、chunk 也小，
              画一个与内容不同构的假骨架反而会闪一下。 */}
          <Page
            title="这一页出了点问题"
            fallback={
              tab === 'schedule' ? (
                <ScheduleSkeleton />
              ) : tab === 'ddl' ? (
                <TaskListSkeleton rows={5} />
              ) : tab === 'apps' ? (
                <PageFallback />
              ) : (
                <HomeSkeleton />
              )
            }
          >
          {tab === 'home' && (
            <HomeView
              settings={settings}
              refreshKey={refreshKey}
              onMutated={handleMutated}
              onEditTask={openEditTask}
              onEditCourse={openEditCourse}
              onGotoSchedule={() => setTab('schedule')}
              onGotoDDL={() => setTab('ddl')}
              /* 空课表引导：直接走「课表导入」（默认智慧课程平台），
                 不把用户丢到课表页再自己找按钮。 */
              onImportCourses={startImportCourses}
              /* 手动加一条 DDL 游客也能用（游客库同样能存，登录后再合并），
                 与 DDL 页的「新建」同一条路径，不做登录拦截。 */
              onNewTask={openNewTask}
              onToast={showToast}
            />
          )}
          {tab === 'schedule' && (
            <ScheduleView
              settings={settings}
              refreshKey={refreshKey}
              onMutated={handleMutated}
              onEditTask={openEditTask}
              onEditCourse={openEditCourse}
              onOpenCourseDetail={(c) =>
                setDetailSubject({ source: 'course', course: c, termId: settings?.currentTermId })
              }
              onAddCourse={openNewCourse}
              onImportPhoto={() => {
                /* 拍照导入要花钱（视觉大模型按次计费）→ 游客先登录 */
                if (!requireLogin('photo')) return
                setPhotoImportOpen(true)
              }}
              onOpenSettings={() => setShowSettings(true)}
              /* 课表页自己的「课表导入」按钮也交给 App 层的同一个弹窗：
                 这里必须经过 requireLogin，游客会在登录完成后由 finishAuthFlow 补开。 */
              onOpenMisImport={() => startImportCourses()}
              /* 「空闲课表」不再从这里进（2026-12-02）：它已迁入应用目录的「工具」分组，
                 课表页顶部只保留一个「更多」。同一个功能三个入口正是本轮要清掉的重复。 */
              onToast={showToast}
            />
          )}
          {tab === 'ddl' && (
            <DDLView
              refreshKey={refreshKey}
              onMutated={handleMutated}
              onEditTask={openEditTask}
              onAddTask={openNewTask}
              onToast={showToast}
              autoOpenImport={autoImport === 'exam' ? 'exam' : null}
              onAutoOpenHandled={() => setAutoImport(null)}
              onRequireLogin={() => requireLogin('exam')}
            />
          )}
          {tab === 'apps' && (
            /* 应用目录是 tab 首页；点进某个应用后是 **tab 内的二级页**（底栏保持显示）。
               这是与改版前最大的体验差异：进到作业/成绩页面后，仍然可以直接切到课表
               或 DDL，不必先「返回目录 → 再切」。 */
            appPage ? (
              <AppEntryHost
                entryId={appPage}
                onBack={() => setAppPage(null)}
                onToast={showToast}
                refreshKey={refreshKey}
                onMutated={handleMutated}
                onOpenGradeEval={(grade: Grade) => setDetailSubject({ source: 'grade', grade })}
              />
            ) : (
              <AppsView
                user={user}
                unread={unread}
                onOpenProfile={openProfile}
                isGuest={!!user?.isGuest}
                onRequireLogin={() => {
                  setPendingAction(null)
                  setLoginPrompt({ reason: '登录后即可使用成绩、作业、课件等需要学校账号的功能。' })
                }}
                onOpen={(entry) => {
                  /* external 条目（空闲课表 / 情侣课表）：点开的是一整页（ShareView /
                     CoupleView），不走 AppEntryHost 的内部子页 —— 它们没有"子页头部 +
                     返回目录"这种形态，硬套只会渲染成空白。
                     需要登录的引导与其余应用同一策略：先弹登录层，登录后由
                     finishAuthFlow 自动续跑（pendingAction = share / couple）。 */
                  if (entry.external) {
                    if (entry.id === 'freeschedule') {
                      if (!requireLogin('share')) return
                      setShowShare(true)
                      return
                    }
                    if (entry.id === 'couple') {
                      if (!requireLogin('couple')) return
                      setCoupleInitialTab(undefined)
                      setShowCouple(true)
                      return
                    }
                  }
                  /* 需要登录的功能：游客点按先引导登录（与课表导入、空闲课表同一策略）。
                     真正的拦截在服务端 requireRealUser，这里只是引导。 */
                  if (entry.needLogin && user?.isGuest) {
                    setPendingAction(null)
                    setLoginPrompt({ reason: `「${entry.title}」需要学校账号才能使用，登录后即可打开。` })
                    return
                  }
                  openAppEntry(entry)
                }}
              />
            )
          )}
          </Page>
        </div>
      )}

      {!showSettings && !showAdmin && !showShare && !showCouple && !showProfile && (
        <NavBar
          items={navItems}
          active={tab}
          onChange={(k) => {
            const next = k as Tab
            /* 从应用子页切走时把 appPage 归零：否则返回栈里那条「应用子页」
               会一直挂着，用户在课表页按返回键会莫名其妙被设成 null 而不退出。 */
            if (next !== 'apps') setAppPage(null)
            setTab(next)
          }}
          onActiveReselect={() => {
            // 再次点击当前 tab：重拉本页数据并回到顶部（当作"刷新"）
            setRefreshKey((k) => k + 1)
            window.scrollTo({ top: 0, behavior: 'smooth' })
          }}
        />
      )}

      {/* 下面这些浮层/表单都是懒加载的，必须各自包一层 Suspense：
          它们在事件回调里被 setState 打开，属于"同步输入引发的更新"，没有边界时
          React 会抛 "A component suspended while responding to synchronous input"。
          fallback 全部用 null：都是盖在内容之上的浮层，下载的几百毫秒里什么都不显示，
          比先闪一个空框再换成真内容稳。 */}
      {courseOpen && (
        <Suspense fallback={null}>
          <CourseForm settings={settings} initial={courseInitial} onSaved={handleMutated} onClose={closeCourse} />
        </Suspense>
      )}
      {detailSubject && (
        <Suspense fallback={null}>
          <CourseDetailModal
            subject={detailSubject}
            isGuest={isGuest}
            refreshTick={detailRefreshTick}
            onClose={() => setDetailSubject(null)}
            onEditCourse={openEditCourse}
            onOpenEvaluate={(data, preselectTeacher) =>
              setEvalModalTarget({ data, initialTeacher: preselectTeacher })
            }
            onOpenTeacher={(teacherName, initialCourseKey) =>
              setTeacherModalTarget({ teacherName, initialCourseKey })
            }
            onRequireLogin={() => {
              pendingEvalSubjectRef.current = detailSubject
              requireLogin('eval')
            }}
            onToast={showToast}
          />
        </Suspense>
      )}
      {/* 教师口碑必须先于评价表单渲染：两个浮层 z-index 相同，后挂载者在上，
          编辑表单要盖住口碑弹窗，否则用户看不到提交按钮。 */}
      {teacherModalTarget && (
        <Suspense fallback={null}>
          <TeacherReviewsModal
            teacherName={teacherModalTarget.teacherName}
            initialCourseKey={teacherModalTarget.initialCourseKey}
            refreshTick={teacherRefreshTick}
            onEditMine={(data, teacherKey) =>
              setEvalModalTarget({ data, initialTeacher: teacherKey })
            }
            onClose={() => setTeacherModalTarget(null)}
            onToast={showToast}
          />
        </Suspense>
      )}
      {evalModalTarget && (
        <Suspense fallback={null}>
          <EvaluationModal
            data={evalModalTarget.data}
            initialTeacher={evalModalTarget.initialTeacher}
            onClose={() => setEvalModalTarget(null)}
            onSaved={(res) => {
              setEvalModalTarget(null)
              setDetailRefreshTick((t) => t + 1)
              setTeacherRefreshTick((t) => t + 1)
              showToast(res.scoreBand ? '评价已保存，已自动附带成绩分段' : '评价已保存')
            }}
            onToast={showToast}
          />
        </Suspense>
      )}
      {taskOpen && (
        <Suspense fallback={null}>
          <TaskForm settings={settings} initial={taskInitial} onSaved={handleMutated} onClose={closeTask} onToast={showToast} />
        </Suspense>
      )}
      {/* 课表导入弹窗：挂在 App 层，新手指引、本周页空态卡、课表页按钮共用同一个。
          它自带 Modal（Portal 到 body），不受当前 tab 与浮层层级影响。 */}
      {misImportOpen && (
        <Suspense fallback={null}>
          <CourseMisImport
            onClose={() => setMisImportOpen(false)}
            onImported={(opts) => {
              setMisImportOpen(false)
              handleMutated(opts)
              showToast('课程已导入')
            }}
          />
        </Suspense>
      )}

      {photoImportOpen && (
        <Suspense fallback={null}>
          <CoursePhotoImport
            onStartBackground={(jobId) => claimRecog(jobId)}
            onClose={() => setPhotoImportOpen(false)}
          />
        </Suspense>
      )}

      {/* 课表页后台识别悬浮球：仅当存在活跃识别任务时渲染（本就在 schedule 页显示） */}
      {recogJob && tab === 'schedule' && (
        <Suspense fallback={null}>
          <RecogFab
            job={recogJob}
            onClick={() => {
              // 识别完成（有结果）→ 点开确认导入
              if (recogJob.status === 'done' && recogJob.result) setFabReviewOpen(true)
              // 识别失败 → 提示原因并收尾悬浮球
              else if (recogJob.status === 'failed') {
                showToast(recogJob.error || '识别失败，请重试')
                dismissRecog()
              }
              // 识别中：点击无操作（仅展示进度）
            }}
            onDismiss={dismissRecog}
          />
        </Suspense>
      )}

      {/* 悬浮球点开：核对识别结果并覆盖导入；导入成功后清掉后台任务。
          PhotoReviewModal 现在是懒加载的，必须包 Suspense —— 否则首次打开会抛
          "A component suspended while responding to synchronous input"。
          fallback 用 null：这是浮层，加载几百毫秒期间什么都不显示比闪一下空白更稳。 */}
      {fabReviewOpen && recogJob?.result && (
        <Suspense fallback={null}>
          <PhotoReviewModal
            result={recogJob.result}
            onImported={() => {
              handleMutated()
              showToast('课程已导入')
              setFabReviewOpen(false)
              dismissRecog()
            }}
            onClose={() => {
              setFabReviewOpen(false)
              // 完成查看：用户不再需要悬浮球时收尾（若 job 已 done）
              dismissRecog()
            }}
          />
        </Suspense>
      )}

      {/* 读屏播报（评审 U-12）：此前 .toast 只是一个会自己消失的 div，没有任何
          role/aria-live —— 读屏用户完全听不到"已保存""导入失败"这类反馈，
          而这些提示恰好是**唯一**的操作结果告知（没有其他可聚焦的提示元素）。

          ⚠️ 为什么改成常驻空容器，而不是直接给 .toast 加 aria-live：
          live region 必须在**文字出现之前**就已经存在于可访问性树里。若整块
          （含 live region 本身）在文字出现时才插入 DOM，部分读屏（VoiceOver、
          部分 NVDA 版本）不会播报，等于什么都没做。所以外层常驻、内层照旧。

          role="status" 本身隐含 aria-live="polite" + aria-atomic="true"，
          这里显式写全是为了兼容只认属性的老读屏；polite 而非 assertive 是因为
          这些提示不打断用户当前阅读（没有"必须立刻中断"的场景）。
          .toast 是 position:fixed，脱离文档流，所以外层容器尺寸为 0，不占布局。 */}
      <div role="status" aria-live="polite" aria-atomic="true">
        {toast && (
          <div key={toast} className={`toast${toastLeaving ? ' leaving' : ''}`}>
            {toast}
          </div>
        )}
      </div>

      {/* 游客点了需要登录的入口 → 就地弹登录层，登录完成后原动作自动继续（见 finishAuthFlow） */}
      {loginPrompt && (
        <Suspense fallback={null}>
          <LoginSheet
            reason={loginPrompt.reason}
            onAuthed={handleAuthed}
            onClose={() => {
              setLoginPrompt(null)
              setPendingAction(null) // 用户放弃了这个动作，别在他下次登录时突然弹出来
            }}
          />
        </Suspense>
      )}

      {/* 登录后双方都有数据：必须让用户选，不能替他决定（覆盖会删掉他账号里已有的课表） */}
      {claimDialog && (
        <Modal open title="保留未登录期间的数据？" onClose={cancelClaim}>
          <p className="subpage-lead" style={{ marginBottom: 12 }}>
            你在未登录期间有 {claimDialog.guest.courses} 门课程、{claimDialog.guest.tasks} 条 DDL
            {claimDialog.guest.exams > 0 ? `、${claimDialog.guest.exams} 场考试` : ''}，
            而当前账号里已有 {claimDialog.target.courses} 门课程、{claimDialog.target.tasks} 条 DDL。
          </p>
          <div className="claim-options">
            <button className="claim-option primary" onClick={() => void resolveClaim('merge')}>
              <strong>合并保留</strong>
              <span>两边的课程与 DDL 都留下，重复的自动去重（推荐）</span>
            </button>
            <button className="claim-option" onClick={() => void resolveClaim('replace')}>
              <strong>用未登录期间的数据覆盖</strong>
              <span>清空当前账号已有的课程、DDL 与考试，换成刚才那份</span>
            </button>
            <button
              className="claim-option"
              onClick={() => {
                if (window.confirm('确定不保留未登录期间的数据吗？未登录期间记录的课程与 DDL 将被丢弃。')) {
                  void resolveClaim('discard')
                }
              }}
            >
              <strong>不用了</strong>
              <span>保留当前账号原样，丢弃未登录期间的数据</span>
            </button>
          </div>
        </Modal>
      )}

      {showOnboarding && user && (
        <Suspense fallback={null}>
          <OnboardingGuide
            nickname={user.nickname}
            onDone={finishOnboarding}
            onImportCourses={startImportCourses}
          />
        </Suspense>
      )}
    </div>
  )
}
