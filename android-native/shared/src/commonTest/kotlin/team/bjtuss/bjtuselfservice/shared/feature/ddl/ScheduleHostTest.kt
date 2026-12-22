package team.bjtuss.bjtuselfservice.shared.feature.ddl

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.datetime.LocalDate
import team.bjtuss.bjtuselfservice.shared.domain.classroomoccupancy.OccupancyWeekDate
import team.bjtuss.bjtuselfservice.shared.domain.course.Course
import team.bjtuss.bjtuselfservice.shared.feature.course.CourseScheduleUiState
import team.bjtuss.bjtuselfservice.shared.feature.review.COURSE_REVIEW_TAGS
import team.bjtuss.bjtuselfservice.shared.feature.review.CourseReviewGateway
import team.bjtuss.bjtuselfservice.shared.feature.review.TEACHER_REVIEW_TAGS

class ScheduleHostTest {
    private val week13 = OccupancyWeekDate(week = 13, startMonthDay = "12/14", endMonthDay = "12/20", startDate = LocalDate(2026, 12, 14))
    private val week14 = OccupancyWeekDate(week = 14, startMonthDay = "12/21", endMonthDay = "12/27", startDate = LocalDate(2026, 12, 21))
    private val week16 = OccupancyWeekDate(week = 16, startMonthDay = "1/4", endMonthDay = "1/10", startDate = LocalDate(2027, 1, 4))

    private fun course(
        name: String,
        dayOfWeek: Int,
        slot: Int,
        weeks: String = "第14周",
        place: String = "思源楼,东校区,101",
        teacher: String = "张老师",
    ) = Course(
        id = name.hashCode(),
        courseId = "C$name",
        courseName = name,
        courseTeacher = teacher,
        courseLocationIndex = slot * 8 + dayOfWeek,
        courseTime = weeks,
        coursePlace = place,
        isCurrentSemester = false,
    )

    @Test
    fun buildsWeekViewWithPeriodsTimesAndDayPlacement() {
        val state = CourseScheduleUiState(
            courses = listOf(
                course("高等数学", dayOfWeek = 1, slot = 0),
                course("大学物理", dayOfWeek = 3, slot = 2),
            ),
            homeAcademicWeeks = listOf(week13, week14, week16),
            currentWeek = 14,
            weekResolved = true,
        )
        val view = buildScheduleWeekView(state, today = LocalDate(2026, 12, 23), staggeredClassTimes = false)

        assertEquals(14, view.weekNumber)
        assertEquals("normal", view.state)
        assertFalse(view.previewing)
        assertEquals("2026-12-21", view.weekStartIso)
        assertEquals("2026-12-27", view.weekEndIso)
        assertEquals("2026-12-21", view.liveWeekStartIso)
        assertEquals(7, view.days.size)
        assertTrue(view.days[2].isToday)
        assertEquals(7, view.slots.size)

        val math = view.days[0].courses.single()
        assertEquals("高等数学", math.name)
        assertEquals(1, math.startPeriod)
        assertEquals(1, math.endPeriod)
        assertEquals("08:00", math.startTime)
        assertEquals("09:50", math.endTime)
        assertEquals("第 1 节", math.periodLabel)
        assertEquals("C高等数学", math.courseCode)
        assertEquals("第14周", math.weeksLabel)

        val physics = view.days[2].courses.single()
        assertEquals(3, physics.startPeriod)
        // 第 3 大节（slot=2）是 12:10-14:00。
        assertEquals("12:10", physics.startTime)

        // 周次选择器：13、14、放假周(12/28)、16（12/21 起跨年前的空周也列为放假周）。
        assertTrue(view.weekPicks.any { it.weekNumber == 14 && !it.isHoliday })
        assertTrue(view.weekPicks.any { it.weekNumber == null && it.isHoliday && it.startIso == "2026-12-28" })
        assertEquals("第 14 周", view.weekPicks.first { it.startIso == "2026-12-21" }.label)
        assertEquals("12/21 - 12/27", view.weekPicks.first { it.startIso == "2026-12-21" }.rangeLabel)
    }

    @Test
    fun previewsAnotherWeekAndHolidayWeek() {
        val state = CourseScheduleUiState(
            courses = listOf(course("高等数学", dayOfWeek = 1, slot = 0, weeks = "第14周")),
            homeAcademicWeeks = listOf(week13, week14, week16),
            currentWeek = 14,
            weekResolved = true,
        )
        val preview = buildScheduleWeekView(
            state, today = LocalDate(2026, 12, 23), staggeredClassTimes = false, previewWeekStartIso = "2026-12-28",
        )
        assertEquals("2026-12-28", preview.weekStartIso)
        assertTrue(preview.previewing)
        assertNull(preview.weekNumber)
        assertEquals("holiday", preview.state)
        assertTrue(preview.days.all { it.courses.isEmpty() })

        val week16View = buildScheduleWeekView(
            state, today = LocalDate(2026, 12, 23), staggeredClassTimes = false, previewWeekStartIso = "2027-01-04",
        )
        assertEquals(16, week16View.weekNumber)
        assertEquals("normal", week16View.state)
        assertTrue(week16View.previewing)
        assertEquals("2026-12-21", week16View.liveWeekStartIso)
    }

    @Test
    fun staggeredSecondSlotShiftsTime() {
        val state = CourseScheduleUiState(
            courses = listOf(
                course("错峰课", dayOfWeek = 2, slot = 1, place = "逸夫教学楼,东校区,YF101"),
            ),
            homeAcademicWeeks = listOf(week14),
            currentWeek = 14,
            weekResolved = true,
        )
        val normal = buildScheduleWeekView(state, today = LocalDate(2026, 12, 23), staggeredClassTimes = false)
        val staggered = buildScheduleWeekView(state, today = LocalDate(2026, 12, 23), staggeredClassTimes = true)
        assertEquals("10:10", normal.days[1].courses.single().startTime)
        assertEquals("10:30", staggered.days[1].courses.single().startTime)
        assertEquals(2, staggered.days[1].courses.single().startPeriod)
    }

    @Test
    fun unavailableReviewGatewayIsExplicitAndOffline() {
        val gateway = CourseReviewGateway.Unavailable
        assertFalse(gateway.available)
        assertEquals(12, COURSE_REVIEW_TAGS.size)
        assertEquals(12, TEACHER_REVIEW_TAGS.size)
        assertTrue("积分" !in COURSE_REVIEW_TAGS)
    }
}