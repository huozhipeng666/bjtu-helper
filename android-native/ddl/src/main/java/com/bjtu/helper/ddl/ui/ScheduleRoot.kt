package com.bjtu.helper.ddl.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.delay
import team.bjtuss.bjtuselfservice.shared.feature.ddl.ScheduleCourseCell
import team.bjtuss.bjtuselfservice.shared.feature.ddl.ScheduleDayView
import team.bjtuss.bjtuselfservice.shared.feature.ddl.ScheduleHostBridge
import team.bjtuss.bjtuselfservice.shared.feature.ddl.ScheduleSlotTime
import team.bjtuss.bjtuselfservice.shared.feature.ddl.ScheduleWeekPick
import team.bjtuss.bjtuselfservice.shared.feature.ddl.ScheduleWeekView
import team.bjtuss.bjtuselfservice.shared.feature.shell.LocalTopBarClearance

/**
 * [交大小助手 P1.3] 新课程表页：对齐交大小助手 web 版 ScheduleView + WeekGrid 的结构——
 * 顶部周次摘要 → 模式切换（日视图 / 周视图）+ 同步 / 外观 → 周次选择器（‹ 第 N 周 ▾ › + 回到本周）→
 * 日视图：7 个天胶囊（星期 + 日号 + 课数）+ 当天课程卡（左侧色条、课名、时间、地点 · 教师）→
 * 周视图：左轴（节次 / 开始 / 结束）+ 7 天列、午休/晚休通栏分隔、同色低饱和课程块、叠课并排、今天列「现在」红线。
 * 点任意课程卡打开课程详情（含课程评价 / 老师评价，预留后端接口）。
 *
 * 全部配色走环境里的 MaterialTheme.colorScheme（ddlContentCard / ddlNestedSurface 等），
 * 随全局 6 套色卡、深浅、纯黑一起切换。
 */
@Composable
fun ScheduleRoot(bridge: ScheduleHostBridge) {
    val topClearance = LocalTopBarClearance.current
    var mode by rememberSaveable { mutableStateOf(0) } // 0 = 日视图（默认，同 web）, 1 = 周视图
    var previewWeekIso by rememberSaveable { mutableStateOf<String?>(null) }
    var selectedDay by rememberSaveable { mutableStateOf(0) } // 0 = 跟随今天，1..7 = 周一..周日
    var pickerOpen by remember { mutableStateOf(false) }
    var detailCell by remember { mutableStateOf<ScheduleCourseCell?>(null) }

    var nowMillis by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000)
            nowMillis = System.currentTimeMillis()
        }
    }
    val view = remember(previewWeekIso, nowMillis / 60_000L) {
        runCatching { bridge.week(previewWeekIso) }.getOrNull() ?: emptyWeekView()
    }
    val todayWeekday = remember(view.todayIso) {
        runCatching { LocalDate.parse(view.todayIso).dayOfWeek.value }.getOrDefault(1)
    }
    val activeDay = if (selectedDay in 1..7) selectedDay else todayWeekday
    val zone = remember { ZoneId.systemDefault() }

    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(start = 16.dp, end = 16.dp, top = topClearance + 8.dp, bottom = 120.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        ScheduleSummaryLine(view)
        ScheduleToolbar(
            mode = mode,
            onMode = { mode = it },
            onRefresh = {
                bridge.onRefresh()
                nowMillis = System.currentTimeMillis()
            },
            onOpenAppearance = bridge.onOpenSettings,
        )
        WeekSelectorRow(
            view = view,
            pickerOpen = pickerOpen,
            onPickerOpenChange = { pickerOpen = it },
            onSelectWeek = { startIso ->
                previewWeekIso = startIso
                pickerOpen = false
            },
            onBackToLive = { previewWeekIso = null },
        )

        if (view.state == "before" || view.state == "after" || view.state == "holiday") {
            WeekStateNotice(view)
        }
        if (!view.hasAnyCourse && view.state != "holiday" && view.state != "before" && view.state != "after") {
            HintCard("还没有课表数据", "点上方「同步」从教务拉取本学期课表；同步完成后这里会显示每天的课程。")
        }

        if (mode == 0) {
            DayModeContent(
                view = view,
                activeDay = activeDay,
                onPickDay = { selectedDay = it },
                onOpenWeekMode = { mode = 1 },
                onOpenCourse = { detailCell = it },
            )
        } else {
            WeekGrid(
                view = view,
                nowMillis = nowMillis,
                zone = zone,
                onPickDay = { weekday ->
                    selectedDay = weekday
                    mode = 0
                },
                onOpenCourse = { detailCell = it },
            )
        }
    }

    detailCell?.let { cell ->
        CourseDetailSheet(
            cell = cell,
            gateway = bridge.reviews,
            onDismiss = { detailCell = null },
        )
    }
}

