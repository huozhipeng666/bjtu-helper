package com.bjtu.helper.ddl.ui

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.bjtu.helper.ddl.data.DdlCalendar
import com.bjtu.helper.ddl.data.DdlDraft
import com.bjtu.helper.ddl.data.DdlImportPreview
import com.bjtu.helper.ddl.data.DdlImportResult
import com.bjtu.helper.ddl.data.DdlRepository
import com.bjtu.helper.ddl.domain.DdlChecklist
import com.bjtu.helper.ddl.domain.DdlDates
import com.bjtu.helper.ddl.domain.DdlImportRules
import com.bjtu.helper.ddl.domain.DdlTask
import com.bjtu.helper.ddl.domain.ParsedChecklist
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import team.bjtuss.bjtuselfservice.shared.feature.ddl.DdlHostBridge
import team.bjtuss.bjtuselfservice.shared.feature.ddl.DdlSourceProvider

object DdlSources {
    const val HOMEWORK = "homework"
    const val PHYVLAB = "phyvlab"
    const val CITEL = "citel"
    const val EXAM = "exam"
    const val MANUAL = "manual"

    val ALL = listOf(HOMEWORK, PHYVLAB, CITEL, EXAM, MANUAL)

    fun label(source: String): String = when (source) {
        HOMEWORK -> "课程平台作业"
        PHYVLAB -> "物理在线"
        CITEL -> "CITEL 作业"
        EXAM -> "考试"
        MANUAL -> "手动作业"
        else -> source
    }
}

object DdlFilters {
    const val PENDING = "pending"
    const val DONE = "done"
    const val ALL = "all"
    const val OVERDUE = "overdue"
}

object DdlSortModes {
    const val DUE = "due"
    const val PRIORITY = "priority"
    const val MANUAL = "manual"
}

/** 任务表单草稿。 */
data class TaskDraft(
    val title: String,
    val type: String,
    val courseName: String,
    val dueDate: String,
    val dueTime: String,
    val priority: String,
    val notes: String,
    val addToCalendar: Boolean,
)

sealed interface DdlImportState {
    data object Loading : DdlImportState
    data class Loaded(
        val preview: DdlImportPreview,
        val selected: Set<String>,
        val result: DdlImportResult? = null,
    ) : DdlImportState

    data class Failed(val message: String) : DdlImportState
}

/**
 * DDL 界面的状态与动作（无需 lifecycle 依赖；所有状态变更都在主线程，DB 操作用 IO）。
 * 由 [DdlRoot] 用 remember 持有，离开 DDL 页即释放；持久数据全部在 Room。
 */
