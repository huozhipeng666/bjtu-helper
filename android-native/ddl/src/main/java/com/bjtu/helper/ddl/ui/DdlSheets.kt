package com.bjtu.helper.ddl.ui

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
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CheckboxDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.bjtu.helper.ddl.data.DdlCalendar
import com.bjtu.helper.ddl.domain.DdlChecklist
import com.bjtu.helper.ddl.domain.DdlDates
import com.bjtu.helper.ddl.domain.DdlLabels
import com.bjtu.helper.ddl.domain.DdlTask

@Composable
fun DdlSheetHost(
    controller: DdlController,
    tasks: List<DdlTask>,
    courseNames: List<String>,
    allTypes: List<String>,
    withCalendarPermission: (() -> Unit) -> Unit,
) {
    when (val sheet = controller.sheet) {
        DdlSheet.None -> Unit
        is DdlSheet.Detail -> {
            val task = tasks.firstOrNull { it.id == sheet.taskId }
            if (task == null) {
                LaunchedEffect(sheet.taskId) { controller.sheet = DdlSheet.None }
            } else {
                DdlDetailSheet(controller, task, withCalendarPermission)
            }
        }
        is DdlSheet.Editor -> DdlEditorSheet(controller, sheet.task, sheet.presetDate, courseNames, allTypes, withCalendarPermission)
        is DdlSheet.Import -> DdlImportSheet(controller, sheet.source, tasks)
        DdlSheet.ImportHub -> DdlImportHubSheet(controller, tasks)
        DdlSheet.TypeManager -> DdlTypeManagerSheet(controller)
        DdlSheet.WeekBatch -> DdlWeekBatchSheet(controller, courseNames)
    }
}

