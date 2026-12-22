package team.bjtuss.bjtuselfservice.shared.feature.ddl

import androidx.compose.runtime.staticCompositionLocalOf
import kotlin.math.absoluteValue
import kotlin.time.Clock
import kotlinx.datetime.DateTimeUnit
import kotlinx.datetime.LocalDate
import kotlinx.datetime.TimeZone
import kotlinx.datetime.isoDayNumber
import kotlinx.datetime.minus
import kotlinx.datetime.plus
import kotlinx.datetime.todayIn
import team.bjtuss.bjtuselfservice.shared.domain.classroomoccupancy.SLOT_TIME_RANGES
import team.bjtuss.bjtuselfservice.shared.domain.course.Course
import team.bjtuss.bjtuselfservice.shared.domain.course.classTimeRange
import team.bjtuss.bjtuselfservice.shared.domain.course.displayCoursePlace
import team.bjtuss.bjtuselfservice.shared.domain.course.displayScheduleCourseName
import team.bjtuss.bjtuselfservice.shared.domain.course.eventDates
import team.bjtuss.bjtuselfservice.shared.domain.course.parseCourseWeeks
import team.bjtuss.bjtuselfservice.shared.feature.course.CourseScheduleUiState
import team.bjtuss.bjtuselfservice.shared.feature.home.HomeSchedulePresentation
import team.bjtuss.bjtuselfservice.shared.feature.home.homeCoursesOnDate
import team.bjtuss.bjtuselfservice.shared.feature.home.homePhysicsLabsOnDate
import team.bjtuss.bjtuselfservice.shared.feature.home.homeTeachingWeekOn
import team.bjtuss.bjtuselfservice.shared.feature.review.CourseReviewGateway

/**
 * [交大小助手 P1.3] 新课程表页（对齐 web 版 ScheduleView + WeekGrid 的日视图 / 周视图）宿主数据协议。
 *
 * 与 DDL / 新首页同一套路：界面在独立 Android 库 `:ddl`（`ScheduleRoot`），`shared` 只负责把
 * 上游课表快照压成只读的「某一周 × 7 天 × 7 节」视图模型，周次 / 日期 / 错峰时间全部复用
 * 上游 `HomeSchedule` 的既有口径（[buildHomeWeekBrief] 同源）。
 */
data class ScheduleSlotTime(
    /** 1..7，对应上游 `SLOT_TIME_RANGES` 的大节下标 + 1 */
    val period: Int,
    val start: String,
    val end: String,
)

data class ScheduleCourseCell(
    /** 稳定 key：`course:<id>:<date>` */
    val key: String,
    val name: String,
    /** 手机本地日期 yyyy-MM-dd */
    val dateIso: String,
    /** 1=周一 … 7=周日 */
    val weekday: Int,
    /** 起始大节 1..7（周视图纵向定位） */
    val startPeriod: Int,
    /** 结束大节 1..7（含） */
    val endPeriod: Int,
    /** HH:mm，解析不出为空串 */
    val startTime: String,
    val endTime: String,
    val location: String,
    val teacher: String,
    /** 原课表「周次 + 节次」文本，如「第1-16周 第3节」 */
    val weeksLabel: String,
    /** 「第 N 节」/「实验」 */
    val periodLabel: String,
    /** 课程代码（上游 courseId），课程评价用 */
    val courseCode: String,
    /** 配色下标（按课程名稳定，日/周视图同色） */
    val colorSeed: Int,
    /** 物理实验 / 演示实验等单日事件 */
    val isEvent: Boolean = false,
)

data class ScheduleDayView(
    val dateIso: String,
    val weekday: Int,
    val isToday: Boolean,
    val isWeekend: Boolean,
    val courses: List<ScheduleCourseCell>,
)

/** 周次选择器的一项：周次表里的教学周，或校历中夹着的放假周。 */
data class ScheduleWeekPick(
    /** 该周周一 yyyy-MM-dd */
    val startIso: String,
    /** 「第 14 周」/「放假周」 */
    val label: String,
    /** 「12/21 - 12/27」 */
    val rangeLabel: String,
    /** 教学周周次；放假周为 null */
    val weekNumber: Int?,
    val isHoliday: Boolean,
)