class DdlController(
    private val repo: DdlRepository,
    val bridge: DdlHostBridge,
    private val appContext: Context,
    private val scope: CoroutineScope,
) {
    var statusFilter by mutableStateOf(DdlFilters.PENDING)
    var courseFilter by mutableStateOf<String?>(null)
    var typeFilter by mutableStateOf<String?>(null)
    var query by mutableStateOf("")
    var sortMode by mutableStateOf(DdlSortModes.DUE)
    var customTypes by mutableStateOf<List<String>>(emptyList())
    var message by mutableStateOf<String?>(null)
    /** 详情/编辑/导入/类型管理 等底部弹层 */
    var sheet by mutableStateOf<DdlSheet>(DdlSheet.None)

    val importStates = mutableStateMapOf<String, DdlImportState>()

    init {
        scope.launch {
            customTypes = repo.loadCustomTypes()
            sortMode = repo.getSetting(DdlRepository.KEY_SORT_MODE) ?: DdlSortModes.DUE
        }
    }

    val nowIso: String get() = DdlDates.todayIso()

    fun toast(msg: String) {
        message = msg
    }

    fun consumeMessage() {
        message = null
    }

    fun changeSortMode(mode: String) {
        sortMode = mode
        scope.launch { repo.setSetting(DdlRepository.KEY_SORT_MODE, mode) }
        // 切回“按截止”时把 sortOrder 归一化，避免手动排序残留
        if (mode != DdlSortModes.MANUAL) {
            scope.launch {
                val ids = sortedForDisplay(repo.all(), mode).map { it.id }
                ids.takeIf { it.isNotEmpty() }?.let { repo.reorder(it) }
            }
        }
    }

    // ---------------------------------------------------------------- 导入

    fun providerOf(source: String): DdlSourceProvider? = when (source) {
        DdlSources.HOMEWORK -> bridge.homework
        DdlSources.PHYVLAB -> bridge.phyVlab
        DdlSources.CITEL -> bridge.citel
        DdlSources.EXAM -> bridge.exam
        DdlSources.MANUAL -> bridge.manual
        else -> null
    }

    fun refreshSource(source: String) {
        val provider = providerOf(source)
        if (provider == null) {
            importStates[source] = DdlImportState.Failed("当前暂时无法读取${DdlSources.label(source)}")
            return
        }
        importStates[source] = DdlImportState.Loading
        scope.launch {
            runCatching { provider.load() }
                .onSuccess { items ->
                    if (source == DdlSources.EXAM || source == DdlSources.MANUAL) {
                        // 考试/手动作业没有“已完成”概念，不需要自动勾选联动
                        val preview = repo.buildPreview(source, items)
                        val selected = preview.drafts.map { it.sourceKey }.filter { it !in preview.alreadyImportedKeys }.toSet()
                        importStates[source] = DdlImportState.Loaded(preview, selected)
                        return@onSuccess
                    }
                    val doneKeys = items.filter { it.completed }.map { it.sourceKey }
                    val autoDone = repo.autoCompleteFromSnapshot(source, doneKeys) { t ->
                        DdlCalendar.removeEvent(appContext, t.calendarEventId)
                        scope.launch { repo.update(t.copy(calendarEventId = null)) }
                    }
                    val preview = repo.buildPreview(source, items)
                    val selected = preview.drafts.map { it.sourceKey }
                        .filter { it !in preview.alreadyImportedKeys }
                        .toSet()
                    importStates[source] = DdlImportState.Loaded(preview, selected)
                    if (autoDone > 0) message = "已同步：$autoDone 项平台已完成，DDL 已自动勾选"
                }
                .onFailure { importStates[source] = DdlImportState.Failed(it.message ?: "读取失败") }
        }
    }

    fun toggleSelect(source: String, key: String) {
        val st = importStates[source] as? DdlImportState.Loaded ?: return
        val next = if (key in st.selected) st.selected - key else st.selected + key
        importStates[source] = st.copy(selected = next, result = null)
    }

    fun setSelection(source: String, keys: Set<String>) {
        val st = importStates[source] as? DdlImportState.Loaded ?: return
        importStates[source] = st.copy(selected = keys, result = null)
    }

    fun importSelected(source: String) {
        val st = importStates[source] as? DdlImportState.Loaded ?: return
        val drafts = st.preview.drafts.filter { it.sourceKey in st.selected }
        if (drafts.isEmpty()) {
            message = "请先勾选要导入的条目"
            return
        }
        scope.launch {
            val result = repo.importDrafts(source, drafts)
            if (DdlCalendar.hasPermission(appContext) && (result.added + result.claimed) > 0) {
                val toCalendar = repo.all().filter { it.source == source && it.sourceKey in drafts.map { d -> d.sourceKey } && it.calendarEventId == null && !it.isDone }
                for (t in toCalendar) {
                    val id = DdlCalendar.addEvent(appContext, t)
                    if (id != null) repo.update(t.copy(calendarEventId = id))
                }
            }
            importStates[source] = st.copy(
                selected = emptySet(),
                preview = st.preview.copy(alreadyImportedKeys = st.preview.alreadyImportedKeys + drafts.map { it.sourceKey }),
                result = result,
            )
            message = "已导入：新增 ${result.added} · 更新 ${result.updated} · 认领 ${result.claimed}"
        }
    }

    fun unlinkSource(source: String) {
        scope.launch {
            repo.all().filter { it.source == source || it.sourceKey.startsWith("$source:") }
                .forEach { DdlCalendar.removeEvent(appContext, it.calendarEventId) }
            val removed = repo.unlinkSource(source)
            importStates[source] = DdlImportState.Loaded(
                preview = DdlImportPreview(emptyList(), emptyList(), emptySet()),
                selected = emptySet(),
            )
            message = "已取消导入，移除 $removed 条 DDL"
        }
    }

    // ---------------------------------------------------------------- 任务操作

    fun toggleDone(task: DdlTask) {
        scope.launch {
            val next = repo.toggleDone(task)
            if (next.isDone && next.calendarEventId != null) {
                DdlCalendar.removeEvent(appContext, next.calendarEventId)
                repo.update(next.copy(calendarEventId = null))
            }
        }
    }

    fun snooze(task: DdlTask, days: Long) {
        scope.launch {
            val next = repo.snooze(task, days)
            var eventId = next.calendarEventId
            if (eventId != null && DdlCalendar.hasPermission(appContext)) {
                eventId = DdlCalendar.resync(appContext, eventId, next)
                repo.update(next.copy(calendarEventId = eventId))
            }
            message = "已顺延至 ${next.dueDate}"
        }
    }

    fun saveTask(existing: DdlTask?, d: TaskDraft, onSaved: (DdlTask) -> Unit = {}) {
        val title = d.title.trim()
        if (title.isEmpty()) {
            message = "请填写标题"
            return
        }
        if (!DdlDates.isValidDate(d.dueDate)) {
            message = "请选择截止日期"
            return
        }
        val time = if (d.dueTime.isBlank() || !DdlDates.isValidTime(d.dueTime)) "23:59" else d.dueTime
        scope.launch {
            repo.ensureCustomType(d.type)
            customTypes = repo.loadCustomTypes()
            val base = existing ?: DdlTask(title = title, dueDate = d.dueDate)
            var task = base.copy(
                title = title,
                type = d.type,
                courseName = d.courseName.trim(),
                dueDate = d.dueDate,
                dueTime = time,
                priority = d.priority,
                notes = d.notes,
            )
            val id = repo.save(task)
            task = task.copy(id = id)
            if (d.addToCalendar || task.calendarEventId != null) {
                if (!DdlCalendar.hasPermission(appContext)) {
                    repo.update(task.copy(calendarEventId = null))
                    if (d.addToCalendar) message = "未授予日历权限，任务已保存（未写入系统日历）"
                } else {
                    val newId = if (d.addToCalendar) {
                        DdlCalendar.resync(appContext, task.calendarEventId, task)
                    } else {
                        DdlCalendar.removeEvent(appContext, task.calendarEventId)
                        null
                    }
                    if (newId != task.calendarEventId) {
                        task = task.copy(calendarEventId = newId)
                        repo.update(task)
                    }
                    if (d.addToCalendar && newId == null) message = "未找到可写日历，任务已保存"
                }
            }
            sheet = DdlSheet.None
            onSaved(task)
        }
    }

    fun deleteTask(task: DdlTask) {
        scope.launch {
            DdlCalendar.removeEvent(appContext, task.calendarEventId)
            repo.delete(task.id)
            sheet = DdlSheet.None
            message = "已删除「${task.title}」"
        }
    }

    fun clearDone() {
        scope.launch {
            repo.all().filter { it.isDone }.forEach { DdlCalendar.removeEvent(appContext, it.calendarEventId) }
            val n = repo.clearDone()
            message = "已清空 $n 条已完成"
        }
    }

    fun toggleCalendarFor(task: DdlTask) {
        scope.launch {
            if (!DdlCalendar.hasPermission(appContext)) {
                message = "请先授予日历读写权限"
                return@launch
            }
            if (task.calendarEventId != null) {
                DdlCalendar.removeEvent(appContext, task.calendarEventId)
                repo.update(task.copy(calendarEventId = null))
                message = "已从系统日历移除"
            } else {
                val id = DdlCalendar.addEvent(appContext, task)
                if (id == null) {
                    message = "未找到可写日历"
                } else {
                    repo.update(task.copy(calendarEventId = id))
                    message = "已添加到系统日历（提前 30 分钟提醒）"
                }
            }
        }
    }

    fun reorder(orderedIds: List<Long>) {
        scope.launch {
            repo.reorder(orderedIds)
            if (sortMode != DdlSortModes.MANUAL) changeSortMode(DdlSortModes.MANUAL)
        }
    }

    // ---------------------------------------------------------------- Checklist

    fun toggleChecklist(task: DdlTask, lineIndex: Int) {
        scope.launch { repo.update(task.copy(notes = DdlChecklist.toggle(task.notes, lineIndex))) }
    }

    fun addChecklistStep(task: DdlTask, step: String) {
        if (step.isBlank()) return
        scope.launch { repo.update(task.copy(notes = DdlChecklist.appendOne(task.notes, step))) }
    }

    fun applyChecklistTemplate(task: DdlTask, template: DdlChecklist.Template) {
        scope.launch { repo.update(task.copy(notes = DdlChecklist.append(task.notes, template.steps))) }
    }

    fun removeChecklistLine(task: DdlTask, lineIndex: Int) {
        scope.launch { repo.update(task.copy(notes = DdlChecklist.remove(task.notes, lineIndex))) }
    }

    // ---------------------------------------------------------------- 类型池

    fun addCustomType(name: String) {
        scope.launch {
            val snapshot = customTypes
            repo.ensureCustomType(name)
            val next = repo.loadCustomTypes()
            customTypes = next
            if (next == snapshot && name.isNotBlank() && next.size >= com.bjtu.helper.ddl.domain.DdlLabels.MAX_TASK_TYPES) {
                message = "自定义类型最多 ${com.bjtu.helper.ddl.domain.DdlLabels.MAX_TASK_TYPES} 个"
            }
        }
    }

    fun removeCustomType(name: String) {
        scope.launch {
            repo.saveCustomTypes(customTypes - name)
            customTypes = repo.loadCustomTypes()
            if (typeFilter == name) typeFilter = null
        }
    }

    // ---------------------------------------------------------------- 批量：按教学周创建

    fun createByAcademicWeeks(
        title: String,
        selectedWeeks: Set<Int>,
        weekday: Int,
        dueTime: String,
        type: String,
        courseName: String,
        priority: String,
    ) {
        val base = title.trim()
        if (base.isEmpty()) {
            message = "请填写标题"
            return
        }
        val weeks = bridge.academicWeeks().filter { it.week in selectedWeeks }
        if (weeks.isEmpty()) {
            message = "请先选择教学周"
            return
        }
        scope.launch {
            repo.ensureCustomType(type)
            customTypes = repo.loadCustomTypes()
            val time = dueTime.takeIf { DdlDates.isValidTime(it) && it.isNotBlank() } ?: "23:59"
            var created = 0
            for (w in weeks) {
                val monday = DdlDates.parse(w.mondayIso) ?: continue
                val date = DdlDates.iso(monday.plusDays((weekday - 1).toLong()))
                val fullTitle = if (courseName.isBlank()) base else "$courseName · $base"
                val key = DdlImportRules.dedupeKey(fullTitle, date, time)
                val dup = repo.all().any {
                    DdlImportRules.dedupeKey(it.title, it.dueDate, it.dueTime) == key
                }
                if (dup) continue
                val task = DdlTask(
                    title = fullTitle,
                    type = type,
                    courseName = courseName.trim(),
                    dueDate = date,
                    dueTime = time,
                    priority = priority,
                    notes = "按教学周批量创建（第 ${w.week} 周）",
                    sortOrder = (w.week * 100 + weekday).toDouble(),
                )
                val id = repo.add(task)
                if (DdlCalendar.hasPermission(appContext)) {
                    val saved = task.copy(id = id)
                    val ev = DdlCalendar.addEvent(appContext, saved)
                    if (ev != null) repo.update(saved.copy(calendarEventId = ev))
                }
                created++
            }
            message = if (created == 0) "没有新建任务（均已存在或教学周为空）" else "已按教学周创建 $created 条 DDL"
            sheet = DdlSheet.None
        }
    }
}