private fun emptyWeekView(): ScheduleWeekView {
    val today = LocalDate.now()
    val monday = today.minusDays((today.dayOfWeek.value - 1).toLong())
    return ScheduleWeekView(
        todayIso = today.toString(),
        weekStartIso = monday.toString(),
        weekEndIso = monday.plusDays(6).toString(),
        liveWeekStartIso = null,
        weekNumber = null,
        totalWeeks = 0,
        state = "unknown",
        previewing = false,
        hasAnyCourse = false,
        days = (0..6).map { offset ->
            val date = monday.plusDays(offset.toLong())
            ScheduleDayView(
                dateIso = date.toString(),
                weekday = date.dayOfWeek.value,
                isToday = date == today,
                isWeekend = date.dayOfWeek.value >= 6,
                courses = emptyList(),
            )
        },
        weekPicks = emptyList(),
        slots = emptyList(),
    )
}

// ---------------------------------------------------------------- 顶部摘要 / 工具栏 / 周次选择

@Composable
private fun ScheduleSummaryLine(view: ScheduleWeekView) {
    val weekCourses = remember(view) { view.days.flatMap { it.courses }.map { it.name }.distinct().size }
    val weekDaysWithCourse = remember(view) { view.days.count { it.courses.isNotEmpty() } }
    val text = when (view.state) {
        "before" -> "尚未开学"
        "after" -> "本学期课程已结束"
        "holiday" -> if (view.weekNumber == null) "放假周" else "第 ${view.weekNumber} 教学周 · 放假周"
        "unknown" -> "教学周次尚未同步"
        else -> buildString {
            append("第 ${view.weekNumber} 教学周")
            append(" · ")
            append("$weekCourses 门课")
            if (weekDaysWithCourse > 0) append(" · $weekDaysWithCourse 天有课")
        }
    }
    val range = remember(view.weekStartIso, view.weekEndIso) {
        "${shortMd(view.weekStartIso)} - ${shortMd(view.weekEndIso)}"
    }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f),
        )
        if (view.previewing) DdlTag("预览", MaterialTheme.colorScheme.tertiary)
        Text(range, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

private fun shortMd(iso: String): String = runCatching {
    val d = LocalDate.parse(iso)
    "${d.monthValue}/${d.dayOfMonth}"
}.getOrDefault(iso)

@Composable
private fun ScheduleToolbar(
    mode: Int,
    onMode: (Int) -> Unit,
    onRefresh: () -> Unit,
    onOpenAppearance: () -> Unit,
) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        ScheduleModeTabs(mode, onMode)
        Spacer(Modifier.weight(1f))
        TextButton(onClick = onRefresh) { Text("同步") }
        TextButton(onClick = onOpenAppearance) { Text("外观") }
    }
}