data class ScheduleWeekView(
    val todayIso: String,
    val weekStartIso: String,
    val weekEndIso: String,
    /** 今天所在周的周一；周次未解析时为 null */
    val liveWeekStartIso: String?,
    /** 当前查看的这周是第几教学周；放假周 / 开学前 / 结课后为 null */
    val weekNumber: Int?,
    val totalWeeks: Int,
    /** normal / before / after / holiday / unknown */
    val state: String,
    /** 正在查看非本周（周次选择器切到别的周） */
    val previewing: Boolean,
    val hasAnyCourse: Boolean,
    val days: List<ScheduleDayView>,
    val weekPicks: List<ScheduleWeekPick>,
    val slots: List<ScheduleSlotTime>,
)

class ScheduleHostBridge(
    /** 读取某一周的课表视图；[previewWeekStartIso] 为 null 表示今天所在周。 */
    val week: (previewWeekStartIso: String?) -> ScheduleWeekView,
    /** 触发一次教务课表同步（上游 `courseScheduleModel.refresh`） */
    val onRefresh: () -> Unit = {},
    /** 打开应用外观 / 设置（顶栏右侧齿轮） */
    val onOpenSettings: () -> Unit = {},
    /** 课程评价后端网关：默认未接入，页面优雅降级。 */
    val reviews: CourseReviewGateway = CourseReviewGateway.Unavailable,
)

/** 由宿主（androidApp）注入的新课程表根界面；为 null 时壳层继续用上游课表页。 */
val LocalScheduleContent = staticCompositionLocalOf<(@androidx.compose.runtime.Composable (ScheduleHostBridge) -> Unit)?> { null }

val LocalScheduleHostBridge = staticCompositionLocalOf<ScheduleHostBridge?> { null }

/** 以手机当前时区的「今天」构建某一周的课表视图。 */
fun buildScheduleWeekView(
    state: CourseScheduleUiState,
    staggeredClassTimes: Boolean,
    previewWeekStartIso: String? = null,
): ScheduleWeekView = buildScheduleWeekView(
    state = state,
    today = Clock.System.todayIn(TimeZone.currentSystemDefault()),
    staggeredClassTimes = staggeredClassTimes,
    previewWeekStartIso = previewWeekStartIso,
)

