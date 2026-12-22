// [交大小助手 P1.4] 原生版内置更新日志：替换为交大小助手自己的版本记录（不再展示交大自由行上游的发布说明）。
package team.bjtuss.bjtuselfservice.shared.update

/** 一条更新：[title] 是发布说明里加粗的小标题，没有时为 null。 */
internal data class ChangelogItem(val title: String?, val body: String)
internal data class ChangelogSection(val title: String, val items: List<ChangelogItem>)
internal data class ChangelogRelease(val tag: String, val label: String, val sections: List<ChangelogSection>)

internal object BundledChangelog {
    val entries: List<ChangelogRelease> = listOf(
        ChangelogRelease("v2.0.4-p1.4", "2.0.4-p1.4", listOf(
            ChangelogSection("新增", listOf(
                ChangelogItem("右上角同步小圆圈", "首页不再在顶部显示横向进度条，改为右上角一个同步小圆圈：同步中转圈、完成显示对勾、有失败显示红点。点按小圆圈即可查看各来源的同步详情，详情里可以「立即同步」。"),
                ChangelogItem("应用页恢复设置入口", "「设置」重新出现在应用页的功能网格里，个人中心内的设置入口同样保留。"),
            )),
            ChangelogSection("优化", listOf(
                ChangelogItem("课程平台作业与课件读取", "参考交大小助手改造智慧教学平台免登录：握手跳转放行学校 SSO 域名（sso.bjtu.edu.cn 等）与 edu.cn 学校域名，跳数上限提高到 20；落到 SSO 登录页时提示会话过期而不是「安全通道不可用」。作业同步改为逐门课容错，并按 currentFlag 识别当前学期。"),
                ChangelogItem("DDL 页面精简", "去掉最上方的「待办 / 逾期 / 今日」统计三格和搜索框，保留 待办 / 逾期 / 已完成 / 全部 四个筛选、课程 / 类型 / 排序下拉，以及新建、从平台导入、按教学周批量、类型管理、清空已完成等入口。"),
                ChangelogItem("更新与关于改为交大小助手", "相关网页换成交大小助手官网（bjtuhelper.bond），相关仓库加入交大自由行 NEO（原版）、AIO（跨平台）与 KMP（上游）三个仓库，更新日志换成交大小助手的版本记录，应用图标同步换成交大小助手图标。"),
            )),
            ChangelogSection("修复", listOf(
                ChangelogItem("移除「小花台词」", "去掉「小花台词」设置入口、专属设置页与后台词库刷新，仅保留首页问候语（早上好 / 上午好 / 下午好 / 晚上好）。"),
                ChangelogItem("部分课程解析失败不再清空作业", "单门课或单一类型（作业 / 课程设计 / 实验报告）解析失败时，保留其他课程已拿到的作业；全部课程都失败时才按失败处理并保留本地缓存。"),
            )),
        )),
        ChangelogRelease("v2.0.4-p1.3", "2.0.4-p1.3", listOf(
            ChangelogSection("新增", listOf(
                ChangelogItem("课程表新样式", "课程表页面改为交大小助手样式，支持日视图与周视图切换，并保留今日高亮与周次切换。"),
                ChangelogItem("课程评价", "课表内可对课程打分并填写文字评价（评价数据已预留后端接口，当前仅保存在本机）。"),
                ChangelogItem("个人中心", "应用页顶部新增个人中心卡片，展示昵称与学号；设置入口迁入个人中心并保留原有原生设置页。"),
            )),
            ChangelogSection("优化", listOf(
                ChangelogItem("外观配色精简", "主题配色只保留交大小助手风格的 6 组精选配色，去掉多余选项；深色 / 浅色继续跟随系统。"),
                ChangelogItem("设置功能互补融合", "交大小助手的设置项与原生设置页合并展示，底栏显示、启动与同步、作业聚合、错峰时间与插件管理集中在一处。"),
            )),
            ChangelogSection("修复", listOf(
                ChangelogItem("课表与课件问题", "修复课程表无法读取或打不开的问题，以及课件下载被误判为「资源地址不在允许的学校通道范围内」的问题。"),
                ChangelogItem("切换配色后的显示异常", "修复更换主题配色后部分页面文字、卡片对比度异常的问题。"),
            )),
        )),
        ChangelogRelease("v2.0.4-p1.2", "2.0.4-p1.2", listOf(
            ChangelogSection("新增", listOf(
                ChangelogItem("全新首页", "首页改为交大小助手风格：此刻、接下来与本周三块内容一屏看完，右上角保留同步状态入口。"),
                ChangelogItem("应用页分类", "应用页按「学习 / 校园服务 / 工具」三类整理全部功能入口。"),
                ChangelogItem("默认四格底栏", "底栏默认显示 首页、课程表、DDL、应用 四个模块，仍可在设置里自由更换。"),
            )),
            ChangelogSection("优化", listOf(
                ChangelogItem("教务同步容错", "原生教务平台同步沿用交大小助手的课表方案，失败时保留本地缓存并给出明确提示。"),
                ChangelogItem("DDL 与课表接入", "DDL 模块直接复用交大小助手的能力：新建、从平台导入、按教学周批量、类型管理、逾期分组与系统日历。"),
            )),
            ChangelogSection("修复", listOf(
                ChangelogItem("底栏只剩两个入口", "修复新安装后底栏只显示「首页」和「应用」的问题。"),
                ChangelogItem("DDL 页面风格", "修复 DDL 页面与其他页面风格不一致、切换配色后显示异常的问题。"),
            )),
        )),
        ChangelogRelease("v2.0.4", "2.0.4", listOf(
            ChangelogSection("新增", listOf(
                ChangelogItem("原生 Android 版", "基于 MIT 许可上游 BJTUselfService-KMP-Refreshed v2.0.4-Expressive 移植的原生 Android 应用：SSO 登录（含 SM2 加密）、教务课表与成绩、课程平台作业与课件、CITEL、物理在线 / 物理实验 / 演示实验等三平台、教室占用、图书馆、邮箱与课程回放。"),
                ChangelogItem("DDL 模块", "独立的 DDL 模块，数据保存在本机 Room 数据库（bjtu-local.db），支持手动新建与从各平台导入。"),
            )),
            ChangelogSection("优化", listOf(
                ChangelogItem("本机优先", "课表、作业、DDL 等数据先读本机缓存再联网刷新，离线也能查看。"),
            )),
            ChangelogSection("修复", listOf(
                ChangelogItem(null, "无。"),
            )),
        )),
    )
}