package com.bjtu.helper.ddl.ui

import android.Manifest
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.bjtu.helper.ddl.data.DdlCalendar
import com.bjtu.helper.ddl.data.DdlDatabase
import com.bjtu.helper.ddl.data.DdlRepository
import com.bjtu.helper.ddl.data.DdlStats
import com.bjtu.helper.ddl.domain.DdlChecklist
import com.bjtu.helper.ddl.domain.DdlDates
import com.bjtu.helper.ddl.domain.DdlLabels
import com.bjtu.helper.ddl.domain.DdlSection
import com.bjtu.helper.ddl.domain.DdlTask
import com.bjtu.helper.ddl.domain.sectionTasks
import team.bjtuss.bjtuselfservice.shared.feature.ddl.DdlHostBridge
import team.bjtuss.bjtuselfservice.shared.feature.shell.LocalTopBarClearance

/**
 * DDL 模块根界面：由 androidApp 经 `LocalDdlContent` 注入到壳层的 DDL 一级页。
 * 全部功能数据落在本机 Room（bjtu-local.db）；平台作业 / 物理在线 / CITEL / 考试 / 手动作业
 * 只作为只读“导入源”，经 [DdlHostBridge] 读取上游已同步的快照。
 */
@Composable
fun DdlRoot(bridge: DdlHostBridge) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val repo = remember { DdlRepository(DdlDatabase.get(context).dao()) }
    val controller = remember(bridge) { DdlController(repo, bridge, context.applicationContext, scope) }
    val tasks by repo.tasks.collectAsState(initial = emptyList())
    val topClearance = LocalTopBarClearance.current

    // 系统日历：按需申请权限，申请结束后无论结果如何都执行动作（控制器里再判断权限并提示）。
    var pendingCalendarAction by remember { mutableStateOf<(() -> Unit)?>(null) }
    val calendarPermissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) {
        val action = pendingCalendarAction
        pendingCalendarAction = null
        action?.invoke()
    }
    val withCalendarPermission: (() -> Unit) -> Unit = { action ->
        if (DdlCalendar.hasPermission(context)) {
            action()
        } else {
            pendingCalendarAction = action
            calendarPermissionLauncher.launch(
                arrayOf(Manifest.permission.READ_CALENDAR, Manifest.permission.WRITE_CALENDAR),
            )
        }
    }

    val msg = controller.message
    LaunchedEffect(msg) {
        if (msg != null) {
            Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()
            controller.consumeMessage()
        }
    }

    DdlTheme {
        val todayIso = DdlDates.todayIso()
        val courseNames = remember(tasks, bridge) {
            (bridge.courseNames() + tasks.map { it.courseName })
                .map { it.trim() }
                .filter { it.isNotEmpty() }
                .distinct()
                .sorted()
        }
        val allTypes = remember(controller.customTypes) {
            listOf(DdlTask.TYPE_HOMEWORK, DdlTask.TYPE_EXAM, DdlTask.TYPE_OTHER) + controller.customTypes
        }
        val visible = filterTasks(tasks, controller.statusFilter, controller.courseFilter, controller.typeFilter, controller.query, todayIso)
        val sortedVisible = sortedForDisplay(visible, controller.sortMode)
        val sectioned = sectionTasks(sortedVisible)
        val doneCount = tasks.count { it.isDone }

        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = topClearance + 6.dp, bottom = 120.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item(key = "header") {
                DdlHeader(
                    controller = controller,
                    doneCount = doneCount,
                    courseNames = courseNames,
                    allTypes = allTypes,
                    onRefreshAll = {
                        DdlSources.ALL.forEach { controller.refreshSource(it) }
                    },
                )
            }

            val order = listOf(DdlSection.TODAY, DdlSection.OVERDUE, DdlSection.TOMORROW, DdlSection.THIS_WEEK, DdlSection.LATER)
            for (sec in order) {
                val list = sectioned.groups[sec].orEmpty()
                if (list.isEmpty()) continue
                item(key = "sec-${sec.name}") {
                    SectionHeader(sec.label, list.size, urgencyColor(sec.urgencyKey))
                }
                items(list, key = { it.id }) { task ->
                    val index = list.indexOfFirst { it.id == task.id }
                    DdlTaskCard(
                        task = task,
                        urgency = sec.urgencyKey,
                        showMove = true,
                        canMoveUp = index > 0,
                        canMoveDown = index < list.lastIndex,
                        onMoveUp = {
                            if (index > 0) {
                                swapInManualOrder(tasks, task.id, list[index - 1].id) { controller.reorder(it) }
                            }
                        },
                        onMoveDown = {
                            if (index < list.lastIndex) {
                                swapInManualOrder(tasks, task.id, list[index + 1].id) { controller.reorder(it) }
                            }
                        },
                        onToggle = { controller.toggleDone(task) },
                        onSnooze = { controller.snooze(task, 1) },
                        onClick = { controller.sheet = DdlSheet.Detail(task.id) },
                    )
                }
            }

            if (sectioned.done.isNotEmpty()) {
                item(key = "sec-done") {
                    SectionHeader(DdlSection.DONE.label, sectioned.done.size, MaterialTheme.colorScheme.onSurfaceVariant)
                }
                items(sectioned.done, key = { "done-${it.id}" }) { task ->
                    DdlTaskCard(
                        task = task,
                        urgency = "done",
                        showMove = false,
                        canMoveUp = false,
                        canMoveDown = false,
                        onMoveUp = {},
                        onMoveDown = {},
                        onToggle = { controller.toggleDone(task) },
                        onSnooze = { controller.snooze(task, 1) },
                        onClick = { controller.sheet = DdlSheet.Detail(task.id) },
                    )
                }
            }

            if (sortedVisible.isEmpty()) {
                item(key = "empty") {
                    EmptyDdl(
                        hasAny = tasks.isNotEmpty(),
                        filter = controller.statusFilter,
                        onNew = { controller.sheet = DdlSheet.Editor(null) },
                        onImport = { controller.sheet = DdlSheet.ImportHub },
                    )
                }
            }
        }

        DdlSheetHost(
            controller = controller,
            tasks = tasks,
            courseNames = courseNames,
            allTypes = allTypes,
            withCalendarPermission = withCalendarPermission,
        )
    }
}

