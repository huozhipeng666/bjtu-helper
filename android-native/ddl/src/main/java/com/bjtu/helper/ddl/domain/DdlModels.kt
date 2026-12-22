package com.bjtu.helper.ddl.domain

import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

/**
 * DDL 领域模型与纯函数（移植自交大小助手 web 版：lib/ddlSections.ts、lib/taskChecklist.ts、
 * server/src/ddlDraft.ts），保持与 web 版一致的分组、紧迫度、去重键与 Checklist 语义。
 */
data class DdlTask(
    val id: Long = 0,
    val title: String,
    /** homework | exam | other | 自定义类型名 */
    val type: String = "homework",
    val courseId: Long? = null,
    val courseName: String = "",
    /** yyyy-MM-dd */
    val dueDate: String,
    /** HH:mm；空串 = 只知道日期 */
    val dueTime: String = "23:59",
    /** high | medium | low */
    val priority: String = "medium",
    /** pending | done */
    val status: String = "pending",
    val notes: String = "",
    val sortOrder: Double = 0.0,
    /** homework:<id> / phyvlab:<id> / citel:<id> / exam:<id> / manual:<uuid> */
    val sourceKey: String = "",
    /** "" | homework | phyvlab | citel | exam | manual */
    val source: String = "",
    val createdAt: Long = 0,
    val completedAt: Long? = null,
    /** 已写入系统日历的事件 id（无则为 null） */
    val calendarEventId: Long? = null,
) {
    val isDone: Boolean get() = status == STATUS_DONE
    val isHighPriority: Boolean get() = priority == PRIORITY_HIGH
    val checklist: ParsedChecklist get() = DdlChecklist.parse(notes)

    companion object {
        const val STATUS_PENDING = "pending"
        const val STATUS_DONE = "done"
        const val TYPE_HOMEWORK = "homework"
        const val TYPE_EXAM = "exam"
        const val TYPE_OTHER = "other"
        const val PRIORITY_HIGH = "high"
        const val PRIORITY_MEDIUM = "medium"
        const val PRIORITY_LOW = "low"
    }
}

enum class DdlSection(val label: String, val urgencyKey: String) {
    TODAY("今日截止", "today"),
    OVERDUE("已逾期", "overdue"),
    TOMORROW("明天", "tomorrow"),
    THIS_WEEK("本周稍后", "thisweek"),
    LATER("更晚", "upcoming"),
    DONE("已完成", "done"),
}

data class SectionedTasks(
    val groups: Map<DdlSection, List<DdlTask>>,
    val done: List<DdlTask>,
    val pendingCount: Int,
    val overdueCount: Int,
    /** taskId -> 紧迫度 key（today/overdue/tomorrow/thisweek/upcoming） */
    val urgencyById: Map<Long, String>,
)

object DdlDates {
    private val ISO_DATE = Regex("^\\d{4}-\\d{2}-\\d{2}$")
    private val TIME = Regex("^([01]\\d|2[0-3]):[0-5]\\d$")
    private val formatter: DateTimeFormatter = DateTimeFormatter.ISO_LOCAL_DATE

    fun today(): LocalDate = LocalDate.now()

    fun isValidDate(value: String): Boolean = ISO_DATE.matches(value) && runCatching { LocalDate.parse(value) }.isSuccess

    fun isValidTime(value: String): Boolean = value.isEmpty() || TIME.matches(value)

    fun parse(value: String): LocalDate? = runCatching { LocalDate.parse(value.trim(), formatter) }.getOrNull()

    fun iso(date: LocalDate): String = date.format(formatter)

    fun todayIso(): String = iso(today())

    /** 本周日（周一为一周第一天；web 版 daysBetween(today, 本周日) 同口径）。 */
    fun weekEnd(today: LocalDate = today()): LocalDate {
        val dow = today.dayOfWeek.value // 1=周一 … 7=周日
        return today.plusDays((7 - dow).toLong())
    }

    fun daysBetween(fromIso: String, toIso: String): Long {
        val from = parse(fromIso) ?: return 0
        val to = parse(toIso) ?: return 0
        return ChronoUnit.DAYS.between(from, to)
    }

    fun addDays(iso: String, days: Long): String {
        val d = parse(iso) ?: return iso
        return iso(d.plusDays(days))
    }

    fun nowEpochSeconds(): Long = System.currentTimeMillis() / 1000

    fun nowEpochMillis(): Long = System.currentTimeMillis()

    /** 截止日期+时间 → 本地时间；时间非法/为空时按当天 23:59:59 处理。 */
    fun dueDateTime(task: DdlTask): LocalDate? {
        val date = parse(task.dueDate) ?: return null
        return date
    }