@Composable
private fun ScheduleModeTabs(mode: Int, onMode: (Int) -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Row(
        Modifier
            .clip(RoundedCornerShape(50))
            .background(ddlControlSurface())
            .padding(3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        listOf("日视图", "周视图").forEachIndexed { index, label ->
            val selected = mode == index
            Box(
                Modifier
                    .clip(RoundedCornerShape(50))
                    .background(if (selected) scheme.primary else Color.Transparent)
                    .clickable { onMode(index) }
                    .padding(horizontal = 16.dp, vertical = 6.dp),
            ) {
                Text(
                    label,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (selected) scheme.onPrimary else scheme.onSurfaceVariant,
                )
            }
        }
    }
}

@Composable
private fun WeekSelectorRow(
    view: ScheduleWeekView,
    pickerOpen: Boolean,
    onPickerOpenChange: (Boolean) -> Unit,
    onSelectWeek: (String) -> Unit,
    onBackToLive: () -> Unit,
) {
    val picks = view.weekPicks
    val currentIndex = picks.indexOfFirst { it.startIso == view.weekStartIso }
    val prevPick: ScheduleWeekPick? = when {
        currentIndex > 0 -> picks[currentIndex - 1]
        currentIndex == 0 -> null
        else -> picks.lastOrNull { it.startIso < view.weekStartIso }
    }
    val nextPick: ScheduleWeekPick? = when {
        currentIndex >= 0 && currentIndex < picks.lastIndex -> picks[currentIndex + 1]
        currentIndex == picks.lastIndex -> null
        else -> picks.firstOrNull { it.startIso > view.weekStartIso }
    }
    val currentPick = picks.getOrNull(currentIndex)
    val currentLabel = currentPick?.label ?: when (view.weekNumber) {
        null -> if (view.state == "before") "尚未开学" else if (view.state == "after") "已结课" else "放假周"
        else -> "第 ${view.weekNumber} 周"
    }
    val currentRange = currentPick?.rangeLabel
        ?: "${shortMd(view.weekStartIso)} - ${shortMd(view.weekEndIso)}"

    Surface(
        shape = RoundedCornerShape(18.dp),
        color = ddlContentCard(),
        contentColor = MaterialTheme.colorScheme.onSurface,
    ) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            WeekArrowButton("‹", enabled = prevPick != null) {
                prevPick?.let { onSelectWeek(it.startIso) }
            }
            Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
                Row(
                    Modifier
                        .clip(RoundedCornerShape(12.dp))
                        .clickable(enabled = picks.isNotEmpty()) { onPickerOpenChange(true) }
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        currentLabel,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        currentRange,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (picks.isNotEmpty()) {
                        Text("▾", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                DropdownMenu(expanded = pickerOpen, onDismissRequest = { onPickerOpenChange(false) }) {
                    picks.forEach { pick ->
                        val selected = pick.startIso == view.weekStartIso
                        DropdownMenuItem(
                            text = {
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    Column(Modifier.weight(1f)) {
                                        Text(
                                            pick.label,
                                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                            color = if (pick.isHoliday) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                                        )
                                        Text(
                                            pick.rangeLabel,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    if (pick.startIso == view.liveWeekStartIso) DdlTag("本周", MaterialTheme.colorScheme.primary)
                                    if (selected) Text("✓", color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.Bold)
                                }
                            },
                            onClick = { onSelectWeek(pick.startIso) },
                        )
                    }
                }
            }
            WeekArrowButton("›", enabled = nextPick != null) {
                nextPick?.let { onSelectWeek(it.startIso) }
            }
            if (view.previewing) {
                TextButton(onClick = onBackToLive, contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)) {
                    Text("回到本周", style = MaterialTheme.typography.labelLarge)
                }
            }
        }
    }
}

@Composable
private fun WeekArrowButton(glyph: String, enabled: Boolean, onClick: () -> Unit) {
    val color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.28f)
    Box(
        Modifier
            .size(36.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(glyph, fontSize = 22.sp, color = color, fontWeight = FontWeight.Medium)
    }
}

@Composable
private fun WeekStateNotice(view: ScheduleWeekView) {
    val (title, detail) = when (view.state) {
        "before" -> "还没到开学时间" to "教务校历显示本学期尚未开始；可以在上方周次选择器里预览其它周。"
        "after" -> "本学期课程已经结束" to "校历最后一教学周已过，可以在上方回看之前的周次。"
        else -> "这一周不上课" to "校历里这一周为放假周，没有排课。"
    }
    HintCard(title, detail)
}

@Composable
private fun HintCard(title: String, detail: String) {
    Surface(
        shape = RoundedCornerShape(18.dp),
        color = ddlContentCard(),
        contentColor = MaterialTheme.colorScheme.onSurface,
    ) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

// ---------------------------------------------------------------- 日视图

@Composable
private fun DayModeContent(
    view: ScheduleWeekView,
    activeDay: Int,
    onPickDay: (Int) -> Unit,
    onOpenWeekMode: () -> Unit,
    onOpenCourse: (ScheduleCourseCell) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            view.days.forEach { day ->
                DayPill(
                    day = day,
                    selected = day.weekday == activeDay,
                    onClick = { onPickDay(day.weekday) },
                    modifier = Modifier.weight(1f),
                )
            }
        }
        val day = view.days.firstOrNull { it.weekday == activeDay } ?: view.days.firstOrNull()
        if (day == null || day.courses.isEmpty()) {
            Surface(
                shape = RoundedCornerShape(18.dp),
                color = ddlContentCard(),
                contentColor = MaterialTheme.colorScheme.onSurface,
            ) {
                Column(
                    Modifier.fillMaxWidth().padding(vertical = 28.dp, horizontal = 16.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text("这一天没有课", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    Text(
                        if (view.state == "holiday") "放假周，好好休息" else "点下面的按钮看整周安排",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (view.hasAnyCourse || view.state == "normal") {
                        TextButton(onClick = onOpenWeekMode) { Text("去周视图") }
                    }
                }
            }
        } else {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                day.courses.forEach { cell ->
                    DayCourseCard(cell, onClick = { onOpenCourse(cell) })
                }
            }
        }
    }
}

@Composable
private fun DayPill(day: ScheduleDayView, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(16.dp)
    val bg = when {
        selected -> scheme.primary
        day.isToday -> scheme.primary.copy(alpha = 0.12f)
        else -> ddlContentCard()
    }
    val fg = when {
        selected -> scheme.onPrimary
        day.isToday -> scheme.primary
        else -> scheme.onSurface
    }
    val sub = when {
        selected -> scheme.onPrimary.copy(alpha = 0.86f)
        else -> scheme.onSurfaceVariant
    }
    val weekdayLabel = "一二三四五六日".getOrNull(day.weekday - 1)?.toString() ?: "?"
    val dayNumber = remember(day.dateIso) {
        runCatching { LocalDate.parse(day.dateIso).dayOfMonth }.getOrDefault(0)
    }
    Column(
        modifier
            .clip(shape)
            .background(bg)
            .clickable(onClick = onClick)
            .padding(vertical = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(1.dp),
    ) {
        Text(weekdayLabel, style = MaterialTheme.typography.labelSmall, color = sub, fontWeight = FontWeight.Medium)
        Text(
            dayNumber.toString(),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = if (selected || day.isToday) FontWeight.Bold else FontWeight.SemiBold,
            color = fg,
        )
        if (day.courses.isNotEmpty()) {
            Row(horizontalArrangement = Arrangement.spacedBy(2.dp), verticalAlignment = Alignment.CenterVertically) {
                // 课程数：小圆点（≤3 个）或数字，避免挤压 7 列的窄药丸。
                if (day.courses.size <= 3) {
                    repeat(day.courses.size) {
                        Box(Modifier.size(4.dp).clip(CircleShape).background(fg.copy(alpha = 0.85f)))
                    }
                } else {
                    Text("${day.courses.size}节", fontSize = 9.sp, color = sub, lineHeight = 10.sp)
                }
            }
        } else {
            Box(Modifier.height(4.dp))
        }
    }
}

@Composable
private fun DayCourseCard(cell: ScheduleCourseCell, onClick: () -> Unit) {
    val dark = ddlIsDarkSurface()
    val tone = courseTone(cell.colorSeed, dark)
    val shape = RoundedCornerShape(18.dp)
    Surface(
        modifier = Modifier.fillMaxWidth().clip(shape).clickable(onClick = onClick),
        shape = shape,
        color = ddlContentCard(),
        contentColor = MaterialTheme.colorScheme.onSurface,
    ) {
        Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min)) {
            Box(Modifier.width(4.dp).fillMaxHeight().background(tone))
            Column(
                Modifier.weight(1f).padding(horizontal = 14.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        cell.name,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = tone,
                        modifier = Modifier.weight(1f, fill = false),
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (cell.isEvent) DdlTag("实验", MaterialTheme.colorScheme.tertiary)
                }
                val timeText = buildString {
                    if (cell.startTime.isNotBlank()) {
                        append(cell.startTime)
                        if (cell.endTime.isNotBlank()) append("-").append(cell.endTime)
                    }
                    if (cell.periodLabel.isNotBlank()) {
                        if (isNotEmpty()) append(" · ")
                        append(cell.periodLabel)
                    }
                }
                if (timeText.isNotBlank()) {
                    Text(timeText, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium)
                }
                val placeLine = listOf(cell.location, cell.teacher).filter { it.isNotBlank() }.joinToString(" · ")
                if (placeLine.isNotBlank()) {
                    Text(placeLine, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (cell.weeksLabel.isNotBlank()) {
                    Text(
                        cell.weeksLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

// ---------------------------------------------------------------- 周视图（WeekGrid）

private sealed interface GridRow {
    data class Slot(val slot: ScheduleSlotTime) : GridRow
    data class Band(val label: String) : GridRow
}

private val GridRowHeight = 58.dp
private val GridBandHeight = 18.dp
private const val GridAxisWidthDp = 38f

/** 7 大节 + 相邻节次间隔 ≥ 50 分钟时插入午休 / 晚休通栏分隔带（口径同 web WeekGrid）。 */
private fun buildGridRows(slots: List<ScheduleSlotTime>): List<GridRow> {
    if (slots.isEmpty()) return emptyList()
    val rows = mutableListOf<GridRow>()
    slots.forEachIndexed { index, slot ->
        if (index > 0) {
            val prevEnd = minutesOf(slots[index - 1].end)
            val start = minutesOf(slot.start)
            if (prevEnd != null && start != null && start - prevEnd >= 50) {
                val label = when {
                    start < 12 * 60 -> "上午"
                    start < 17 * 60 -> "午休"
                    else -> "晚休"
                }
                rows += GridRow.Band(label)
            }
        }
        rows += GridRow.Slot(slot)
    }
    return rows
}

private fun minutesOf(clock: String): Int? {
    val parts = clock.trim().split(':')
    if (parts.size != 2) return null
    val h = parts[0].toIntOrNull() ?: return null
    val m = parts[1].toIntOrNull() ?: return null
    return h * 60 + m
}

private fun rowSize(row: GridRow): Dp = when (row) {
    is GridRow.Slot -> GridRowHeight
    is GridRow.Band -> GridBandHeight
}

/** 第 [period] 节（1..7）在网格中的顶部偏移；越界返回 null。 */
private fun periodTop(rows: List<GridRow>, period: Int): Dp? {
    var top = 0.dp
    for (row in rows) {
        if (row is GridRow.Slot) {
            if (row.slot.period == period) return top
        }
        top += rowSize(row)
    }
    return null
}

private fun totalGridHeight(rows: List<GridRow>): Dp = rows.fold(0.dp) { acc, row -> acc + rowSize(row) }

private fun blockHeight(rows: List<GridRow>, startPeriod: Int, endPeriod: Int): Dp {
    val top = periodTop(rows, startPeriod) ?: return GridRowHeight
    val endTop = periodTop(rows, endPeriod + 1) ?: totalGridHeight(rows)
    val h = endTop - top
    return if (h > 0.dp) h else GridRowHeight
}

@Composable
private fun WeekGrid(
    view: ScheduleWeekView,
    nowMillis: Long,
    zone: ZoneId,
    onPickDay: (Int) -> Unit,
    onOpenCourse: (ScheduleCourseCell) -> Unit,
) {
    val rows = remember(view.slots) { buildGridRows(view.slots) }
    if (rows.isEmpty() || view.days.isEmpty()) {
        HintCard("暂无节次时间表", "同步课表后会显示按大节排布的周视图。")
        return
    }
    val scheme = MaterialTheme.colorScheme
    val dark = ddlIsDarkSurface()
    val totalHeight = remember(rows) { totalGridHeight(rows) }
    val axisWidth = GridAxisWidthDp.dp
    val now = remember(nowMillis, zone) { Instant.ofEpochMilli(nowMillis).atZone(zone) }
    val nowDate = now.toLocalDate().toString()
    val nowMinutes = now.hour * 60 + now.minute

    Surface(
        shape = RoundedCornerShape(20.dp),
        color = ddlContentCard(),
        contentColor = scheme.onSurface,
    ) {
        Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
            // 表头：星期 + 日号
            Row(Modifier.fillMaxWidth().padding(end = 4.dp)) {
                Spacer(Modifier.width(axisWidth))
                view.days.forEach { day ->
                    val weekdayLabel = "一二三四五六日".getOrNull(day.weekday - 1)?.toString() ?: "?"
                    val dayNumber = runCatching { LocalDate.parse(day.dateIso).dayOfMonth }.getOrDefault(0)
                    val headerBg = if (day.isToday) scheme.primary.copy(alpha = 0.14f) else Color.Transparent
                    val headerFg = if (day.isToday) scheme.primary else scheme.onSurface
                    Column(
                        Modifier
                            .weight(1f)
                            .padding(horizontal = 1.5.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(headerBg)
                            .clickable { onPickDay(day.weekday) }
                            .padding(vertical = 4.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(weekdayLabel, style = MaterialTheme.typography.labelSmall, color = headerFg, fontWeight = FontWeight.Medium)
                        Text(
                            dayNumber.toString(),
                            style = MaterialTheme.typography.labelLarge,
                            fontWeight = if (day.isToday) FontWeight.Bold else FontWeight.SemiBold,
                            color = headerFg,
                        )
                    }
                }
            }
            Spacer(Modifier.height(4.dp))
            Row(Modifier.fillMaxWidth()) {
                // 左轴：节次 / 开始 / 结束（三行制）
                Column(Modifier.width(axisWidth)) {
                    rows.forEach { row ->
                        when (row) {
                            is GridRow.Slot -> Column(
                                Modifier.fillMaxWidth().height(GridRowHeight),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.Center,
                            ) {
                                Text(
                                    "${row.slot.period}",
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = scheme.onSurface,
                                    lineHeight = 13.sp,
                                )
                                Text(row.slot.start, fontSize = 9.sp, color = scheme.onSurfaceVariant, lineHeight = 11.sp)
                                Text(row.slot.end, fontSize = 9.sp, color = scheme.onSurfaceVariant, lineHeight = 11.sp)
                            }
                            is GridRow.Band -> BandLabel(row.label, Modifier.fillMaxWidth().height(GridBandHeight))
                        }
                    }
                }
                // 7 天列
                BoxWithConstraints(Modifier.weight(1f).height(totalHeight)) {
                    val dayColumnWidth = maxWidth / 7
                    // 背景：节次分隔细线 + 午休/晚休通栏带
                    Column(Modifier.fillMaxSize()) {
                        rows.forEach { row ->
                            when (row) {
                                is GridRow.Slot -> Box(
                                    Modifier.fillMaxWidth().height(GridRowHeight),
                                    contentAlignment = Alignment.BottomStart,
                                ) {
                                    Box(
                                        Modifier.fillMaxWidth().padding(horizontal = 2.dp).height(0.5.dp)
                                            .background(scheme.outlineVariant.copy(alpha = 0.35f)),
                                    )
                                }
                                is GridRow.Band -> Box(
                                    Modifier.fillMaxWidth().height(GridBandHeight)
                                        .background(ddlNestedSurface().copy(alpha = 0.8f)),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        row.label,
                                        fontSize = 9.sp,
                                        color = scheme.onSurfaceVariant,
                                        textAlign = TextAlign.Center,
                                    )
                                }
                            }
                        }
                    }
                    // 天列分隔竖线
                    Row(Modifier.fillMaxSize()) {
                        repeat(7) { index ->
                            Box(Modifier.weight(1f).fillMaxHeight()) {
                                if (index > 0) {
                                    Box(
                                        Modifier.fillMaxHeight().width(0.5.dp)
                                            .background(scheme.outlineVariant.copy(alpha = 0.3f)),
                                    )
                                }
                            }
                        }
                    }
                    // 课程块（按天绝对定位、叠课并排）
                    view.days.forEachIndexed { dayIndex, day ->
                        val columnLeft = dayColumnWidth * dayIndex
                        Box(
                            Modifier
                                .offset(x = columnLeft)
                                .width(dayColumnWidth)
                                .height(totalHeight),
                        ) {
                            if (day.courses.isEmpty()) {
                                Text(
                                    "—",
                                    fontSize = 11.sp,
                                    color = scheme.onSurfaceVariant.copy(alpha = 0.55f),
                                    modifier = Modifier.align(Alignment.Center),
                                )
                            }
                            val clusters = clusterOverlapping(day.courses)
                            clusters.forEach { cluster ->
                                cluster.forEachIndexed { indexInCluster, cell ->
                                    val top = (periodTop(rows, cell.startPeriod) ?: return@forEachIndexed) + 1.5.dp
                                    val height = (blockHeight(rows, cell.startPeriod, cell.endPeriod) - 3.dp).coerceAtLeast(18.dp)
                                    val clusterWidth = dayColumnWidth / cluster.size
                                    val x = clusterWidth * indexInCluster
                                    val tone = courseTone(cell.colorSeed, dark)
                                    val ongoing = isOngoing(cell, day.dateIso, nowDate, nowMinutes)
                                    ScheduleGridBlock(
                                        cell = cell,
                                        tone = tone,
                                        ongoing = ongoing,
                                        modifier = Modifier
                                            .offset(x = x, y = top)
                                            .width(clusterWidth)
                                            .height(height)
                                            .padding(horizontal = 1.5.dp),
                                        onClick = { onOpenCourse(cell) },
                                    )
                                }
                            }
                            // 今天列「现在」红线
                            if (day.dateIso == nowDate) {
                                val lineY = nowLineOffset(rows, nowMinutes)
                                if (lineY != null) {
                                    Box(
                                        Modifier
                                            .offset(y = lineY)
                                            .fillMaxWidth()
                                            .padding(horizontal = 1.dp)
                                            .height(1.5.dp)
                                            .background(scheme.error),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun BandLabel(label: String, modifier: Modifier = Modifier) {
    Box(modifier, contentAlignment = Alignment.Center) {
        Text(label, fontSize = 9.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** 同一天里节次区间相交的课程归为一簇（簇内并排显示；不重叠的簇占满整列）。 */
private fun clusterOverlapping(courses: List<ScheduleCourseCell>): List<List<ScheduleCourseCell>> {
    if (courses.isEmpty()) return emptyList()
    val sorted = courses.sortedWith(compareBy({ it.startPeriod }, { it.endPeriod }))
    val clusters = mutableListOf<MutableList<ScheduleCourseCell>>()
    var clusterEnd = -1
    for (cell in sorted) {
        if (clusters.isEmpty() || cell.startPeriod > clusterEnd) {
            clusters += mutableListOf(cell)
            clusterEnd = cell.endPeriod
        } else {
            clusters.last() += cell
            if (cell.endPeriod > clusterEnd) clusterEnd = cell.endPeriod
        }
    }
    return clusters
}

@Composable
private fun ScheduleGridBlock(
    cell: ScheduleCourseCell,
    tone: Color,
    ongoing: Boolean,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(8.dp)
    val dark = ddlIsDarkSurface()
    val bg = tone.copy(alpha = if (dark) 0.24f else 0.14f)
    Column(
        modifier
            .clip(shape)
            .background(bg)
            .then(if (ongoing) Modifier.border(BorderStroke(1.5.dp, tone), shape) else Modifier)
            .clickable(onClick = onClick)
            .padding(horizontal = 4.dp, vertical = 3.dp),
        verticalArrangement = Arrangement.spacedBy(1.dp),
    ) {
        Text(
            cell.name,
            fontSize = 10.sp,
            lineHeight = 12.sp,
            fontWeight = FontWeight.Bold,
            color = tone,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        if (cell.location.isNotBlank()) {
            Text(
                "@${cell.location}",
                fontSize = 9.sp,
                lineHeight = 11.sp,
                color = tone.copy(alpha = 0.92f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (cell.teacher.isNotBlank()) {
            Text(
                cell.teacher,
                fontSize = 9.sp,
                lineHeight = 11.sp,
                color = tone.copy(alpha = 0.86f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

private fun isOngoing(cell: ScheduleCourseCell, dateIso: String, nowDate: String, nowMinutes: Int): Boolean {
    if (dateIso != nowDate) return false
    val start = minutesOf(cell.startTime) ?: return false
    val end = minutesOf(cell.endTime) ?: return false
    return nowMinutes in start until end
}

/** 今天列「现在」红线的纵向位置：落在某个大节内按分钟插值，课间不留线。 */
private fun nowLineOffset(rows: List<GridRow>, nowMinutes: Int): Dp? {
    for (row in rows) {
        if (row is GridRow.Slot) {
            val start = minutesOf(row.slot.start) ?: continue
            val end = minutesOf(row.slot.end) ?: continue
            if (nowMinutes in start until end) {
                val top = periodTop(rows, row.slot.period) ?: return null
                val fraction = (nowMinutes - start).toFloat() / (end - start).toFloat()
                return top + GridRowHeight * fraction
            }
        }
    }
    return null
}

/** 课程配色：按课程名哈希取 12 个色相之一；浅色压深、深色提亮，保证低饱和底上的文字可读。 */
internal fun courseTone(seed: Int, dark: Boolean): Color {
    val hue = (((seed % 12) + 12) % 12) * 30f
    return Color.hsl(hue = hue, saturation = 0.55f, lightness = if (dark) 0.72f else 0.40f)
}