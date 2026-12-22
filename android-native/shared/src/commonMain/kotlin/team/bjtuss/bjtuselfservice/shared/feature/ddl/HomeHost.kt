package team.bjtuss.bjtuselfservice.shared.feature.ddl

import androidx.compose.runtime.staticCompositionLocalOf
import kotlin.time.Clock
import kotlinx.datetime.DateTimeUnit
import kotlinx.datetime.LocalDate
import kotlinx.datetime.TimeZone
import kotlinx.datetime.todayIn
import kotlinx.datetime.isoDayNumber
import kotlinx.datetime.minus
import kotlinx.datetime.plus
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
import kotlin.math.absoluteValue

/**
 * [交大小助手] 新首页（对齐 web 版 HomeView「此刻 / 接下来 / 本周」三段式）的宿主数据协议。
 *
 * 和 DDL 一样，界面实现放在独立 Android 库 `:ddl` 里（`AssistantHomeRoot`），`shared` 只负责
 * 把上游课表状态压成只读的「本周课程简报」经 [LocalHomeHostBridge] 交给首页内容；
 * 课程判断（哪周、哪天、哪些课、错峰时间）全部复用上游 `HomeSchedule` 的既有口径。
 */
data class HomeCourseBrief(
    /** 稳定 key：`course:<id>:<date>` */
    val key: String,
    val name: String,
    /** 手机本地日期 yyyy-MM-dd */
    val dateIso: String,
    /** 1=周一 … 7=周日 */
    val weekday: Int,
    /** HH:mm，解析不出为空串 */
    val startTime: String,
    val endTime: String,
    val location: String,
    val teacher: String,
    /** 第 N 节 / 实验 */
    val periodLabel: String,
    /** 配色下标（按课程名稳定） */
    val colorSeed: Int,
    /** 物理实验 / 演示实验等单日事件 */
    val isEvent: Boolean = false,
)

data class HomeDayBrief(
    val dateIso: String,
    val weekday: Int,
    val isToday: Boolean,
    val courses: List<HomeCourseBrief>,
)

data class HomeWeekBrief(
    val todayIso: String,
    /** 今天所在教学周；不在教学周内为 null */
    val weekNumber: Int?,
    val totalWeeks: Int,
    /** normal / before / after / holiday / unknown */
    val state: String,
    /** 本学期是否有任何课程（区分「本周无课」与「空课表」） */
    val hasAnyCourse: Boolean,
    /** 本周一 … 本周日（7 天，已按手机本地日期归日） */
    val days: List<HomeDayBrief>,
)

data class HomeExamBrief(
    val key: String,
    val title: String,
    /** 开考时刻（epoch 毫秒，北京时间换算） */
    val startMillis: Long,
    val subtitle: String,
)

class HomeHostBridge(
    /** 当前本周课程简报（实时读当前会话课表快照） */
    val week: () -> HomeWeekBrief,
    /** 近期考试（开考时刻升序，已考完的不含） */
    val exams: () -> List<HomeExamBrief> = { emptyList() },
    /** 去课表页（底栏一级页）。 */
    val onOpenSchedule: () -> Unit = {},
    /** 去 DDL 页（底栏一级页）。 */
    val onOpenDdl: () -> Unit = {},
    /** 去考试页（「应用」里的考试安排）。 */
    val onOpenExams: () -> Unit = onOpenDdl,
)

/** 由宿主（androidApp）注入的新首页根界面；为 null 时壳层继续用上游首页。 */
val LocalHomeContent = staticCompositionLocalOf<(@androidx.compose.runtime.Composable (HomeHostBridge) -> Unit)?> { null }

val LocalHomeHostBridge = staticCompositionLocalOf<HomeHostBridge?> { null }

/** 以手机当前时区的「今天」压本周课程简报（宿主组合里直接调用）。 */
fun buildHomeWeekBrief(
    state: CourseScheduleUiState,
    staggeredClassTimes: Boolean,
): HomeWeekBrief = buildHomeWeekBrief(
    state = state,
    today = Clock.System.todayIn(TimeZone.currentSystemDefault()),
    staggeredClassTimes = staggeredClassTimes,
)