/** 在全局手动顺序里交换两个任务的位置（只能看到本分组的相对顺序变化，但全局顺序保持稳定）。 */
private fun swapInManualOrder(tasks: List<DdlTask>, a: Long, b: Long, onReorder: (List<Long>) -> Unit) {
    val ids = sortedForDisplay(tasks, DdlSortModes.MANUAL).map { it.id }.toMutableList()
    val ia = ids.indexOf(a)
    val ib = ids.indexOf(b)
    if (ia < 0 || ib < 0) return
    ids[ia] = b
    ids[ib] = a
    onReorder(ids)
}

@Composable
private fun DdlHeader(
    controller: DdlController,
    doneCount: Int,
    courseNames: List<String>,
    allTypes: List<String>,
    onRefreshAll: () -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        // [交大小助手 P1.4] 已去掉顶部「待办 / 逾期 / 今日」统计三格与搜索框，只保留筛选与添加方式。

        // 状态筛选
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            listOf(
                DdlFilters.PENDING to "待办",
                DdlFilters.OVERDUE to "逾期",
                DdlFilters.DONE to "已完成",
                DdlFilters.ALL to "全部",
            ).forEach { (key, label) ->
                FilterChip(
                    selected = controller.statusFilter == key,
                    onClick = { controller.statusFilter = key },
                    label = { Text(label, fontSize = 13.sp) },
                )
            }
        }

        // 课程 / 类型 / 排序 下拉
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            DropdownChip(
                label = "课程",
                current = controller.courseFilter ?: "全部",
                options = listOf<Pair<String?, String>>(null to "全部") + courseNames.map { it as String? to it },
                onSelect = { controller.courseFilter = it },
            )
            DropdownChip(
                label = "类型",
                current = controller.typeFilter?.let { DdlLabels.typeLabel(it) } ?: "全部",
                options = listOf<Pair<String?, String>>(null to "全部") + allTypes.map { it as String? to DdlLabels.typeLabel(it) },
                onSelect = { controller.typeFilter = it },
            )
            DropdownChip(
                label = "排序",
                current = when (controller.sortMode) {
                    DdlSortModes.PRIORITY -> "优先级"
                    DdlSortModes.MANUAL -> "手动"
                    else -> "截止时间"
                },
                options = listOf(
                    DdlSortModes.DUE to "按截止时间",
                    DdlSortModes.PRIORITY to "按优先级",
                    DdlSortModes.MANUAL to "手动（卡片 ↑↓ 调整）",
                ),
                onSelect = { controller.changeSortMode(it ?: DdlSortModes.DUE) },
                nullOption = false,
            )
        }

        // 操作按钮
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Button(
                onClick = { controller.sheet = DdlSheet.Editor(null) },
                shape = RoundedCornerShape(14.dp),
                contentPadding = PaddingValues(horizontal = 18.dp, vertical = 10.dp),
            ) { Text("＋ 新建", fontWeight = FontWeight.SemiBold) }
            OutlinedButton(
                onClick = { controller.sheet = DdlSheet.ImportHub },
                shape = RoundedCornerShape(14.dp),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
            ) { Text("从平台导入") }
            OutlinedButton(
                onClick = { controller.sheet = DdlSheet.WeekBatch },
                shape = RoundedCornerShape(14.dp),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
            ) { Text("按教学周批量") }
            OutlinedButton(
                onClick = { controller.sheet = DdlSheet.TypeManager },
                shape = RoundedCornerShape(14.dp),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
            ) { Text("类型") }
            if (doneCount > 0) {
                TextButton(onClick = { controller.clearDone() }) {
                    Text("清空已完成（$doneCount）", color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

@Composable
private fun StatCard(label: String, value: Int, color: Color, modifier: Modifier = Modifier, active: Boolean, onClick: () -> Unit) {
    val bg = if (active) color.copy(alpha = 0.20f) else ddlNestedSurface()
    Column(
        modifier
            .clip(RoundedCornerShape(16.dp))
            .background(bg)
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 10.dp),
    ) {
        Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(
            "$value",
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
            color = if (value > 0) color else MaterialTheme.colorScheme.onSurface,
        )
    }
}

@Composable
private fun DropdownChip(
    label: String,
    current: String,
    options: List<Pair<String?, String>>,
    onSelect: (String?) -> Unit,
    nullOption: Boolean = true,
) {
    var expanded by remember { mutableStateOf(false) }
    val active = current != "全部"
    Box {
        val chipBg = if (active) MaterialTheme.colorScheme.secondaryContainer else ddlControlSurface()
        val chipFg = if (active) MaterialTheme.colorScheme.onSecondaryContainer else MaterialTheme.colorScheme.onSurfaceVariant
        Box(
            Modifier
                .clip(RoundedCornerShape(50))
                .background(chipBg)
                .clickable { expanded = true }
                .padding(horizontal = 12.dp, vertical = 7.dp),
        ) {
            Text(
                "$label：$current ▾",
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                color = chipFg,
            )
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            options.forEach { (key, text) ->
                DropdownMenuItem(
                    text = { Text(text, fontWeight = if (key == null && current == "全部" || text == current) FontWeight.Bold else FontWeight.Normal) },
                    onClick = {
                        expanded = false
                        onSelect(key)
                    },
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DdlTaskCard(
    task: DdlTask,
    urgency: String,
    showMove: Boolean,
    canMoveUp: Boolean,
    canMoveDown: Boolean,
    onMoveUp: () -> Unit,
    onMoveDown: () -> Unit,
    onToggle: () -> Unit,
    onSnooze: () -> Unit,
    onClick: () -> Unit,
) {
    val accent = ddlAccent()
    val uColor = urgencyColor(urgency)
    val checklist = task.checklist
    val plainNotes = remember(task.notes) { DdlChecklist.plain(task.notes).lineSequence().firstOrNull { it.isNotBlank() } ?: "" }
    val bg = if (task.isDone) ddlContentCard().copy(alpha = 0.6f) else ddlContentCard()

    Surface(
        shape = RoundedCornerShape(18.dp),
        color = bg,
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).clickable(onClick = onClick),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(start = 6.dp, end = 12.dp, top = 10.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Checkbox(
                checked = task.isDone,
                onCheckedChange = { onToggle() },
                colors = CheckboxDefaults.colors(checkedColor = accent, uncheckedColor = MaterialTheme.colorScheme.outline),
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        task.title,
                        modifier = Modifier.weight(1f),
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        textDecoration = if (task.isDone) TextDecoration.LineThrough else null,
                        color = if (task.isDone) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                    )
                    if (task.isHighPriority && !task.isDone) {
                        DdlTag("高优", urgencyColor("overdue"))
                    }
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    if (task.courseName.isNotBlank()) DdlTag(task.courseName, accent)
                    DdlTag(DdlLabels.typeLabel(task.type), MaterialTheme.colorScheme.onSurfaceVariant)
                    if (task.source.isNotBlank()) DdlTag(DdlLabels.sourceLabel(task.source), MaterialTheme.colorScheme.secondary)
                    if (task.calendarEventId != null) DdlTag("已进日历", urgencyColor("thisweek"))
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        if (task.isDone) "${task.dueDate} ${task.dueTime}" else DdlDates.relativeDueText(task),
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        color = if (task.isDone) MaterialTheme.colorScheme.onSurfaceVariant else uColor,
                    )
                    Text("· ${task.dueDate} ${task.dueTime}", fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (checklist.totalCount > 0) {
                    ProgressLine(checklist.doneCount, checklist.totalCount, accent)
                }
                if (plainNotes.isNotBlank() && !task.isDone) {
                    Text(
                        plainNotes,
                        fontSize = 12.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (showMove) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    TextButton(onClick = onMoveUp, enabled = canMoveUp, contentPadding = PaddingValues(0.dp), modifier = Modifier.width(34.dp).height(28.dp)) {
                        Text("↑", fontSize = 15.sp, color = if (canMoveUp) MaterialTheme.colorScheme.onSurfaceVariant else Color.Transparent)
                    }
                    TextButton(onClick = onMoveDown, enabled = canMoveDown, contentPadding = PaddingValues(0.dp), modifier = Modifier.width(34.dp).height(28.dp)) {
                        Text("↓", fontSize = 15.sp, color = if (canMoveDown) MaterialTheme.colorScheme.onSurfaceVariant else Color.Transparent)
                    }
                }
            }
        }
    }
}

@Composable
private fun EmptyDdl(hasAny: Boolean, filter: String, onNew: () -> Unit, onImport: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().padding(top = 48.dp, bottom = 24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            when {
                !hasAny -> "还没有 DDL"
                filter == DdlFilters.DONE -> "暂无已完成任务"
                filter == DdlFilters.OVERDUE -> "没有逾期任务"
                else -> "这个筛选下没有待办"
            },
            fontSize = 17.sp,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
            if (!hasAny) "点「＋ 新建」手动添加，或从课程平台作业 / 物理在线 / CITEL / 考试 / 手动作业一键导入" else "试试切换上面的状态、课程或类型筛选",
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 24.dp),
        )
        if (!hasAny) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Button(onClick = onNew, shape = RoundedCornerShape(14.dp)) { Text("新建 DDL") }
                OutlinedButton(onClick = onImport, shape = RoundedCornerShape(14.dp)) { Text("从平台导入") }
            }
        }
    }
}