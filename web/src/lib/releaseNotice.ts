/**
 * Web 端轻量版本公告配置（仅在版本号切换时展示一次，不弹冷启动重导提示）。
 */
export const WEB_RELEASE_VERSION = '2026.11.30-eval'

export const WEB_RELEASE_TITLE = '新版上线：课程与授课老师匿名评价'

export const WEB_RELEASE_ITEMS: readonly string[] = [
  '课表日/周视图点击任意课程先打开课程详情，可查看同学口碑、切换教师评价或进入课程编辑',
  '「应用 → 成绩查询」新增评价入口，开课满 7 天后开放评价，结课出分后自动附带脱敏成绩分段（如 90+）',
  '全站强制匿名展示为「匿名同学」，支持点赞排序、敏感词拦截与举报审核'
]

const RELEASE_SEEN_KEY = 'bjtu.web.release.seen'

export function hasSeenReleaseNotice(): boolean {
  try {
    return localStorage.getItem(RELEASE_SEEN_KEY) === WEB_RELEASE_VERSION
  } catch {
    return true
  }
}

export function markReleaseNoticeSeen(): void {
  try {
    localStorage.setItem(RELEASE_SEEN_KEY, WEB_RELEASE_VERSION)
  } catch {
    /* 隐私模式忽略 */
  }
}