/** 纯函数：把上游课表状态压成新课程表页要的「某一周」视图。 */
fun buildScheduleWeekView(
    state: CourseScheduleUiState,
    today: LocalDate,
    staggeredClassTimes: Boolean,
    previewWeekStartIso: String? = null,
): ScheduleWeekView {
    val schedule = HomeSchedulePresentation(
        courses = state.courses,
        supplementalCourses = state.supplementalCourses,
        academicWeeks = state.homeAcademicWeeks,
        currentWeek = state.currentWeek,
        today = today,
        staggeredClassTimes = staggeredClassTimes,
    )
    val calendar = state.homeAcademicWeeks.filter { it.startDate != null }.sortedBy { it.week }
    val totalWeeks = calendar.maxOfOrNull { it.week } ?: state.homeAcademicWeeks.maxOfOrNull { it.week } ?: 0
    val liveMonday = mondayOf(today)
    val weekNumberToday = homeTeachingWeekOn(schedule, today)
    val liveWeekStart: LocalDate? = when {
        calendar.isNotEmpty() && weekNumberToday != null ->
            calendar.firstOrNull { it.week == weekNumberToday }?.startDate ?: liveMonday
        weekNumberToday != null -> liveMonday
        else -> null
    }
    val picks = buildWeekPicks(calendar, totalWeeks, liveMonday, weekNumberToday)
    val requested = previewWeekStartIso?.let { runCatching { LocalDate.parse(it) }.getOrNull() }?.let(::mondayOf)
    val weekStart = requested ?: liveWeekStart ?: liveMonday
    val weekEnd = weekStart.plus(6, DateTimeUnit.DAY)

    val days = (0..6).map { offset ->
        val date = weekStart.plus(offset, DateTimeUnit.DAY)
        val normal = homeCoursesOnDate(schedule, date).map {
            it.toCell(date, staggered = staggeredClassTimes, isEvent = false)
        }
        val events = homePhysicsLabsOnDate(schedule, date).map {
            it.toCell(date, staggered = staggeredClassTimes, isEvent = true)
        }
        ScheduleDayView(
            dateIso = date.toString(),
            weekday = date.dayOfWeek.isoDayNumber,
            isToday = date == today,
            isWeekend = date.dayOfWeek.isoDayNumber >= 6,
            courses = (normal + events).sortedWith(
                compareBy({ it.startPeriod }, { it.startTime.ifBlank { "99:99" } }, { it.name }),
            ),
        )
    }

    val weekNumber = homeTeachingWeekOn(schedule, weekStart)
    val stateTag = when {
        weekNumber != null -> "normal"
        calendar.isNotEmpty() && weekStart < calendar.first().startDate!! -> "before"
        calendar.isNotEmpty() && weekStart > calendar.last().startDate!! -> "after"
        calendar.isNotEmpty() -> "holiday"
        state.weekResolved -> "holiday"
        else -> "unknown"
    }
    val hasAnyCourse = state.courses.any {
        !it.isCurrentSemester && it.scheduleEventKind == null && parseCourseWeeks(it.courseTime).isNotEmpty()
    } || state.supplementalCourses.any { it.scheduleEventKind != null && it.eventDates.isNotEmpty() }

    return ScheduleWeekView(
        todayIso = today.toString(),
        weekStartIso = weekStart.toString(),
        weekEndIso = weekEnd.toString(),
        liveWeekStartIso = liveWeekStart?.toString(),
        weekNumber = weekNumber,
        totalWeeks = totalWeeks,
        state = stateTag,
        previewing = weekStart != (liveWeekStart ?: liveMonday),
        hasAnyCourse = hasAnyCourse,
        days = days,
        weekPicks = picks,
        slots = SLOT_TIME_RANGES.mapIndexed { index, range ->
            val parts = range.split('-')
            ScheduleSlotTime(
                period = index + 1,
                start = parts.firstOrNull()?.trim().orEmpty(),
                end = parts.getOrNull(1)?.trim().orEmpty(),
            )
        },
    )
}

private fun mondayOf(date: LocalDate): LocalDate =
    date.minus(date.dayOfWeek.isoDayNumber - 1, DateTimeUnit.DAY)

private fun shortDate(date: LocalDate): String = "${date.monthNumber}/${date.dayOfMonth}"

/**
 * 周次选择器：
 * - 有校历周次表时，从第 1 周到最后一周末逐周一列举；校历里没有对应教学周的周一标为「放假周」。
 * - 只有线性周次（没拉到校历）时，按当前周次前后偏移枚举 1..totalWeeks。
 */
private fun buildWeekPicks(
    calendar: List<team.bjtuss.bjtuselfservice.shared.domain.classroomoccupancy.OccupancyWeekDate>,
    totalWeeks: Int,
    liveMonday: LocalDate,
    weekNumberToday: Int?,
): List<ScheduleWeekPick> {
    if (calendar.isNotEmpty()) {
        val first = calendar.first().startDate!!
        val last = calendar.last().startDate!!
        val byMonday = calendar.associateBy { mondayOf(it.startDate!!) }
        val picks = mutableListOf<ScheduleWeekPick>()
        var cursor = mondayOf(first)
        val lastMonday = mondayOf(last)
        var guard = 0
        while (cursor <= lastMonday && guard < 60) {
            val entry = byMonday[cursor]
            val end = cursor.plus(6, DateTimeUnit.DAY)
            picks += ScheduleWeekPick(
                startIso = cursor.toString(),
                label = entry?.let { "第 ${it.week} 周" } ?: "放假周",
                rangeLabel = "${shortDate(cursor)} - ${shortDate(end)}",
                weekNumber = entry?.week,
                isHoliday = entry == null,
            )
            cursor = cursor.plus(7, DateTimeUnit.DAY)
            guard += 1
        }
        return picks
    }
    if (totalWeeks <= 0) return emptyList()
    val anchorWeek = weekNumberToday ?: 1
    return (1..totalWeeks).map { week ->
        val monday = liveMonday.plus((week - anchorWeek) * 7, DateTimeUnit.DAY)
        val end = monday.plus(6, DateTimeUnit.DAY)
        ScheduleWeekPick(
            startIso = monday.toString(),
            label = "第 $week 周",
            rangeLabel = "${shortDate(monday)} - ${shortDate(end)}",
            weekNumber = week,
            isHoliday = false,
        )
    }
}

