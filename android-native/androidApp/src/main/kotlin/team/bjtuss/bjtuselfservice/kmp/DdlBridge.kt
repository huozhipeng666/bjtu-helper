package team.bjtuss.bjtuselfservice.kmp

import com.bjtu.helper.ddl.domain.DdlDates
import com.bjtu.helper.ddl.domain.DdlImportRules
import team.bjtuss.bjtuselfservice.shared.domain.calendar.parseExamCalendarTime
import team.bjtuss.bjtuselfservice.shared.domain.exam.ExamSchedule
import team.bjtuss.bjtuselfservice.shared.domain.homework.isHomeworkSubmitted
import team.bjtuss.bjtuselfservice.shared.domain.homework.parseSchoolLocalDateTime
import team.bjtuss.bjtuselfservice.shared.feature.citel.completed
import team.bjtuss.bjtuselfservice.shared.feature.ddl.DdlAcademicWeek
import team.bjtuss.bjtuselfservice.shared.feature.ddl.DdlHostBridge
import team.bjtuss.bjtuselfservice.shared.feature.ddl.DdlSourceItem
import team.bjtuss.bjtuselfservice.shared.feature.ddl.DdlSourceProvider
import java.time.LocalDateTime
import java.time.ZoneId

/**
 * [交大小助手] androidApp 侧为 `:ddl` 模块装配的宿主桥：
 * 各个 [DdlSourceProvider] 只读取上游已同步到本机的快照（不额外发网络请求、不改平台数据），
 * 把上游模型转换成 `DdlSourceItem`（截止时间统一成北京墙上时间的 yyyy-MM-dd / HH:mm）。
 */
object AndroidDdlBridge {

    /** 在组合里用 `remember` 持有；provider 每次 load() 都实时读注册表里的当前会话。 */
    fun build(): DdlHostBridge = DdlHostBridge(
        homework = DdlSourceProvider { loadHomework() },
        phyVlab = DdlSourceProvider { loadPhyVlab() },
        citel = DdlSourceProvider { loadCitel() },
        exam = DdlSourceProvider { loadExams() },
        manual = DdlSourceProvider { loadManual() },
        courseNames = { currentCourseNames() },
        academicWeeks = { currentAcademicWeeks() },
    )

    private fun currentCourseNames(): List<String> =
        AndroidAuthenticatedSessionRegistry.session
            ?.courseScheduleModel?.state?.value?.courses
            ?.map { it.courseName }
            ?.map { it.trim() }
            ?.filter { it.isNotEmpty() }
            ?.distinct()
            ?: emptyList()

    private fun currentAcademicWeeks(): List<DdlAcademicWeek> {
        val state = AndroidAuthenticatedSessionRegistry.session?.courseScheduleModel?.state?.value ?: return emptyList()
        val weeks = state.academicWeeks.ifEmpty { state.homeAcademicWeeks }
        return weeks.mapNotNull { w ->
            val start = w.startDate ?: return@mapNotNull null
            DdlAcademicWeek(week = w.week, mondayIso = start.toString())
        }.sortedBy { it.week }
    }

    private fun loadHomework(): List<DdlSourceItem> {
        val session = AndroidAuthenticatedSessionRegistry.session ?: return emptyList()
        return session.homeworkModel.state.value.homework.map { h ->
            val raw = h.endTime
            val parsed = if (raw.isBlank()) null else parseSchoolLocalDateTime(raw)
            val date = parsed?.date?.toString()
            val time = parsed?.let { pad2(it.hour) + ":" + pad2(it.minute) }
            val stamp = if (date != null && time != null) date to time else null
            DdlSourceItem(
                source = "homework",
                sourceKey = "homework:${h.upId}",
                title = h.title,
                dueDate = stamp?.first.orEmpty(),
                dueTime = stamp?.second.orEmpty(),
                courseName = h.courseName,
                notes = buildString {
                    append("来源：智慧课程平台（作业/课程设计/实验报告）｜课程：").append(h.courseName)
                    if (stamp != null) append("｜截止：").append(stamp.first).append(' ').append(stamp.second)
                },
                completed = isHomeworkSubmitted(h),
                unresolvedReason = if (stamp == null) {
                    if (raw.isBlank()) "平台未给出截止时间" else "截止时间无法识别：$raw"
                } else null,
            )
        }
    }

