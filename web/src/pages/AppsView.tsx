/**
 * 「应用」页 —— 功能目录，**底栏第 4 格**（2026-12-02 UI 改版）。
 *
 * 信息架构照搬参考仓库的 `AppSection` 目录模型（学习 / 校园服务 / 工具），
 * 但**不照搬**它的底栏可配置模型：我们是 Web，底栏固定 4 项不开放配置。
 *
 * 改版前后的层级差异（这不是换皮，是重新划线）：
 *   改版前：底栏是 本周/课表/DDL/我的，「应用」是从「我的」里点开的全屏子页，
 *           所以这一页有返回箭头、且进入具体应用后底栏整体消失。
 *   改版后：底栏是 首页/课表/DDL/应用，「应用」本身就是目的地；
 *           具体应用是**tab 内的二级页**，底栏保持显示（见 App.tsx 的渲染分支）。
 *
 * 为什么要有搜索：
 * 目前 16 个条目一屏放得下，但目录只会越来越长（每加一个校园子系统就 +1）。
 * 等到 20+ 再补搜索，用户已经养成"翻着找"的习惯了。现在加成本几乎为零。
 */
import { useMemo, useState } from 'react'
import type { User } from '../types'
import { APP_ENTRIES, groupedEntries, type AppEntry } from '../lib/appRegistry'
import AppTile from '../components/AppTile'
import AppState from '../components/apps/AppState'
import ProfileEntryCard from '../components/ProfileEntryCard'
import { IconSearch, IconClose } from '../icons'

interface AppsViewProps {
  onOpen: (entry: AppEntry) => void
  /** 当前用户（顶部个人中心卡片展示头像/昵称/游客态） */
  user: User
  /** 未读站内信数：与顶栏头像共用同一份数据，两处必须一致 */
  unread: number
  /** 点个人中心卡片 → 打开覆盖层 */
  onOpenProfile: () => void
  /** 游客点受保护功能时的统一引导 */
  onRequireLogin?: () => void
  isGuest?: boolean
}

export default function AppsView({ onOpen, user, unread, onOpenProfile, onRequireLogin, isGuest }: AppsViewProps) {
  const [q, setQ] = useState('')

  const groups = useMemo(() => {
    const kw = q.trim().toLowerCase()
    if (!kw) return groupedEntries()
    const hit = APP_ENTRIES.filter(
      (e) => e.title.toLowerCase().includes(kw) || e.subtitle.toLowerCase().includes(kw)
    )
    return groupedEntries(hit)
  }, [q])

  const total = groups.reduce((n, g) => n + g.items.length, 0)

  return (
    <div className="apps-view">
      {/* 标题按 tab 页的写法（.page-title）：这一页现在就是底栏第 4 格，
          没有"返回"的概念。返回箭头必须删掉 —— 留着它指向的上一层已经不存在了。 */}
      <div className="page-title" style={{ margin: '14px 2px 2px' }}>应用</div>

      {/* 个人中心入口卡（2026-12-02）：个人中心降级为覆盖层后，这里是它最主要的入口
          （另一处是顶栏头像）。放在标题之下、搜索之上 —— 它是"账号"，不是"功能"，
          搜索框搜的是下面的应用目录，所以卡片必须排在搜索之前。 */}
      <ProfileEntryCard user={user} unread={unread} onOpen={onOpenProfile} />

      <div className="apps-search">
        <IconSearch size={17} />
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索功能"
          aria-label="搜索功能"
        />
        {q && (
          <button type="button" className="apps-search-clear" onClick={() => setQ('')} aria-label="清空">
            <IconClose size={15} />
          </button>
        )}
      </div>

      {isGuest && (
        <button type="button" className="apps-guest-tip" onClick={onRequireLogin}>
          用学号登录后，成绩、作业、课件等需要用学校账号的功能才会开放
        </button>
      )}

      {total === 0 ? (
        <AppState
          kind="empty"
          title={`没有匹配「${q}」的功能`}
          hint="试试更短的关键词，或清空搜索看全部功能。"
        >
          <button type="button" className="btn btn-ghost btn-sm app-state-btn" onClick={() => setQ('')}>
            清空搜索
          </button>
        </AppState>
      ) : (
        groups.map((g) => (
          <section key={g.meta.key} className="apps-group">
            <div className="profile-section-title">
              {g.meta.title}
              {/* 搜索时能看到每组还剩几个，比只列标题更有用 */}
              {q.trim() && <span className="apps-group-count">{g.items.length}</span>}
            </div>
            <div className="app-grid">
              {g.items.map((e) => (
                <AppTile key={e.id} entry={e} onClick={onOpen} />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  )
}