private fun Course.toCell(date: LocalDate, staggered: Boolean, isEvent: Boolean): ScheduleCourseCell {
    val rawRange = (if (isEvent) scheduleEventTime else classTimeRange(staggered)).orEmpty()
    val times = splitTimeRange(rawRange)
    val slot = (courseLocationIndex / 8).coerceIn(0, SLOT_TIME_RANGES.lastIndex)
    val name = displayScheduleCourseName(courseName)
    val startPeriod: Int
    val endPeriod: Int
    if (isEvent) {
        val startMinute = parseMinutes(times.first)
        val endMinute = parseMinutes(times.second)
        val start = slotForMinute(startMinute) ?: (slot + 1)
        val end = slotForMinute(endMinute)?.takeIf { it >= start } ?: start
        startPeriod = start
        endPeriod = end
    } else {
        startPeriod = slot + 1
        endPeriod = slot + 1
    }
    val periodLabel = if (isEvent) {
        scheduleEventTypeLabel?.trim()?.takeIf { it.isNotBlank() } ?: "实验"
    } else {
        "第 ${slot + 1} 节"
    }
    return ScheduleCourseCell(
        key = "course:${id}:$date",
        name = name,
        dateIso = date.toString(),
        weekday = date.dayOfWeek.isoDayNumber,
        startPeriod = startPeriod,
        endPeriod = endPeriod,
        startTime = times.first,
        endTime = times.second,
        location = displayCoursePlace(coursePlace),
        teacher = courseTeacher.trim(),
        weeksLabel = courseTime.trim(),
        periodLabel = periodLabel,
        courseCode = courseId.trim(),
        colorSeed = name.hashCode().absoluteValue,
        isEvent = isEvent,
    )
}

private fun splitTimeRange(range: String): Pair<String, String> {
    val parts = range.trim().split('-', '–', '~').map { it.trim() }.filter { it.isNotEmpty() }
    if (parts.size < 2) return "" to ""
    return normalizeClock(parts[0]) to normalizeClock(parts[1])
}

private fun normalizeClock(text: String): String {
    val match = Regex("""^(\d{1,2}):(\d{2})""").find(text.trim()) ?: return text.take(5)
    val h = match.groupValues[1].toIntOrNull() ?: return text.take(5)
    val m = match.groupValues[2]
    return "${if (h < 10) "0$h" else "$h"}:$m"
}

private fun parseMinutes(clock: String): Int? {
    val match = Regex("""^(\d{1,2}):(\d{2})""").find(clock.trim()) ?: return null
    val h = match.groupValues[1].toIntOrNull() ?: return null
    val m = match.groupValues[2].toIntOrNull() ?: return null
    return h * 60 + m
}

/** 时刻落在哪一大节（1..7）：优先 [start, end) 命中，否则取开始时刻最接近的一节。 */
private fun slotForMinute(minute: Int?): Int? {
    if (minute == null) return null
    SLOT_TIME_RANGES.forEachIndexed { index, range ->
        val parts = range.split('-')
        val start = parseMinutes(parts.getOrElse(0) { "" }) ?: return@forEachIndexed
        val end = parseMinutes(parts.getOrElse(1) { "" }) ?: return@forEachIndexed
        if (minute in start until end) return index + 1
        // 晚上连堂（如 19:00-21:50）结束时刻落在最后一节之外：按开始时刻归到最近的一节。
    }
    var bestIndex = 0
    var bestDiff = Int.MAX_VALUE
    SLOT_TIME_RANGES.forEachIndexed { index, range ->
        val start = parseMinutes(range.split('-').firstOrNull().orEmpty()) ?: return@forEachIndexed
        val diff = (start - minute).absoluteValue
        if (diff < bestDiff) {
            bestDiff = diff
            bestIndex = index
        }
    }
    return bestIndex + 1
}