/** 把上游课表状态压成新首页要的「本周课程简报」。纯函数，可在单测里直接调用。 */
fun buildHomeWeekBrief(
    state: CourseScheduleUiState,
    today: LocalDate,
    staggeredClassTimes: Boolean,
): HomeWeekBrief {
    val schedule = HomeSchedulePresentation(
        courses = state.courses,
        supplementalCourses = state.supplementalCourses,
        academicWeeks = state.homeAcademicWeeks,
        currentWeek = state.currentWeek,
        today = today,
        staggeredClassTimes = staggeredClassTimes,
    )
    val monday = today.minus(today.dayOfWeek.isoDayNumber - 1, DateTimeUnit.DAY)
    val days = (0..6).map { offset ->
        val date = monday.plus(offset, DateTimeUnit.DAY)
        val normal = homeCoursesOnDate(schedule, date).map { it.toBrief(date, staggered = staggeredClassTimes, isEvent = false) }
        val events = homePhysicsLabsOnDate(schedule, date).map { it.toBrief(date, staggered = staggeredClassTimes, isEvent = true) }
        HomeDayBrief(
            dateIso = date.toString(),
            weekday = date.dayOfWeek.isoDayNumber,
            isToday = date == today,
            courses = (normal + events).sortedWith(compareBy({ it.startTime.ifBlank { "99:99" } }, { it.name })),
        )
    }
    val calendar = state.homeAcademicWeeks.filter { it.startDate != null }.sortedBy { it.week }
    val weekNumber = homeTeachingWeekOn(schedule, today)
    val stateTag = when {
        weekNumber != null -> "normal"
        calendar.isNotEmpty() && today < calendar.first().startDate!! -> "before"
        calendar.isNotEmpty() && today > calendar.last().startDate!!.plus(6, DateTimeUnit.DAY) -> "after"
        state.weekResolved -> "holiday"
        else -> "unknown"
    }
    val hasAnyCourse = state.courses.any {
        !it.isCurrentSemester && it.scheduleEventKind == null && parseCourseWeeks(it.courseTime).isNotEmpty()
    } || state.supplementalCourses.any { it.scheduleEventKind != null && it.eventDates.isNotEmpty() }
    return HomeWeekBrief(
        todayIso = today.toString(),
        weekNumber = weekNumber,
        totalWeeks = calendar.maxOfOrNull { it.week } ?: state.homeAcademicWeeks.maxOfOrNull { it.week } ?: 0,
        state = stateTag,
        hasAnyCourse = hasAnyCourse,
        days = days,
    )
}

private fun Course.toBrief(date: LocalDate, staggered: Boolean, isEvent: Boolean): HomeCourseBrief {
    val rawRange = (if (isEvent) scheduleEventTime else classTimeRange(staggered)).orEmpty()
    val times = splitTimeRange(rawRange)
    val slot = courseLocationIndex / 8
    val periodLabel = if (isEvent) {
        scheduleEventTypeLabel?.trim()?.takeIf { it.isNotBlank() } ?: "实验"
    } else {
        "第 ${slot + 1} 节"
    }
    val name = displayScheduleCourseName(courseName)
    return HomeCourseBrief(
        key = "course:${id}:$date",
        name = name,
        dateIso = date.toString(),
        weekday = date.dayOfWeek.isoDayNumber,
        startTime = times.first,
        endTime = times.second,
        location = displayCoursePlace(coursePlace),
        teacher = courseTeacher.trim(),
        periodLabel = periodLabel,
        colorSeed = name.hashCode().absoluteValue,
        isEvent = isEvent,
    )
}

private fun splitTimeRange(range: String): Pair<String, String> {
    val parts = range.trim().split('-', '–', '~').map { it.trim() }.filter { it.isNotEmpty() }
    if (parts.size < 2) return "" to ""
    return parts[0].take(5) to parts[1].take(5)
}