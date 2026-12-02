import { WEB_RELEASE_ITEMS, WEB_RELEASE_TITLE } from '../lib/releaseNotice'

interface ReleaseNoticeBarProps {
  onDismiss: () => void
}

export default function ReleaseNoticeBar({ onDismiss }: ReleaseNoticeBarProps) {
  return (
    <div className="release-notice" role="status">
      <div className="release-notice-head">
        <span className="release-notice-badge">新功能</span>
        <strong className="release-notice-title">{WEB_RELEASE_TITLE}</strong>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          style={{ marginLeft: 'auto' }}
          onClick={onDismiss}
        >
          知道了
        </button>
      </div>
      <ul className="release-notice-list">
        {WEB_RELEASE_ITEMS.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </div>
  )
}
