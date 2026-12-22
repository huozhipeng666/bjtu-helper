package team.bjtuss.bjtuselfservice.shared.feature.ddl

import kotlinx.datetime.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import team.bjtuss.bjtuselfservice.shared.domain.classroomoccupancy.OccupancyWeekDate
import team.bjtuss.bjtuselfservice.shared.domain.course.Course
import team.bjtuss.bjtuselfservice.shared.feature.course.CourseScheduleUiState

class HomeBriefTest {
    // 2026-12-21 是周一；第 14 教学周 = 12/21 ~ 12/27。
    private val monday = LocalDate(2026, 12, 21)
    private val week14 = listOf(OccupancyWeekDate(week = 14, startMonthDay = "12/21", endMonthDay = "12/27", startDate = monday))

    private fun course(
        name: String,
        dayOfWeek: Int,
        slot: Int,
        weeks: String = "第14周",
        place: String = "思源楼,东校区,101",
        teacher: String = "张老师",
    ) = Course(
        id = name.hashCode(),
        courseId = name,
        courseName = name,
        courseTeacher = teacher,
        // courseLocationIndex = slot * 8 + 周几（1..7）
        courseLocationIndex = slot * 8 + dayOfWeek,
        courseTime = weeks,
        coursePlace = place,
        isCurrentSemester = false,
    )

    @Test
    fun buildsSevenDaysWithCoursesOnTheRightDay() {
        val state = CourseScheduleUiState(
            courses = listOf(
                course("高等数学", dayOfWeek = 1, slot = 0),
                course("大学物理", dayOfWeek = 3, slot = 2),
                course("上周的课", dayOfWeek = 1, slot = 1, weeks = "第13周"),
            ),
            homeAcademicWeeks = week14,
            currentWeek = 14,
            weekResolved = true,
        )

        val brief = buildHomeWeekBrief(state, today = LocalDate(2026, 12, 23), staggeredClassTimes = false)

        assertEquals(14, brief.weekNumber)
        assertEquals("normal", brief.state)
        assertEquals(14, brief.totalWeeks)
        assertTrue(brief.hasAnyCourse)
        assertEquals(7, brief.days.size)
        assertEquals("2026-12-21", brief.days.first().dateIso)
        assertTrue(brief.days[2].isToday)

        val mondayCourses = brief.days[0].courses
        assertEquals(1, mondayCourses.size)
        val math = mondayCourses.single()
        assertEquals("高等数学", math.name)
        assertEquals("2026-12-21", math.dateIso)
        assertEquals("08:00", math.startTime)
        assertEquals("09:50", math.endTime)
        assertEquals("第 1 节", math.periodLabel)
        assertFalse(math.isEvent)
        assertNotNull(math.location)

        val wednesday = brief.days[2].courses.single()
        assertEquals("大学物理", wednesday.name)
        assertFalse(brief.days[1].courses.any { it.name == "上周的课" })
    }

    @Test
    fun reportsBeforeTermAndEmptyScheduleStates() {
        val future = listOf(OccupancyWeekDate(week = 1, startMonthDay = "3/2", endMonthDay = "3/8", startDate = LocalDate(2027, 3, 2)))
        val before = buildHomeWeekBrief(
            CourseScheduleUiState(homeAcademicWeeks = future, weekResolved = true),
            today = LocalDate(2026, 12, 23),
            staggeredClassTimes = false,
        )
        assertEquals(null, before.weekNumber)
        assertEquals("before", before.state)
        assertFalse(before.hasAnyCourse)

        val holidayWeek = listOf(
            OccupancyWeekDate(week = 1, startMonthDay = "9/7", endMonthDay = "9/13", startDate = LocalDate(2026, 9, 7)),
            OccupancyWeekDate(week = 2, startMonthDay = "12/28", endMonthDay = "1/3", startDate = LocalDate(2026, 12, 28)),
        )
        val holiday = buildHomeWeekBrief(
            CourseScheduleUiState(homeAcademicWeeks = holidayWeek, weekResolved = true),
            today = LocalDate(2026, 12, 23),
            staggeredClassTimes = false,
        )
        assertEquals(null, holiday.weekNumber)
        assertEquals("holiday", holiday.state)
    }
}