/** DDL 页的弹层状态。 */
sealed interface DdlSheet {
    data object None : DdlSheet
    /** 新建/编辑表单；task 为 null 表示新建，presetDate 可预填截止日 */
    data class Editor(val task: DdlTask?, val presetDate: String? = null) : DdlSheet
    data class Detail(val taskId: Long) : DdlSheet
    data class Import(val source: String) : DdlSheet
    data object ImportHub : DdlSheet
    data object TypeManager : DdlSheet
    data object WeekBatch : DdlSheet
}

/** 纯排序帮手（列表展示与“归一化 sortOrder”共用）。 */
fun sortedForDisplay(tasks: List<DdlTask>, mode: String): List<DdlTask> = when (mode) {
    DdlSortModes.PRIORITY -> tasks.sortedWith(
        compareBy<DdlTask> { priorityRank(it.priority) }
            .thenBy { it.dueDate }
            .thenBy { it.dueTime },
    )
    DdlSortModes.MANUAL -> tasks.sortedWith(compareBy<DdlTask> { it.sortOrder }.thenBy { it.id })
    else -> tasks.sortedWith(
        compareBy<DdlTask> { it.dueDate }
            .thenBy { it.dueTime }
            .thenBy { priorityRank(it.priority) }
            .thenBy { it.id },
    )
}