    fun isOverdue(task: DdlTask, now: LocalDate = today(), hour: Int = LocalTime.now().hour, minute: Int = LocalTime.now().minute): Boolean {
        if (task.isDone) return false
        val date = parse(task.dueDate) ?: return false
        if (date.isBefore(now)) return true
        if (date.isAfter(now)) return false
        val t = task.dueTime.takeIf { TIME.matches(it) } ?: "23:59"
        val h = t.substring(0, 2).toInt()
        val m = t.substring(3, 5).toInt()
        return h < hour || (h == hour && m < minute)
    }

    /** 相对截止文案（5 档）：已逾期 / 今天 / 明天 / 还有 N 天 / 已过期。 */
    fun relativeDueText(task: DdlTask, today: LocalDate = today()): String {
        val date = parse(task.dueDate) ?: return task.dueDate
        val diff = ChronoUnit.DAYS.between(today, date)
        val timePart = task.dueTime.takeIf { it.isNotBlank() }?.let { " $it" } ?: ""
        val overdue = isOverdue(task, today)
        return when {
            task.isDone -> "${task.dueDate.substring(5)}$timePart"
            diff < 0L || (overdue && diff == 0L) -> if (diff == 0L) "今天已过期$timePart" else "已逾期 ${-diff} 天"
            diff == 0L -> "今天$timePart 截止"
            diff == 1L -> "明天$timePart 截止"
            diff <= 7L -> "还有 ${diff} 天"
            else -> "${task.dueDate.substring(5)}$timePart"
        }
    }
}

fun sectionOf(dueDate: String, today: LocalDate, weekEnd: LocalDate): DdlSection {
    val date = DdlDates.parse(dueDate) ?: return DdlSection.LATER
    return when {
        date.isBefore(today) -> DdlSection.OVERDUE
        date.isEqual(today) -> DdlSection.TODAY
        date.isEqual(today.plusDays(1)) -> DdlSection.TOMORROW
        !date.isAfter(weekEnd) -> DdlSection.THIS_WEEK
        else -> DdlSection.LATER
    }
}

/**
 * 一次遍历切档（与 web 版 sectionTasks 同序：今日 → 逾期 → 明天 → 本周稍后 → 更晚，最后已完成）。
 * 入参应已按状态 tab / 课程 / 类型筛选。
 */
fun sectionTasks(tasks: List<DdlTask>, today: LocalDate = DdlDates.today(), weekEnd: LocalDate = DdlDates.weekEnd(today)): SectionedTasks {
    val groups = LinkedHashMap<DdlSection, MutableList<DdlTask>>()
    DdlSection.entries.filter { it != DdlSection.DONE }.forEach { groups[it] = mutableListOf() }
    val done = mutableListOf<DdlTask>()
    val urgency = HashMap<Long, String>()
    var pending = 0
    var overdue = 0
    for (t in tasks) {
        if (t.isDone) {
            done += t
            continue
        }
        val sec = sectionOf(t.dueDate, today, weekEnd)
        groups.getValue(sec) += t
        urgency[t.id] = sec.urgencyKey
        pending++
        if (sec == DdlSection.OVERDUE) overdue++
    }
    return SectionedTasks(groups, done, pending, overdue, urgency)
}

// ---------------------------------------------------------------- Checklist

data class ChecklistItem(val lineIndex: Int, val checked: Boolean, val text: String)

data class ParsedChecklist(val items: List<ChecklistItem>, val doneCount: Int, val totalCount: Int) {
    val progressText: String? get() = if (totalCount > 0) "$doneCount/$totalCount" else null
}

object DdlChecklist {
    private val CHECKBOX_LINE = Regex("^(\\s*)-\\s*\\[([ xX])]\\s+(.+)$")

    data class Template(val label: String, val steps: List<String>)

    val TEMPLATES = listOf(
        Template("实验报告三步", listOf("预习实验原理", "完成实验并记录数据", "撰写并提交报告")),
        Template("大作业拆分", listOf("梳理需求与资料", "完成核心实现", "自测检查并提交")),
    )

    /** 解析备注里的 `- [ ] 步骤` / `- [x] 步骤`；普通备注行原样忽略。 */
    fun parse(notes: String?): ParsedChecklist {
        if (notes.isNullOrEmpty() || !notes.contains('[')) return ParsedChecklist(emptyList(), 0, 0)
        val lines = notes.split("\n")
        val items = ArrayList<ChecklistItem>()
        var done = 0
        lines.forEachIndexed { index, raw ->
            val m = CHECKBOX_LINE.matchEntire(raw.trimEnd('\r')) ?: return@forEachIndexed
            val checked = m.groupValues[2].equals("x", ignoreCase = true)
            val text = m.groupValues[3].trim()
            if (text.isEmpty()) return@forEachIndexed
            if (checked) done++
            items += ChecklistItem(index, checked, text)
        }
        return ParsedChecklist(items, done, items.size)
    }

