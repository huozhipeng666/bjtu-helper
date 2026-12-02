/**
 * 新用户引导：首次注册登录（user.onboarded=0）后弹出一次，
 * 之后不再出现（点「开始使用」或「一键导入课表」都会 POST /api/auth/onboarded）。
 *
 * ## 为什么是两步
 *
 * 第二步「一键导入课表」才是这个引导真正要做的事：新账号的课表和 DDL 都是空的，
 * 只看一段功能介绍就「开始使用」，用户进去只会看到一屏 0，还得自己找导入入口。
 * 所以第一步讲清楚这里有什么，第二步直接把最关键的动作用一个按钮递到手上
 * （默认来源是智慧课程平台，见 CourseMisImport 的 SOURCE_ORDER）。
 *
 * 跳过永远是显式的、一键可达的：不诱导、不强制，符合最小打扰原则。
 *
 * ## 为什么这里要自己挂 focus trap（而不是复用 Modal）
 *
 * 本组件画的是整页卡片、不是 Modal 那种底部弹层，布局完全不同，硬套 Modal 会改观感。
 * 但它同样是「盖住整页、要求先处理完才能回到页面」的浮层：读屏不知道弹出了对话框、
 * Tab 会跑到被遮罩盖住的内容里、Esc 关不掉 —— 三个缺口必须补齐。
 * 所以只把 Modal 里那套焦点逻辑提炼成 lib/useFocusTrap 共用，三者（移入 / Tab 循环 /
 * 关闭后归还）与 Modal 完全同源，改一处不会只改半边。
 */
import { useId, useRef, useState } from 'react'
import { IconGrid, IconList, IconSchedule, IconHome, IconCheck, IconDownload, IconChevronLeft } from '../icons'
import { useFocusTrap } from '../lib/useFocusTrap'

interface OnboardingGuideProps {
  nickname: string
  /** 结束引导（跳过 / 已完成导入后返回） */
  onDone: () => void
  /** 第二步点「一键导入课表」：由 App 关闭引导并打开课表导入弹窗 */
  onImportCourses: () => void
}

const FEATURES = [
  {
    icon: <IconHome size={26} />,
    title: '首页 · 此刻与接下来',
    desc: '打开就能看到现在上什么课、还剩多久，以及接下来几天的课程、DDL 和考试。'
  },
  {
    icon: <IconSchedule size={26} />,
    title: '课表',
    desc: '支持「课表导入」（默认智慧课程平台，也可切本科教务，自动读课名/时间/教室/学分），也能拍照识别或手动添加。'
  },
  {
    icon: <IconList size={26} />,
    title: 'DDL',
    desc: '所有作业、考试、待办统一倒计时。点「一键添加考试信息」即可从教务直接抓考试并自动生成考试提醒。'
  },
  {
    icon: <IconGrid size={26} />,
    title: '应用',
    desc: '作业、成绩、考试安排、校园卡、空闲课表与情侣课表都收在这里。个人中心在右上角头像里。'
  }
]

export default function OnboardingGuide({ nickname, onDone, onImportCourses }: OnboardingGuideProps) {
  /** 1 = 功能介绍，2 = 导入课表 */
  const [step, setStep] = useState<1 | 2>(1)
  /**
   * 标题 id：靠 useId 保证多实例唯一（引导极少同时挂两份，但 id 手写撞车过就会很难查）。
   * 第一屏第二屏是两个不同的 <h2>，但同一时刻只有一个在 DOM 里，所以复用同一个 id 是安全的 ——
   * aria-labelledby 永远指向"当前真正渲染出来的那个标题"。
   */
  const titleId = useId()
  const overlayRef = useRef<HTMLDivElement>(null)
  /* Esc = 跳过引导，与「跳过，直接开始使用」按钮同义：键盘用户必须有一条明确出口，
     否则焦点被陷阱关在里面、Esc 又不响应时，整个应用对他们就是卡死的。 */
  useFocusTrap(true, overlayRef, onDone)

  return (
    <div
      className="onb-overlay"
      ref={overlayRef}
      /* 对话框语义三件套：
         role=dialog  让读屏说"对话框"而不是一坨普通文本；
         aria-modal  告诉读屏背后的页面暂时不可交互；
         aria-labelledby 指向当前标题，读屏会念出"欢迎语 / 一键导入课表"。
         刻意**不加** onClick 关闭：引导不是"点空白就该消失"的场景，
         误触关闭会让新用户永远错过导入课表这一步。 */
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      /* 容器本身可聚焦：万一卡片里暂时没有可聚焦元素，焦点也得有个落点（见 useFocusTrap ①） */
      tabIndex={-1}
    >
      <div className="onb-card">
        <div className="onb-badge">
          <span className="onb-badge-dot" />
          新手指引 · {step}/2
        </div>

        {step === 1 ? (
          <>
            <h2 className="onb-title" id={titleId}>{nickname ? `${nickname}，你好` : '你好'}</h2>
            <p className="onb-sub">交大小助手帮你管好课表、DDL 和考试。先认识一下这几个板块：</p>

            <div className="onb-list">
              {FEATURES.map((f) => (
                <div className="onb-item" key={f.title}>
                  <span className="onb-ico">{f.icon}</span>
                  <div className="onb-text">
                    <div className="onb-name">{f.title}</div>
                    <div className="onb-desc">{f.desc}</div>
                  </div>
                </div>
              ))}
            </div>

            <button className="btn btn-primary btn-block onb-cta" onClick={() => setStep(2)}>
              <IconDownload size={18} />
              下一步：导入课表
            </button>
            <button className="btn btn-ghost btn-block onb-skip" onClick={onDone}>
              跳过，直接开始使用
            </button>
          </>
        ) : (
          <>
            <h2 className="onb-title" id={titleId}>一键导入课表</h2>
            <p className="onb-sub">
              用学号和统一身份认证密码从<b>智慧课程平台</b>读取本学期课表，课名、时间、教室、学分自动填好，
              顺带把学期周次也对齐 —— 之后的「首页」立刻就是你自己的课和 DDL。
            </p>

            <div className="onb-import-note">
              <span className="onb-import-dot" />
              默认来源：智慧课程平台（可切换本科教务）
            </div>

            <button className="btn btn-primary btn-block onb-cta" onClick={onImportCourses}>
              <IconDownload size={18} />
              一键导入课表
            </button>
            <button className="btn btn-ghost btn-block onb-skip" onClick={onDone}>
              <IconCheck size={17} />
              先不导入，手动添加
            </button>
            <button className="onb-back-link" onClick={() => setStep(1)}>
              <IconChevronLeft size={15} />
              返回
            </button>
          </>
        )}

        <p className="onb-tip">导入、周次对齐、考试提醒的说明，随时可在「个人中心 → 帮助」里查看</p>
      </div>
    </div>
  )
}