    private fun loadPhyVlab(): List<DdlSourceItem> {
        val session = AndroidAuthenticatedSessionRegistry.session ?: return emptyList()
        val state = session.phyVlabModel.state.value
        val activities = state.allActivities.ifEmpty { state.activities }
        return activities.map { a ->
            val stamp = a.dueTimestamp?.let { DdlImportRules.epochToLocalStamp(it) }
            DdlSourceItem(
                source = "phyvlab",
                sourceKey = "phyvlab:${a.courseId}:${a.id}",
                title = a.title,
                dueDate = stamp?.first.orEmpty(),
                dueTime = stamp?.second.orEmpty(),
                courseName = a.courseName,
                notes = buildString {
                    append("来源：物理在线（Moodle）｜课程：").append(a.courseName)
                    if (stamp != null) append("｜截止：").append(stamp.first).append(' ').append(stamp.second)
                },
                completed = a.completed,
                unresolvedReason = if (stamp == null) {
                    if (a.dueText.isNullOrBlank()) "平台未给出截止时间" else "截止时间无法识别：${a.dueText}"
                } else null,
            )
        }
    }

    private fun loadCitel(): List<DdlSourceItem> {
        val session = AndroidAuthenticatedSessionRegistry.session ?: return emptyList()
        val model = session.citelModel ?: return emptyList()
        val state = model.state.value
        if (!state.enabled && state.tasks.isEmpty()) return emptyList()
        return state.tasks.map { t ->
            val stamp = t.dueTime?.let { DdlImportRules.epochToLocalStamp(it) }
            DdlSourceItem(
                source = "citel",
                sourceKey = "citel:${t.id}",
                title = t.title,
                dueDate = stamp?.first.orEmpty(),
                dueTime = stamp?.second.orEmpty(),
                courseName = t.courseName,
                notes = buildString {
                    append("来源：CITEL（Moodle）｜课程：").append(t.courseName)
                    if (stamp != null) append("｜截止：").append(stamp.first).append(' ').append(stamp.second)
                    append("｜作业ID：").append(t.id)
                },
                completed = t.completed,
                unresolvedReason = if (stamp == null) "平台未给出截止时间" else null,
            )
        }
    }

    private fun examTitle(e: ExamSchedule): String {
        val type = e.examType.trim().ifBlank { "考试" }
        return if (e.courseName.isBlank()) type else "$type · ${e.courseName}"
    }

    private fun loadExams(): List<DdlSourceItem> {
        val session = AndroidAuthenticatedSessionRegistry.session ?: return emptyList()
        val exams = session.examScheduleModel.state.value.exams
        val nowEpoch = DdlDates.nowEpochSeconds()
        val zone = ZoneId.of("Asia/Shanghai")
        return exams.mapNotNull { e ->
            val key = "exam:${e.id}:${(e.courseName + "|" + e.examTimeAndPlace).hashCode()}"
            val parsed = parseExamCalendarTime(e.examTimeAndPlace)
            if (parsed == null) {
                return@mapNotNull DdlSourceItem(
                    source = "exam",
                    sourceKey = key,
                    title = examTitle(e),
                    courseName = e.courseName,
                    notes = "来源：教务考试安排｜${e.examType}｜${e.examTimeAndPlace}｜状态：${e.examStatus}",
                    unresolvedReason = if (e.examTimeAndPlace.isBlank()) "平台未给出考试时间" else "考试时间无法识别：${e.examTimeAndPlace}",
                )
            }
            val d = parsed.date
            val startEpoch = runCatching {
                LocalDateTime.of(d.year, d.monthNumber, d.dayOfMonth, parsed.startHour, parsed.startMinute)
                    .atZone(zone).toEpochSecond()
            }.getOrNull() ?: return@mapNotNull null
            // 已经考完的不再生成提醒
            if (startEpoch < nowEpoch) return@mapNotNull null
            val dateIso = "${d.year}-${pad2(d.monthNumber)}-${pad2(d.dayOfMonth)}"
            val time = "${pad2(parsed.startHour)}:${pad2(parsed.startMinute)}"
            DdlSourceItem(
                source = "exam",
                sourceKey = key,
                title = examTitle(e),
                dueDate = dateIso,
                dueTime = time,
                courseName = e.courseName,
                notes = "来源：教务考试安排｜${e.examType}｜时间地点：${e.examTimeAndPlace}｜状态：${e.examStatus}",
            )
        }
    }