    /** 切换指定行的复选框，保留原有空白与其他行。 */
    fun toggle(notes: String, lineIndex: Int): String {
        val lines = notes.split("\n").toMutableList()
        val target = lines.getOrNull(lineIndex) ?: return notes
        val cr = if (target.endsWith("\r")) "\r" else ""
        val m = CHECKBOX_LINE.matchEntire(target.trimEnd('\r')) ?: return notes
        val next = if (m.groupValues[2].equals("x", ignoreCase = true)) " " else "x"
        lines[lineIndex] = "${m.groupValues[1]}- [$next] ${m.groupValues[3]}$cr"
        return lines.joinToString("\n")
    }

    /** 追加若干条未完成步骤，不覆盖已有备注。 */
    fun append(notes: String, steps: List<String>): String {
        val cleaned = steps.map { it.trim() }.filter { it.isNotEmpty() }
        if (cleaned.isEmpty()) return notes
        val additions = cleaned.joinToString("\n") { "- [ ] $it" }
        val trimmed = notes.trimEnd('\n', '\r')
        return if (trimmed.isEmpty()) additions else "$trimmed\n$additions"
    }

    fun appendOne(notes: String, step: String): String = append(notes, listOf(step))

    fun remove(notes: String, lineIndex: Int): String {
        val lines = notes.split("\n").toMutableList()
        if (lineIndex !in lines.indices) return notes
        lines.removeAt(lineIndex)
        return lines.joinToString("\n")
    }

    /** 去掉所有复选框行后的普通备注。 */
    fun plain(notes: String?): String {
        if (notes.isNullOrEmpty()) return ""
        return notes.split("\n")
            .filter { line -> CHECKBOX_LINE.matchEntire(line.trimEnd('\r')) == null }
            .joinToString("\n").trim()
    }
}

// ---------------------------------------------------------------- 类型 / 优先级 / 来源

object DdlLabels {
    const val MAX_TASK_TYPES = 12

    private val BUILTIN = linkedMapOf(
        DdlTask.TYPE_HOMEWORK to "作业",
        DdlTask.TYPE_EXAM to "考试",
        DdlTask.TYPE_OTHER to "其他",
    )

    fun typeLabel(type: String): String = BUILTIN[type] ?: type

    fun isBuiltinType(type: String): Boolean = BUILTIN.containsKey(type)

    fun priorityLabel(priority: String): String = when (priority) {
        DdlTask.PRIORITY_HIGH -> "高"
        DdlTask.PRIORITY_LOW -> "低"
        else -> "中"
    }

    /** 来源中文名（用于标题前缀，与 web 版 ddlDraft.ts 的 DDL_SOURCE_LABEL 保持一致）。 */
    val SOURCE_LABEL = mapOf(
        "homework" to "课程平台作业",
        "phyvlab" to "物理在线",
        "citel" to "CITEL 作业",
        "exam" to "考试",
        "manual" to "手动作业",
    )

    fun sourceLabel(source: String): String = SOURCE_LABEL[source] ?: "平台作业"
}

object DdlImportRules {
    const val TITLE_SEP = " · "

    /** 标题前缀（取消导入兜底匹配用）。 */
    fun titlePrefix(source: String): String = DdlLabels.sourceLabel(source) + TITLE_SEP

    /** `课程平台作业 · 高等数学 · 第一次作业`（课程名/标题为空时自动省略）。 */
    fun title(source: String, courseName: String, title: String): String {
        val parts = ArrayList<String>()
        parts += DdlLabels.sourceLabel(source)
        val course = courseName.replace(Regex("\\s+"), " ").trim()
        if (course.isNotEmpty()) parts += course
        val name = title.replace(Regex("\\s+"), " ").trim()
        if (name.isNotEmpty()) parts += name
        return parts.joinToString(TITLE_SEP)
    }

    /** 去重键：标题|截止日期|截止时间（与 web / server 的 ddlDedupeKey 逐字一致）。 */
    fun dedupeKey(title: String, dueDate: String, dueTime: String): String = "$title|$dueDate|$dueTime"

    private val STAMP = Regex("^(\\d{4}-\\d{2}-\\d{2})(?:[ T](\\d{2}:\\d{2})(?::\\d{2})?)?")

    /** 平台本地墙上时间字符串 → (date, time)；不做时区换算。 */
    fun parseLocalStamp(raw: String): Pair<String, String>? {
        val m = STAMP.find(raw.trim()) ?: return null
        return m.groupValues[1] to m.groupValues[2]
    }

    /** epoch 秒 → 北京时间 (dateISO, HH:mm)，分钟向下取整（宁可早提醒不迟到）。 */
    fun epochToLocalStamp(epochSeconds: Long): Pair<String, String>? {
        if (epochSeconds <= 0) return null
        return runCatching {
            val dt = java.time.Instant.ofEpochSecond(epochSeconds).atZone(java.time.ZoneId.of("Asia/Shanghai"))
            val p = { n: Int -> if (n < 10) "0$n" else "$n" }
            "${dt.year}-${p(dt.monthValue)}-${p(dt.dayOfMonth)}" to "${p(dt.hour)}:${p(dt.minute)}"
        }.getOrNull()
    }
}