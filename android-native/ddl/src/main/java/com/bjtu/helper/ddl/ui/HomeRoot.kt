package com.bjtu.helper.ddl.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.bjtu.helper.ddl.data.DdlDatabase
import com.bjtu.helper.ddl.data.DdlRepository
import com.bjtu.helper.ddl.domain.DdlTask
import kotlinx.coroutines.delay
import team.bjtuss.bjtuselfservice.shared.feature.ddl.HomeCourseBrief
import team.bjtuss.bjtuselfservice.shared.feature.ddl.HomeExamBrief
import team.bjtuss.bjtuselfservice.shared.feature.ddl.HomeHostBridge
import team.bjtuss.bjtuselfservice.shared.feature.ddl.HomeWeekBrief
import team.bjtuss.bjtuselfservice.shared.feature.shell.LocalTopBarClearance
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit

/**
 * [交大小助手] 新首页：对齐交大小助手 web 版 HomeView 的三段式结构——
 * 顶部问候 + 「此刻」NowCard + 「接下来」AgendaList（课程 / DDL / 考试混排）+ 「本周」WeekGlance。
 *
 * 数据来源：课程来自上游课表快照（经 [HomeHostBridge.week] 注入的本周简报），
 * 考试来自 [HomeHostBridge.exams]，要交给「接下来」的任务直接读本机 Room（与 DDL 页同一份数据）。
 * 全部 @Composable 配色走环境里的 MaterialTheme.colorScheme，随全局主题切换。
 */
@Composable
fun AssistantHomeRoot(bridge: HomeHostBridge) {
    val context = LocalContext.current
    val repo = remember { DdlRepository(DdlDatabase.get(context).dao()) }
    val tasks by repo.tasks.collectAsState(initial = emptyList())
    val topClearance = LocalTopBarClearance.current

    var nowMillis by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(30_000)
            nowMillis = System.currentTimeMillis()
        }
    }
    val minuteKey = nowMillis / 60_000L
    val week = remember(minuteKey) { runCatching { bridge.week() }.getOrNull() ?: emptyWeekBrief() }
    val exams = remember(minuteKey) { runCatching { bridge.exams() }.getOrDefault(emptyList()) }

    val zone = remember { ZoneId.systemDefault() }
    val today = remember(minuteKey) { Instant.ofEpochMilli(nowMillis).atZone(zone).toLocalDate() }
    val nowInfo = remember(week, nowMillis) { computeNow(week, nowMillis, zone) }
    val agenda = remember(week, exams, tasks, nowMillis) { buildHomeAgenda(week, exams, tasks, nowMillis, zone) }
    val glance = remember(tasks, minuteKey) { computeWeekGlance(tasks, today, zone) }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = topClearance + 8.dp, bottom = 120.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item(key = "greeting") { HomeGreeting(week, today, nowMillis, zone) }
        item(key = "now") { NowCard(week, nowInfo, nowMillis, bridge) }
        item(key = "agenda_header") { HomeSectionTitle("接下来") }
        item(key = "agenda") { AgendaSection(agenda, minuteKey, bridge) }
        item(key = "glance") { WeekGlanceSection(glance, bridge) }
    }
}

/** 后台还没同步出课表时（或尚未登录会话）用的空白简报。 */
private fun emptyWeekBrief(): HomeWeekBrief = HomeWeekBrief(
    todayIso = "",
    weekNumber = null,
    totalWeeks = 0,
    state = "unknown",
    hasAnyCourse = false,
    days = emptyList(),
)

private fun homeGreeting(hour: Int): String = when {
    hour < 5 -> "夜深了"
    hour < 9 -> "早上好"
    hour < 12 -> "上午好"
    hour < 14 -> "中午好"
    hour < 18 -> "下午好"
    else -> "晚上好"
}

private fun weekdayCn(weekday: Int): String = when (weekday) {
    1 -> "周一"
    2 -> "周二"
    3 -> "周三"
    4 -> "周四"
    5 -> "周五"
    6 -> "周六"
    else -> "周日"
}