    private fun loadManual(): List<DdlSourceItem> {
        val session = AndroidAuthenticatedSessionRegistry.session ?: return emptyList()
        return session.manualAssignmentsSnapshot()
            .filter { !it.deleted && it.dueEpoch > 0 }
            .map { m ->
                val stamp = DdlImportRules.epochToLocalStamp(m.dueEpoch)
                DdlSourceItem(
                    source = "manual",
                    sourceKey = "manual:${m.id}",
                    title = m.title,
                    dueDate = stamp?.first.orEmpty(),
                    dueTime = stamp?.second.orEmpty(),
                    courseName = m.courseName,
                    notes = buildString {
                        append("来源：手动作业｜课程：").append(m.courseName)
                        if (stamp != null) append("｜截止：").append(stamp.first).append(' ').append(stamp.second)
                        if (m.project.isNotBlank()) append("｜").append(m.project.replace('\n', ' ').take(120))
                    },
                    completed = m.completed,
                    unresolvedReason = if (stamp == null) "截止时间无法识别" else null,
                )
            }
    }

    private fun pad2(n: Int): String = if (n < 10) "0$n" else "$n"
}

/**
 * [交大小助手] androidApp 侧为新首页（交大小助手风格：此刻 / 接下来 / 本周）装配的宿主桥：
 * 课程读上游 `courseScheduleModel` 当前快照（经 shared 的 `buildHomeWeekBrief` 压成本周简报），
 * 考试读 `examScheduleModel`，页面跳转通过 [AppCommandBus] 发往壳层。
 */
/**
 * [交大小助手 P1.3] androidApp 侧为新课程表页（日视图 / 周视图）装配的宿主桥：
 * 课表读上游 `courseScheduleModel` 当前快照（经 shared 的 `buildScheduleWeekView` 压成某一周的视图），
 * 评价走 [CourseReviewConfig.gateway]（默认未配置 → 界面显示「评价服务尚未接入」）。
 */
object AndroidScheduleBridge {

    fun build(
        commandBus: team.bjtuss.bjtuselfservice.shared.feature.shell.AppCommandBus,
        reviews: team.bjtuss.bjtuselfservice.shared.feature.review.CourseReviewGateway =
            com.bjtu.helper.ddl.data.CourseReviewConfig.gateway(),
    ): team.bjtuss.bjtuselfservice.shared.feature.ddl.ScheduleHostBridge =
        team.bjtuss.bjtuselfservice.shared.feature.ddl.ScheduleHostBridge(
            week = { previewWeekStartIso -> currentWeekView(previewWeekStartIso) },
            onRefresh = { commandBus.send(team.bjtuss.bjtuselfservice.shared.feature.shell.AppCommand.REFRESH_CURRENT) },
            onOpenSettings = { commandBus.send(team.bjtuss.bjtuselfservice.shared.feature.shell.AppCommand.NAVIGATE_SETTINGS) },
            reviews = reviews,
        )

