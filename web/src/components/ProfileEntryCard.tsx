/**
 * 「应用」页顶部的个人中心入口卡（2026-12-02 改版新增）。
 *
 * 为什么单独写一张卡，而不是复用 ProfileView 的顶部区块：
 * ProfileView 的 `.profile-user` 带着换头像（文件选择）、改昵称（内联输入）、
 * 移除头像三个交互，塞进目录页会又重又不合语义 —— 用户在这里只是"想去账号页"。
 * 所以这张卡是**只读**的：头像、昵称、身份/未读数，点整卡进个人中心。
 *
 * 未读数与顶栏头像共用同一份数据（App 的 unread），保证三处一致：
 * 顶栏头像、应用页这张卡、消息列表。
 */
import type { User } from '../types'
import { initialOf } from '../lib/avatar'
import { IconChevronRight } from '../icons'

interface ProfileEntryCardProps {
  user: User
  unread: number
  onOpen: () => void
}

export default function ProfileEntryCard({ user, unread, onOpen }: ProfileEntryCardProps) {
  const name = user.nickname || user.username
  const isGuest = !!user.isGuest
  const role = isGuest ? '未登录 · 数据待保存' : user.role === 'admin' ? '管理员' : '同学'

  return (
    <button
      type="button"
      className="profile-entry-card"
      onClick={onOpen}
      aria-label={`个人中心${unread > 0 ? `（${unread} 条未读）` : ''}`}
    >
      {user.avatar ? (
        <img className="pec-avatar" src={user.avatar} alt={name} />
      ) : (
        <span className="pec-avatar pec-fallback">{initialOf(name)}</span>
      )}
      <span className="pec-main">
        {/* 不再叠「游客」小标签：游客账号的昵称本身就叫「游客」，
            再挂一枚 chip 会变成「游客 游客 / 游客·数据待保存」——
            同一件事在一行里说三遍。身份由下面那行副标题承担。 */}
        <span className="pec-name">{name}</span>
        <span className="pec-role">{role}</span>
      </span>
      {unread > 0 && (
        <span className="pec-badge" key={unread}>
          {unread > 99 ? '99+' : unread}
        </span>
      )}
      <IconChevronRight size={18} className="pec-go" />
    </button>
  )
}