// ================================================================ 详情

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DdlDetailSheet(
    controller: DdlController,
    task: DdlTask,
    withCalendarPermission: (() -> Unit) -> Unit,
) {
    val accent = ddlAccent()
    val checklist = task.checklist
    val plain = remember(task.notes) { DdlChecklist.plain(task.notes) }
    var step by remember { mutableStateOf("") }
    var confirmDelete by remember { mutableStateOf(false) }
    val inCalendar = task.calendarEventId != null
    val dueColor = if (task.isDone) MaterialTheme.colorScheme.onSurfaceVariant else urgencyColor(sectionOfTask(task))

    DdlBottomSheet(title = task.title, onDismiss = { controller.sheet = DdlSheet.None }) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (task.courseName.isNotBlank()) DdlTag(task.courseName, accent)
            DdlTag(DdlLabels.typeLabel(task.type), MaterialTheme.colorScheme.onSurfaceVariant)
            DdlTag("优先级 ${DdlLabels.priorityLabel(task.priority)}", urgencyColor(if (task.isHighPriority) "overdue" else "later"))
            if (task.source.isNotBlank()) DdlTag(DdlLabels.sourceLabel(task.source), MaterialTheme.colorScheme.secondary)
            if (task.isDone) DdlTag("已完成", MaterialTheme.colorScheme.onSurfaceVariant)
            if (inCalendar) DdlTag("系统日历已提醒", urgencyColor("thisweek"))
        }

        Text(
            "截止 ${task.dueDate} ${task.dueTime} · ${DdlDates.relativeDueText(task)}",
            fontSize = 13.sp,
            fontWeight = FontWeight.Medium,
            color = dueColor,
        )

        if (plain.isNotBlank()) {
            Text(plain, fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        // 清单
        Text("步骤清单", fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
        if (checklist.totalCount == 0) {
            Text("暂无步骤，可按模板添加或自己写一条。", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            ProgressLine(checklist.doneCount, checklist.totalCount, accent)
            checklist.items.forEach { item ->
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Checkbox(
                        checked = item.checked,
                        onCheckedChange = { controller.toggleChecklist(task, item.lineIndex) },
                        colors = CheckboxDefaults.colors(checkedColor = accent),
                    )
                    Text(
                        item.text,
                        modifier = Modifier.weight(1f),
                        fontSize = 14.sp,
                        textDecoration = if (item.checked) TextDecoration.LineThrough else null,
                        color = if (item.checked) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                    )
                    TextButton(onClick = { controller.removeChecklistLine(task, item.lineIndex) }) {
                        Text("移除", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = step,
                onValueChange = { step = it },
                modifier = Modifier.weight(1f),
                placeholder = { Text("添加一步…", fontSize = 13.sp) },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
            )
            TextButton(onClick = {
                controller.addChecklistStep(task, step)
                step = ""
            }) { Text("添加") }
        }
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            DdlChecklist.TEMPLATES.forEach { tpl ->
                OutlinedButton(
                    onClick = { controller.applyChecklistTemplate(task, tpl) },
                    shape = RoundedCornerShape(12.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    modifier = Modifier.height(34.dp),
                ) { Text("＋ ${tpl.label}", fontSize = 12.sp) }
            }
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        // 顺延
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("顺延", fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            listOf(1L to "+1 天", 3L to "+3 天", 7L to "+7 天").forEach { (days, label) ->
                OutlinedButton(
                    onClick = { controller.snooze(task, days) },
                    shape = RoundedCornerShape(12.dp),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                    modifier = Modifier.height(34.dp),
                ) { Text(label, fontSize = 12.sp) }
            }
        }

        // 主操作
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(
                onClick = { controller.toggleDone(task) },
                modifier = Modifier.weight(1f),
                shape = RoundedCornerShape(14.dp),
            ) { Text(if (task.isDone) "恢复为待办" else "标记完成") }
            OutlinedButton(
                onClick = { controller.sheet = DdlSheet.Editor(task) },
                modifier = Modifier.weight(1f),
                shape = RoundedCornerShape(14.dp),
            ) { Text("编辑") }
        }
        OutlinedButton(
            onClick = {
                if (inCalendar) {
                    controller.toggleCalendarFor(task)
                } else {
                    withCalendarPermission { controller.toggleCalendarFor(task) }
                }
            },
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(14.dp),
        ) { Text(if (inCalendar) "从系统日历移除" else "添加到系统日历（提前 30 分钟提醒）") }

        TextButton(
            onClick = { confirmDelete = true },
            modifier = Modifier.fillMaxWidth(),
            colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
        ) { Text("删除这条 DDL") }
    }

    if (confirmDelete) {
        AlertDialog(
            onDismissRequest = { confirmDelete = false },
            title = { Text("删除 DDL") },
            text = { Text("确定删除「${task.title}」吗？${if (inCalendar) "系统日历里的提醒也会一并移除。" else ""}") },
            confirmButton = {
                TextButton(onClick = {
                    confirmDelete = false
                    controller.deleteTask(task)
                }) { Text("删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmDelete = false }) { Text("取消") }
            },
        )
    }
}

private fun sectionOfTask(task: DdlTask): String {
    val today = DdlDates.today()
    return when (com.bjtu.helper.ddl.domain.sectionOf(task.dueDate, today, DdlDates.weekEnd(today))) {
        com.bjtu.helper.ddl.domain.DdlSection.TODAY -> "today"
        com.bjtu.helper.ddl.domain.DdlSection.OVERDUE -> "overdue"
        com.bjtu.helper.ddl.domain.DdlSection.TOMORROW -> "tomorrow"
        com.bjtu.helper.ddl.domain.DdlSection.THIS_WEEK -> "thisweek"
        else -> "later"
    }
}

// ================================================================ 新建 / 编辑

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DdlEditorSheet(
    controller: DdlController,
    existing: DdlTask?,
    presetDate: String?,
    courseNames: List<String>,
    allTypes: List<String>,
    withCalendarPermission: (() -> Unit) -> Unit,
) {
    val context = LocalContext.current
    val key = existing?.id ?: -1L
    var title by remember(key) { mutableStateOf(existing?.title ?: "") }
    var type by remember(key) { mutableStateOf(existing?.type ?: DdlTask.TYPE_HOMEWORK) }
    var courseName by remember(key) { mutableStateOf(existing?.courseName ?: "") }
    var dueDate by remember(key) { mutableStateOf(existing?.dueDate ?: (presetDate ?: DdlDates.todayIso())) }
    var dueTime by remember(key) { mutableStateOf(existing?.dueTime ?: "23:59") }
    var priority by remember(key) { mutableStateOf(existing?.priority ?: DdlTask.PRIORITY_MEDIUM) }
    var notes by remember(key) { mutableStateOf(existing?.notes ?: "") }
    var addToCalendar by remember(key) { mutableStateOf(existing?.calendarEventId != null) }
    var newType by remember { mutableStateOf("") }
    var step by remember { mutableStateOf("") }
    var courseMenu by remember { mutableStateOf(false) }

    val today = DdlDates.today()
    val datePresets = listOf(
        "今天" to DdlDates.iso(today),
        "明天" to DdlDates.iso(today.plusDays(1)),
        "本周末" to DdlDates.iso(DdlDates.weekEnd(today)),
        "下周一" to DdlDates.iso(today.plusDays((8 - today.dayOfWeek.value).toLong())),
    )
    val checklist = DdlChecklist.parse(notes)

    DdlBottomSheet(
        title = if (existing == null) "新建 DDL" else "编辑 DDL",
        onDismiss = { controller.sheet = DdlSheet.None },
    ) {
        OutlinedTextField(
            value = title,
            onValueChange = { title = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("标题") },
            placeholder = { Text("如：高数第三章作业") },
            singleLine = true,
            shape = RoundedCornerShape(14.dp),
        )

        // 类型
        Text("类型", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            allTypes.forEach { t ->
                FilterChip(
                    selected = type == t,
                    onClick = { type = t },
                    label = { Text(DdlLabels.typeLabel(t), fontSize = 13.sp) },
                )
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = newType,
                onValueChange = { newType = it },
                modifier = Modifier.weight(1f),
                placeholder = { Text("自定义类型（如：实验 / 竞赛）", fontSize = 13.sp) },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
            )
            TextButton(onClick = {
                val n = newType.trim()
                if (n.isNotEmpty()) {
                    controller.addCustomType(n)
                    type = n
                    newType = ""
                }
            }) { Text("添加并选用") }
        }

        // 课程
        Box {
            OutlinedTextField(
                value = courseName,
                onValueChange = { courseName = it },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("课程（可选）") },
                singleLine = true,
                shape = RoundedCornerShape(14.dp),
                trailingIcon = if (courseNames.isNotEmpty()) {
                    {
                        TextButton(onClick = { courseMenu = true }) { Text("选择") }
                    }
                } else null,
            )
            DropdownMenu(expanded = courseMenu, onDismissRequest = { courseMenu = false }) {
                courseNames.forEach { name ->
                    DropdownMenuItem(
                        text = { Text(name) },
                        onClick = {
                            courseName = name
                            courseMenu = false
                        },
                    )
                }
                DropdownMenuItem(
                    text = { Text("（不选课程）") },
                    onClick = {
                        courseName = ""
                        courseMenu = false
                    },
                )
            }
        }

        // 截止日期
        OutlinedTextField(
            value = dueDate,
            onValueChange = { dueDate = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("截止日期（yyyy-MM-dd）") },
            singleLine = true,
            isError = dueDate.isNotEmpty() && !DdlDates.isValidDate(dueDate),
            shape = RoundedCornerShape(14.dp),
        )
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            datePresets.forEach { (label, iso) ->
                FilterChip(
                    selected = dueDate == iso,
                    onClick = { dueDate = iso },
                    label = { Text("$label ${iso.substring(5)}", fontSize = 12.sp) },
                )
            }
        }

        // 截止时间
        OutlinedTextField(
            value = dueTime,
            onValueChange = { dueTime = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("截止时间（HH:mm，留空按 23:59）") },
            singleLine = true,
            isError = dueTime.isNotEmpty() && !DdlDates.isValidTime(dueTime),
            shape = RoundedCornerShape(14.dp),
        )
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("23:59", "18:00", "12:00", "08:00").forEach { t ->
                FilterChip(
                    selected = dueTime == t,
                    onClick = { dueTime = t },
                    label = { Text(t, fontSize = 12.sp) },
                )
            }
        }

        // 优先级
        Text("优先级", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf(
                DdlTask.PRIORITY_HIGH to "高",
                DdlTask.PRIORITY_MEDIUM to "中",
                DdlTask.PRIORITY_LOW to "低",
            ).forEach { (p, label) ->
                FilterChip(
                    selected = priority == p,
                    onClick = { priority = p },
                    label = { Text(label, fontSize = 13.sp) },
                )
            }
        }

        // 清单
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("步骤清单", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (checklist.totalCount > 0) {
                Text("已添加 ${checklist.totalCount} 步（在下方备注里可直接勾选）", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        Row(
            Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            DdlChecklist.TEMPLATES.forEach { tpl ->
                OutlinedButton(
                    onClick = { notes = DdlChecklist.append(notes, tpl.steps) },
                    shape = RoundedCornerShape(12.dp),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    modifier = Modifier.height(34.dp),
                ) { Text("＋ ${tpl.label}", fontSize = 12.sp) }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = step,
                onValueChange = { step = it },
                modifier = Modifier.weight(1f),
                placeholder = { Text("添加一步…", fontSize = 13.sp) },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
            )
            TextButton(onClick = {
                if (step.isNotBlank()) {
                    notes = DdlChecklist.appendOne(notes, step)
                    step = ""
                }
            }) { Text("添加") }
        }

        OutlinedTextField(
            value = notes,
            onValueChange = { notes = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("备注 / 清单（以 - [ ] 开头的行会显示为可勾选步骤）") },
            minLines = 3,
            maxLines = 8,
            shape = RoundedCornerShape(14.dp),
        )

        // 系统日历
        Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(
                checked = addToCalendar,
                onCheckedChange = { checked ->
                    addToCalendar = checked
                    if (checked && !DdlCalendar.hasPermission(context)) {
                        withCalendarPermission { }
                    }
                },
                colors = CheckboxDefaults.colors(checkedColor = ddlAccent()),
            )
            Text("同时写入系统日历（提前 30 分钟提醒）", fontSize = 13.sp)
        }

        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(
                onClick = { controller.sheet = DdlSheet.None },
                modifier = Modifier.weight(1f),
                shape = RoundedCornerShape(14.dp),
            ) { Text("取消") }
            Button(
                onClick = {
                    val draft = TaskDraft(
                        title = title,
                        type = type,
                        courseName = courseName,
                        dueDate = dueDate.trim(),
                        dueTime = dueTime.trim(),
                        priority = priority,
                        notes = notes,
                        addToCalendar = addToCalendar,
                    )
                    if (addToCalendar) {
                        withCalendarPermission { controller.saveTask(existing, draft) }
                    } else {
                        controller.saveTask(existing, draft)
                    }
                },
                modifier = Modifier.weight(1f),
                shape = RoundedCornerShape(14.dp),
            ) { Text(if (existing == null) "创建" else "保存", fontWeight = FontWeight.SemiBold) }
        }
    }
}

// ================================================================ 导入

private fun sourceHint(source: String): String = when (source) {
    DdlSources.HOMEWORK -> "来自智慧课程平台的作业 / 课程设计 / 实验报告（读取当前已同步的作业快照）"
    DdlSources.PHYVLAB -> "来自物理在线（Moodle）的待办活动"
    DdlSources.CITEL -> "来自 CITEL（Moodle）的作业；已提交的不会导入"
    DdlSources.EXAM -> "来自考试安排；按考试开始时间作为截止时间生成提醒"
    DdlSources.MANUAL -> "来自「应用 › 手动作业」里你手动录入的作业"
    else -> ""
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DdlImportSheet(controller: DdlController, source: String, tasks: List<DdlTask>) {
    val accent = ddlAccent()
    var confirmUnlink by remember { mutableStateOf(false) }
    LaunchedEffect(source) { controller.refreshSource(source) }
    val state = controller.importStates[source]
    val importedCount = tasks.count { it.source == source }

    DdlBottomSheet(
        title = "导入 · ${DdlSources.label(source)}",
        onDismiss = { controller.sheet = DdlSheet.ImportHub },
    ) {
        Text(sourceHint(source), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            TextButton(onClick = { controller.refreshSource(source) }) { Text("重新读取") }
            TextButton(onClick = { controller.sheet = DdlSheet.None }) { Text("关闭") }
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)

        when (state) {
            null, DdlImportState.Loading -> {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.5.dp, color = accent)
                    Text("正在读取平台数据…", fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            is DdlImportState.Failed -> {
                Text("读取失败：${state.message}", fontSize = 14.sp, color = MaterialTheme.colorScheme.error)
                TextButton(onClick = { controller.refreshSource(source) }) { Text("重试") }
            }
            is DdlImportState.Loaded -> {
                val p = state.preview
                Text(
                    "可导入 ${p.drafts.size} 条 · 已导入 ${p.alreadyImportedKeys.size} 条 · 无法生成 ${p.skipped.size} 条",
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                state.result?.let { r ->
                    Text(
                        "本次：新增 ${r.added} · 更新 ${r.updated} · 认领 ${r.claimed}",
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = accent,
                    )
                }
                if (p.drafts.isNotEmpty()) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(onClick = { controller.setSelection(source, p.drafts.map { it.sourceKey }.toSet()) }) { Text("全选") }
                        TextButton(onClick = { controller.setSelection(source, emptySet()) }) { Text("全不选") }
                        Spacer(Modifier.weight(1f))
                        Text("已选 ${state.selected.size}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    p.drafts.forEach { d ->
                        val checked = d.sourceKey in state.selected
                        val imported = d.sourceKey in p.alreadyImportedKeys
                        Row(
                            Modifier
                                .fillMaxWidth()
                                .clickable { controller.toggleSelect(source, d.sourceKey) }
                                .padding(vertical = 2.dp),
                            verticalAlignment = Alignment.Top,
                        ) {
                            Checkbox(
                                checked = checked,
                                onCheckedChange = { controller.toggleSelect(source, d.sourceKey) },
                                colors = CheckboxDefaults.colors(checkedColor = accent),
                            )
                            Column(Modifier.weight(1f).padding(top = 10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Text(d.title, fontSize = 14.sp, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Text("截止 ${d.dueDate} ${d.dueTime}", fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                                    if (imported) DdlTag("已导入·再导入会更新", accent)
                                }
                                val noteLine = d.notes.lineSequence().firstOrNull { it.isNotBlank() } ?: ""
                                if (noteLine.isNotBlank()) {
                                    Text(noteLine, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                            }
                        }
                    }
                    Button(
                        onClick = { controller.importSelected(source) },
                        enabled = state.selected.isNotEmpty(),
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(14.dp),
                    ) {
                        Text(
                            if (state.selected.isEmpty()) "请先勾选要导入的条目" else "导入选中（${state.selected.size} 条）",
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                } else {
                    Text("暂无可导入的条目（平台可能还没同步，或都已处理完）。", fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }

                if (p.skipped.isNotEmpty()) {
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                    Text("无法生成的条目（${p.skipped.size}）", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    p.skipped.forEach { s ->
                        Column(verticalArrangement = Arrangement.spacedBy(1.dp)) {
                            Text(s.title.ifBlank { s.sourceKey }, fontSize = 13.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(s.reason, fontSize = 11.sp, color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.8f))
                        }
                    }
                }

                if (importedCount > 0) {
                    TextButton(
                        onClick = { confirmUnlink = true },
                        modifier = Modifier.fillMaxWidth(),
                        colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
                    ) { Text("取消导入（删除该来源已生成的 DDL）") }
                }
            }
        }
    }

    if (confirmUnlink) {
        AlertDialog(
            onDismissRequest = { confirmUnlink = false },
            title = { Text("取消导入") },
            text = { Text("将删除所有「${DdlSources.label(source)}」来源的 DDL（包括你改过的标题、备注和完成状态），手写任务不受影响。确定吗？") },
            confirmButton = {
                TextButton(onClick = {
                    confirmUnlink = false
                    controller.unlinkSource(source)
                }) { Text("删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmUnlink = false }) { Text("取消") }
            },
        )
    }
}

@Composable
private fun DdlImportHubSheet(controller: DdlController, tasks: List<DdlTask>) {
    DdlBottomSheet(title = "从平台导入", onDismiss = { controller.sheet = DdlSheet.None }) {
        Text(
            "选择来源查看将要生成的 DDL；导入是只读快照，不会改动平台数据。相同条目按「标题+截止日期+截止时间」去重。",
            fontSize = 12.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        DdlSources.ALL.forEachIndexed { index, src ->
            val imported = tasks.count { it.source == src }
            val accent = ddlAccent()
            Row(
                Modifier
                    .fillMaxWidth()
                    .clickable { controller.sheet = DdlSheet.Import(src) }
                    .padding(vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(DdlSources.label(src), fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                    Text(sourceHint(src), fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
                if (imported > 0) DdlTag("已导入 $imported", accent)
                Text("›", fontSize = 20.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            if (index != DdlSources.ALL.lastIndex) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        }
    }
}

// ================================================================ 类型管理

@Composable
private fun DdlTypeManagerSheet(controller: DdlController) {
    var name by remember { mutableStateOf("") }
    DdlBottomSheet(title = "任务类型", onDismiss = { controller.sheet = DdlSheet.None }) {
        Text(
            "内置类型：作业 / 考试 / 其他。自定义类型最多 ${DdlLabels.MAX_TASK_TYPES} 个，删除类型不会改动已有任务。",
            fontSize = 12.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (controller.customTypes.isEmpty()) {
            Text("还没有自定义类型。", fontSize = 14.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        } else {
            controller.customTypes.forEach { t ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(t, modifier = Modifier.weight(1f), fontSize = 15.sp)
                    TextButton(onClick = { controller.removeCustomType(t) }) {
                        Text("删除", color = MaterialTheme.colorScheme.error)
                    }
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = name,
                onValueChange = { name = it },
                modifier = Modifier.weight(1f),
                placeholder = { Text("新类型名，如：实验 / 大作业", fontSize = 13.sp) },
                singleLine = true,
                shape = RoundedCornerShape(12.dp),
            )
            TextButton(onClick = {
                if (name.isNotBlank()) {
                    controller.addCustomType(name.trim())
                    name = ""
                }
            }) { Text("添加") }
        }
    }
}

// ================================================================ 按教学周批量

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DdlWeekBatchSheet(controller: DdlController, courseNames: List<String>) {
    val weeks = remember { controller.bridge.academicWeeks() }
    var title by remember { mutableStateOf("") }
    var weekday by remember { mutableStateOf(1) }
    var dueTime by remember { mutableStateOf("23:59") }
    var courseName by remember { mutableStateOf("") }
    var selectedWeeks by remember { mutableStateOf<Set<Int>>(emptySet()) }
    var courseMenu by remember { mutableStateOf(false) }

    DdlBottomSheet(title = "按教学周批量创建", onDismiss = { controller.sheet = DdlSheet.None }) {
        if (weeks.isEmpty()) {
            Text(
                "暂未获取到本学期教学周数据。请先在「课程表」同步一次课表，再回来按教学周批量创建（例如每周同一节次交的作业、实验预习等）。",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            return@DdlBottomSheet
        }
        OutlinedTextField(
            value = title,
            onValueChange = { title = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("标题") },
            placeholder = { Text("如：每周实验预习") },
            singleLine = true,
            shape = RoundedCornerShape(14.dp),
        )
        Box {
            OutlinedTextField(
                value = courseName,
                onValueChange = { courseName = it },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("课程（可选）") },
                singleLine = true,
                shape = RoundedCornerShape(14.dp),
                trailingIcon = if (courseNames.isNotEmpty()) {
                    { TextButton(onClick = { courseMenu = true }) { Text("选择") } }
                } else null,
            )
            DropdownMenu(expanded = courseMenu, onDismissRequest = { courseMenu = false }) {
                courseNames.forEach { n ->
                    DropdownMenuItem(text = { Text(n) }, onClick = {
                        courseName = n
                        courseMenu = false
                    })
                }
                DropdownMenuItem(text = { Text("（不选课程）") }, onClick = {
                    courseName = ""
                    courseMenu = false
                })
            }
        }
        Text("截止星期", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            val names = listOf("周一", "周二", "周三", "周四", "周五", "周六", "周日")
            names.forEachIndexed { i, n ->
                FilterChip(
                    selected = weekday == i + 1,
                    onClick = { weekday = i + 1 },
                    label = { Text(n, fontSize = 12.sp) },
                )
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
                value = dueTime,
                onValueChange = { dueTime = it },
                modifier = Modifier.weight(1f),
                label = { Text("截止时间") },
                singleLine = true,
                isError = dueTime.isNotEmpty() && !DdlDates.isValidTime(dueTime),
                shape = RoundedCornerShape(14.dp),
            )
            listOf("23:59", "18:00", "12:00").forEach { t ->
                FilterChip(selected = dueTime == t, onClick = { dueTime = t }, label = { Text(t, fontSize = 12.sp) })
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("选择教学周", fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant)
            TextButton(onClick = { selectedWeeks = weeks.map { it.week }.toSet() }) { Text("全选") }
            TextButton(onClick = { selectedWeeks = emptySet() }) { Text("清空") }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            weeks.forEach { w ->
                FilterChip(
                    selected = w.week in selectedWeeks,
                    onClick = {
                        selectedWeeks = if (w.week in selectedWeeks) selectedWeeks - w.week else selectedWeeks + w.week
                    },
                    label = { Text("第${w.week}周", fontSize = 12.sp) },
                )
            }
        }
        Text(
            "每周截止日 = 该教学周周一 + ${weekday - 1} 天；已存在相同「标题+日期+时间」的会自动跳过。",
            fontSize = 11.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Button(
            onClick = {
                controller.createByAcademicWeeks(
                    title = title,
                    selectedWeeks = selectedWeeks,
                    weekday = weekday,
                    dueTime = dueTime,
                    type = DdlTask.TYPE_HOMEWORK,
                    courseName = courseName,
                    priority = DdlTask.PRIORITY_MEDIUM,
                )
            },
            enabled = title.isNotBlank() && selectedWeeks.isNotEmpty(),
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(14.dp),
        ) { Text("创建（${selectedWeeks.size} 条）", fontWeight = FontWeight.SemiBold) }
    }
}