private fun weekTag(week: HomeWeekBrief): String = when {
    week.weekNumber != null -> "第 ${week.weekNumber} 教学周"
    week.state == "before" -> "开学前"
    week.state == "after" -> "已结课"
    week.state == "holiday" -> "放假周"
    else -> "本周"
}

@Composable
private fun HomeSectionTitle(title: String) {
    Text(
        text = title,
        modifier = Modifier.padding(start = 4.dp, top = 4.dp),
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.SemiBold,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
}

@Composable
private fun HomeGreeting(week: HomeWeekBrief, today: LocalDate, nowMillis: Long, zone: ZoneId) {
    val hour = Instant.ofEpochMilli(nowMillis).atZone(zone).hour
    Column(Modifier.padding(horizontal = 4.dp, vertical = 2.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(
            text = homeGreeting(hour),
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
            text = "${weekTag(week)} · ${today.monthValue}月${today.dayOfMonth}日 ${weekdayCn(today.dayOfWeek.value)}",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

// ---------------------------------------------------------------- 此刻

private sealed interface NowInfo {
    data class Ongoing(
        val course: HomeCourseBrief,
        val startMillis: Long,
        val endMillis: Long,
        val progress: Float,
        val remainingMinutes: Long,
    ) : NowInfo

    data class Next(
        val course: HomeCourseBrief,
        val startMillis: Long,
        val dayOffset: Int,
        val label: String,
    ) : NowInfo

    data class Quiet(val label: String, val hint: String) : NowInfo

    data object EmptySchedule : NowInfo
}

private fun millisOf(dateIso: String, time: String, fallback: String): Long? {
    val date = runCatching { LocalDate.parse(dateIso) }.getOrNull() ?: return null
    val raw = time.trim().takeIf { Regex("^\\d{1,2}:\\d{2}$").matches(it) } ?: fallback
    val parts = raw.split(':')
    val h = parts.getOrNull(0)?.toIntOrNull() ?: return null
    val m = parts.getOrNull(1)?.toIntOrNull() ?: return null
    return date.atTime(h.coerceIn(0, 23), m.coerceIn(0, 59)).atZone(ZoneId.systemDefault()).toInstant().toEpochMilli()
}

private fun computeNow(week: HomeWeekBrief, nowMillis: Long, zone: ZoneId): NowInfo {
    val today = week.days.firstOrNull { it.isToday }
    if (today != null) {
        val timed = today.courses.mapNotNull { c ->
            val start = millisOf(c.dateIso, c.startTime, "00:00") ?: return@mapNotNull null
            val end = millisOf(c.dateIso, c.endTime, "23:59") ?: return@mapNotNull null
            Triple(c, start, end)
        }.sortedBy { it.second }
        timed.firstOrNull { nowMillis >= it.second && nowMillis < it.third }?.let { (c, start, end) ->
            val total = (end - start).coerceAtLeast(1L)
            val progress = ((nowMillis - start).toFloat() / total.toFloat()).coerceIn(0f, 1f)
            return NowInfo.Ongoing(c, start, end, progress, ((end - nowMillis) / 60_000L).coerceAtLeast(1L))
        }
        timed.firstOrNull { it.second > nowMillis }?.let { (c, start, _) ->
            return NowInfo.Next(c, start, dayOffset = 0, label = "下一节课")
        }
    }
    // 今天没有更多课：往后找本周第一个有课的教学日。
    val todayWeekday = today?.weekday ?: Instant.ofEpochMilli(nowMillis).atZone(zone).toLocalDate().dayOfWeek.value
    for (day in week.days) {
        if (day.weekday <= todayWeekday) continue
        val first = day.courses.firstOrNull { it.startTime.isNotBlank() } ?: continue
        val start = millisOf(first.dateIso, first.startTime, "08:00") ?: continue
        val offset = day.weekday - todayWeekday
        val label = if (offset == 1) "明天第一节" else "${weekdayCn(day.weekday)}第一节"
        return NowInfo.Next(first, start, dayOffset = offset, label = label)
    }
    return when {
        week.weekNumber == null && week.state == "before" -> NowInfo.Quiet("还没开学", "开学前可以先看看校历，或者去课表页同步新学期课表")
        week.weekNumber == null && week.state == "after" -> NowInfo.Quiet("本学期已结课", "祝假期愉快")
        week.weekNumber == null && week.state == "holiday" -> NowInfo.Quiet("本周放假", "这周没有教学安排")
        !week.hasAnyCourse -> NowInfo.EmptySchedule
        else -> NowInfo.Quiet("本周无课", "这周的课已经上完啦，看看「接下来」还有什么要做的")
    }
}

@Composable
private fun courseTone(seed: Int): Color {
    val scheme = MaterialTheme.colorScheme
    val palette = listOf(scheme.primary, scheme.tertiary, scheme.secondary, scheme.error)
    return palette[Math.floorMod(seed, palette.size)]
}

private fun countdownText(startMillis: Long, nowMillis: Long): String {
    val diffMin = ((startMillis - nowMillis) / 60_000L).coerceAtLeast(1L)
    return if (diffMin < 60L) "还有 $diffMin 分钟" else "还有 ${diffMin / 60L} 小时 ${diffMin % 60L} 分"
}

@Composable
private fun NowCard(week: HomeWeekBrief, info: NowInfo, nowMillis: Long, bridge: HomeHostBridge) {
    val scheme = MaterialTheme.colorScheme
    val statusColor = when (info) {
        is NowInfo.Ongoing -> scheme.primary
        is NowInfo.Next -> if (info.dayOffset == 0) scheme.tertiary else scheme.secondary
        is NowInfo.Quiet -> scheme.onSurfaceVariant
        NowInfo.EmptySchedule -> scheme.onSurfaceVariant
    }
    Surface(shape = RoundedCornerShape(20.dp), color = ddlContentCard(), contentColor = scheme.onSurface) {
        Column(Modifier.fillMaxWidth().padding(18.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            when (info) {
                is NowInfo.Ongoing -> {
                    val c = info.course
                    NowLabelRow(label = "正在上课", color = statusColor, range = timeRange(c))
                    Text(c.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(courseSubtitle(c), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant)
                    Box(
                        Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)).background(statusColor.copy(alpha = 0.18f)),
                    ) {
                        Box(
                            Modifier.fillMaxWidth(info.progress.coerceIn(0.02f, 1f)).height(6.dp)
                                .clip(RoundedCornerShape(3.dp)).background(statusColor),
                        )
                    }
                    Text("还剩 ${info.remainingMinutes} 分钟", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = statusColor)
                }
                is NowInfo.Next -> {
                    val c = info.course
                    NowLabelRow(
                        label = info.label,
                        color = statusColor,
                        range = if (info.dayOffset == 0) timeRange(c) else "${c.dateIso.takeLast(5).replace('-', '/')} ${timeRange(c)}",
                    )
                    Text(c.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Text(courseSubtitle(c), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant)
                    val countdown = if (info.dayOffset == 0) countdownText(info.startMillis, nowMillis) else "还有 ${info.dayOffset} 天"
                    Text(countdown, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = statusColor)
                }
                is NowInfo.Quiet -> {
                    NowLabelRow(label = info.label, color = statusColor, range = null)
                    Text(info.hint, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant)
                }
                NowInfo.EmptySchedule -> {
                    val weekReady = week.todayIso.isNotEmpty()
                    NowLabelRow(label = if (weekReady) "空课表" else "课表还没同步", color = statusColor, range = null)
                    Text(
                        text = if (weekReady) "还没有课程数据，去课程表页同步一次本学期课表吧" else "打开后会读取本机缓存的课表；没有缓存时去课程表页同步一次",
                        style = MaterialTheme.typography.bodyMedium,
                        color = scheme.onSurfaceVariant,
                    )
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        FilledTonalButton(onClick = bridge.onOpenSchedule) { Text("去课程表页") }
                        TextButton(onClick = bridge.onOpenDdl) { Text("加一条 DDL") }
                    }
                }
            }
        }
    }
}

@Composable
private fun NowLabelRow(label: String, color: Color, range: String?) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(Modifier.width(8.dp).height(8.dp).clip(RoundedCornerShape(4.dp)).background(color))
        Text(label, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = color)
        Spacer(Modifier.weight(1f))
        if (!range.isNullOrBlank()) {
            Text(range, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

private fun timeRange(c: HomeCourseBrief): String =
    if (c.startTime.isBlank() || c.endTime.isBlank()) "" else "${c.startTime} - ${c.endTime}"

private fun courseSubtitle(c: HomeCourseBrief): String =
    listOf(c.periodLabel, c.location, c.teacher).filter { it.isNotBlank() }.joinToString(" · ")

// ---------------------------------------------------------------- 接下来（议程）

private enum class AgendaKind(val tag: String, val tagText: String) {
    COURSE("course", "课"),
    TASK("task", "作业"),
    EXAM("exam", "考试"),
}

private data class HomeAgendaItem(
    val key: String,
    val kind: AgendaKind,
    /** 排序 / 展示基准时刻 */
    val atMillis: Long,
    val title: String,
    val subtitle: String,
    /** 课程配色下标；非课程为 null */
    val colorSeed: Int? = null,
    /** > 0 表示已逾期天数（逾期置顶并标红） */
    val overdueDays: Int = 0,
)

private enum class AgendaFilter(val label: String, val kind: AgendaKind?) {
    ALL("全部", null),
    COURSE("课", AgendaKind.COURSE),
    TASK("作业", AgendaKind.TASK),
    EXAM("考试", AgendaKind.EXAM),
}

private fun buildHomeAgenda(
    week: HomeWeekBrief,
    exams: List<HomeExamBrief>,
    tasks: List<DdlTask>,
    nowMillis: Long,
    zone: ZoneId,
): List<HomeAgendaItem> {
    val items = mutableListOf<HomeAgendaItem>()
    val today = Instant.ofEpochMilli(nowMillis).atZone(zone).toLocalDate()
    val todayIso = today.toString()
    val monday = today.minusDays((today.dayOfWeek.value - 1).toLong())
    val sunday = monday.plusDays(6)
    val weekEndMillis = sunday.atTime(23, 59).atZone(zone).toInstant().toEpochMilli()

    // ① 考试：最近 3 场，不受「本周末」截断（下周的考试也要提前看到）。
    exams.filter { it.startMillis >= nowMillis }.sortedBy { it.startMillis }.take(3).forEach { e ->
        items += HomeAgendaItem(
            key = e.key,
            kind = AgendaKind.EXAM,
            atMillis = e.startMillis,
            title = e.title,
            subtitle = e.subtitle,
        )
    }

    // ② 课程：还没下课的（正在上的也保留），且开始时刻不超过本周日 23:59。
    for (day in week.days) {
        for (c in day.courses) {
            val start = millisOf(day.dateIso, c.startTime, "00:00") ?: continue
            val end = millisOf(day.dateIso, c.endTime, "23:59") ?: continue
            if (end <= nowMillis) continue
            if (start > weekEndMillis) continue
            items += HomeAgendaItem(
                key = c.key,
                kind = AgendaKind.COURSE,
                atMillis = start,
                title = c.name,
                subtitle = listOf(c.location, c.teacher).filter { it.isNotBlank() }.joinToString(" · ")
                    .ifBlank { c.periodLabel },
                colorSeed = c.colorSeed,
            )
        }
    }

    // ③ 任务（DDL）：只留未完成；逾期的不受右端裁剪，其余截止到本周日。
    for (t in tasks) {
        if (t.isDone) continue
        val dueDate = runCatching { LocalDate.parse(t.dueDate.trim()) }.getOrNull() ?: continue
        val due = millisOf(t.dueDate, t.dueTime, "23:59") ?: continue
        val overdueDays = if (dueDate < today) {
            ChronoUnit.DAYS.between(dueDate, today).toInt().coerceAtLeast(1)
        } else 0
        if (overdueDays == 0 && due > weekEndMillis) continue
        items += HomeAgendaItem(
            key = "task:${t.id}",
            kind = AgendaKind.TASK,
            atMillis = due,
            title = t.title,
            subtitle = listOf(t.courseName, if (t.dueTime.isNotBlank()) t.dueTime else "23:59").filter { it.isNotBlank() }.joinToString(" · "),
            overdueDays = overdueDays,
        )
    }

    // ④ 逾期置顶（按截止时刻升序），其余按时刻升序。
    return items.sortedWith(
        compareBy<HomeAgendaItem> { if (it.overdueDays > 0) 0 else 1 }
            .thenBy { it.atMillis }
            .thenBy { it.key },
    )
}

private fun agendaWhenLabel(item: HomeAgendaItem, today: LocalDate, zone: ZoneId): String {
    if (item.overdueDays > 0) return "已逾期 ${item.overdueDays} 天"
    val at = Instant.ofEpochMilli(item.atMillis).atZone(zone)
    val hm = "%02d:%02d".format(at.hour, at.minute)
    val diff = ChronoUnit.DAYS.between(today, at.toLocalDate())
    return when {
        diff == 0L -> "今天 $hm"
        diff == 1L -> "明天 $hm"
        diff in 2L..6L -> "${weekdayCn(at.dayOfWeek.value)} $hm"
        else -> "${at.monthValue}月${at.dayOfMonth}日 $hm"
    }
}

@Composable
private fun AgendaSection(agenda: List<HomeAgendaItem>, minuteKey: Long, bridge: HomeHostBridge) {
    var filter by remember { mutableStateOf(AgendaFilter.ALL) }
    var expanded by remember { mutableStateOf(false) }
    val zone = remember { ZoneId.systemDefault() }
    val today = remember(minuteKey) { Instant.ofEpochMilli(minuteKey * 60_000L).atZone(zone).toLocalDate() }
    val filtered = remember(agenda, filter) {
        if (filter.kind == null) agenda else agenda.filter { it.kind == filter.kind }
    }
    val visible = if (expanded) filtered else filtered.take(5)

    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            AgendaFilter.entries.forEach { option ->
                FilterChip(
                    selected = filter == option,
                    onClick = { filter = option; expanded = false },
                    label = { Text(option.label, fontSize = 13.sp) },
                    shape = RoundedCornerShape(10.dp),
                )
            }
        }
        if (visible.isEmpty()) {
            Surface(shape = RoundedCornerShape(16.dp), color = ddlContentCard(), contentColor = MaterialTheme.colorScheme.onSurface) {
                Column(
                    Modifier.fillMaxWidth().padding(20.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text("这周还没有安排", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    TextButton(onClick = bridge.onOpenDdl) { Text("加一条 DDL") }
                }
            }
        } else {
            visible.forEach { item ->
                AgendaRow(item, today, zone, onClick = {
                    when (item.kind) {
                        AgendaKind.COURSE -> bridge.onOpenSchedule()
                        AgendaKind.TASK -> bridge.onOpenDdl()
                        AgendaKind.EXAM -> bridge.onOpenExams()
                    }
                })
            }
            if (filtered.size > 5) {
                TextButton(onClick = { expanded = !expanded }, modifier = Modifier.align(Alignment.CenterHorizontally)) {
                    Text(if (expanded) "收起" else "展开全部 ${filtered.size} 条")
                }
            }
        }
    }
}

@Composable
private fun AgendaRow(item: HomeAgendaItem, today: LocalDate, zone: ZoneId, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val overdue = item.overdueDays > 0
    val whenLabel = agendaWhenLabel(item, today, zone)
    val tone = when {
        overdue -> scheme.error
        item.colorSeed != null -> courseTone(item.colorSeed)
        item.kind == AgendaKind.TASK -> scheme.primary
        else -> scheme.tertiary
    }
    val shape = RoundedCornerShape(16.dp)
    Surface(
        modifier = Modifier.fillMaxWidth().clip(shape).clickable(onClick = onClick),
        shape = shape,
        color = ddlContentCard(),
        contentColor = scheme.onSurface,
    ) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = whenLabel,
                modifier = Modifier.width(78.dp),
                style = MaterialTheme.typography.labelMedium,
                color = if (overdue) scheme.error else scheme.onSurfaceVariant,
                maxLines = 1,
            )
            Box(Modifier.width(3.dp).height(34.dp).clip(RoundedCornerShape(2.dp)).background(tone))
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(item.title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (item.subtitle.isNotBlank()) {
                    Text(item.subtitle, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            DdlTag(item.kind.tagText, tone)
        }
    }
}

// ---------------------------------------------------------------- 本周概览

private data class WeekGlance(val pending: Int, val overdue: Int, val done: Int, val total: Int) {
    val ratePercent: Int get() = if (total <= 0) 0 else (done * 100) / total
}

private fun computeWeekGlance(tasks: List<DdlTask>, today: LocalDate, zone: ZoneId): WeekGlance {
    val monday = today.minusDays((today.dayOfWeek.value - 1).toLong())
    val sunday = monday.plusDays(6)
    val nowMinutes = LocalTime.now(zone).let { it.hour * 60 + it.minute }
    var pending = 0
    var overdue = 0
    var done = 0
    var total = 0
    for (t in tasks) {
        val dueDate = runCatching { LocalDate.parse(t.dueDate.trim()) }.getOrNull() ?: continue
        if (t.isDone) {
            if (!dueDate.isBefore(monday) && !dueDate.isAfter(sunday)) {
                done += 1
                total += 1
            }
            continue
        }
        val dueMinutes = t.dueTime.split(':').let { p ->
            val h = p.getOrNull(0)?.toIntOrNull()
            val m = p.getOrNull(1)?.toIntOrNull()
            if (h != null && m != null) h * 60 + m else 23 * 60 + 59
        }
        if (dueDate.isBefore(today) || (dueDate == today && dueMinutes < nowMinutes)) {
            overdue += 1
        }
        if (!dueDate.isBefore(monday) && !dueDate.isAfter(sunday)) {
            pending += 1
            total += 1
        }
    }
    return WeekGlance(pending = pending, overdue = overdue, done = done, total = total)
}

@Composable
private fun WeekGlanceSection(glance: WeekGlance, bridge: HomeHostBridge) {
    val scheme = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(20.dp)
    Surface(
        modifier = Modifier.fillMaxWidth().clip(shape).clickable(onClick = bridge.onOpenDdl),
        shape = shape,
        color = ddlContentCard(),
        contentColor = scheme.onSurface,
    ) {
        Column(Modifier.fillMaxWidth().padding(18.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                GlanceStat("待办", "${glance.pending}", scheme.onSurface, Modifier.weight(1f))
                GlanceStat(
                    label = "逾期",
                    value = "${glance.overdue}",
                    color = if (glance.overdue > 0) scheme.error else scheme.onSurface,
                    modifier = Modifier.weight(1f),
                )
                GlanceStat(
                    label = "完成率",
                    value = if (glance.total > 0) "${glance.ratePercent}%" else "—",
                    color = if (glance.total > 0) scheme.primary else scheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                )
            }
            if (glance.total > 0) {
                ProgressLine(done = glance.done, total = glance.total, color = scheme.primary)
            }
            Text(
                text = when {
                    glance.overdue > 0 -> "有 ${glance.overdue} 条任务已逾期，点这里去 DDL 页处理"
                    glance.pending > 0 -> "本周还有 ${glance.pending} 条待办，点这里打开 DDL 页"
                    else -> "本周暂无待办，点这里去 DDL 页看看"
                },
                style = MaterialTheme.typography.bodySmall,
                color = if (glance.overdue > 0) scheme.error else scheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun GlanceStat(label: String, value: String, color: Color, modifier: Modifier = Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(value, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold, color = color)
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