    private fun currentWeekView(previewWeekStartIso: String?): team.bjtuss.bjtuselfservice.shared.feature.ddl.ScheduleWeekView {
        val session = AndroidAuthenticatedSessionRegistry.session
            ?: return team.bjtuss.bjtuselfservice.shared.feature.ddl.buildScheduleWeekView(
                team.bjtuss.bjtuselfservice.shared.feature.course.CourseScheduleUiState(),
                staggeredClassTimes = true,
                previewWeekStartIso = previewWeekStartIso,
            )
        val state = session.courseScheduleModel.state.value
        val staggered = session.settingsModel.state.value.preferences.staggeredSecondSlot
        return team.bjtuss.bjtuselfservice.shared.feature.ddl.buildScheduleWeekView(
            state = state,
            staggeredClassTimes = staggered,
            previewWeekStartIso = previewWeekStartIso,
        )
    }
}

object AndroidHomeBridge {

    fun build(commandBus: team.bjtuss.bjtuselfservice.shared.feature.shell.AppCommandBus): team.bjtuss.bjtuselfservice.shared.feature.ddl.HomeHostBridge =
        team.bjtuss.bjtuselfservice.shared.feature.ddl.HomeHostBridge(
            week = { currentWeekBrief() },
            exams = { loadUpcomingExams() },
            onOpenSchedule = { commandBus.send(team.bjtuss.bjtuselfservice.shared.feature.shell.AppCommand.NAVIGATE_SCHEDULE) },
            onOpenDdl = { commandBus.send(team.bjtuss.bjtuselfservice.shared.feature.shell.AppCommand.NAVIGATE_DDL) },
            onOpenExams = { commandBus.send(team.bjtuss.bjtuselfservice.shared.feature.shell.AppCommand.NAVIGATE_EXAMS) },
        )

    private fun currentWeekBrief(): team.bjtuss.bjtuselfservice.shared.feature.ddl.HomeWeekBrief {
        val session = AndroidAuthenticatedSessionRegistry.session
            ?: return team.bjtuss.bjtuselfservice.shared.feature.ddl.buildHomeWeekBrief(
                team.bjtuss.bjtuselfservice.shared.feature.course.CourseScheduleUiState(),
                staggeredClassTimes = true,
            )
        val state = session.courseScheduleModel.state.value
        val staggered = session.settingsModel.state.value.preferences.staggeredSecondSlot
        return team.bjtuss.bjtuselfservice.shared.feature.ddl.buildHomeWeekBrief(state, staggered)
    }

    private fun loadUpcomingExams(): List<team.bjtuss.bjtuselfservice.shared.feature.ddl.HomeExamBrief> {
        val session = AndroidAuthenticatedSessionRegistry.session ?: return emptyList()
        val exams = session.examScheduleModel.state.value.exams
        val nowMillis = System.currentTimeMillis()
        val zone = ZoneId.of("Asia/Shanghai")
        return exams.mapNotNull { e ->
            val parsed = parseExamCalendarTime(e.examTimeAndPlace) ?: return@mapNotNull null
            val d = parsed.date
            val startMillis = runCatching {
                LocalDateTime.of(d.year, d.monthNumber, d.dayOfMonth, parsed.startHour, parsed.startMinute)
                    .atZone(zone).toInstant().toEpochMilli()
            }.getOrNull() ?: return@mapNotNull null
            if (startMillis < nowMillis) return@mapNotNull null
            val type = e.examType.trim().ifBlank { "考试" }
            val title = if (e.courseName.isBlank()) type else "$type · ${e.courseName}"
            val subtitle = listOf(e.examType.trim(), e.examStatus.trim()).filter { it.isNotBlank() }.distinct().joinToString(" · ")
            team.bjtuss.bjtuselfservice.shared.feature.ddl.HomeExamBrief(
                key = "exam:${e.id}:${(e.courseName + "|" + e.examTimeAndPlace).hashCode()}",
                title = title,
                startMillis = startMillis,
                subtitle = subtitle,
            )
        }.sortedBy { it.startMillis }
    }
}