fun priorityRank(p: String): Int = when (p) {
    DdlTask.PRIORITY_HIGH -> 0
    DdlTask.PRIORITY_MEDIUM -> 1
    else -> 2
}

/** 过滤（状态 tab + 课程 + 类型 + 搜索词）。 */
fun filterTasks(
    tasks: List<DdlTask>,
    status: String,
    course: String?,
    type: String?,
    query: String,
    todayIso: String,
): List<DdlTask> {
    val q = query.trim().lowercase()
    val todayDate = DdlDates.parse(todayIso) ?: DdlDates.today()
    return tasks.filter { t ->
        val passStatus = when (status) {
            DdlFilters.PENDING -> !t.isDone
            DdlFilters.DONE -> t.isDone
            DdlFilters.OVERDUE -> !t.isDone && (DdlDates.parse(t.dueDate)?.isBefore(todayDate) ?: false)
            else -> true
        }
        val passCourse = course == null || t.courseName == course
        val passType = type == null || t.type == type
        val passQuery = q.isEmpty() || t.title.lowercase().contains(q) || t.courseName.lowercase().contains(q) || t.notes.lowercase().contains(q)
        passStatus && passCourse && passType && passQuery
    }
}

/** 统计条：待办 / 逾期 / 今日。 */
fun statsOf(tasks: List<DdlTask>, todayIso: String): com.bjtu.helper.ddl.data.DdlStats {
    val pending = tasks.filter { !it.isDone }
    return com.bjtu.helper.ddl.data.DdlStats(
        pending = pending.size,
        overdue = pending.count { (DdlDates.parse(it.dueDate)?.isBefore(DdlDates.parse(todayIso) ?: DdlDates.today())) == true },
        today = pending.count { it.dueDate == todayIso },
    )
}