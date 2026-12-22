package com.bjtu.helper.ddl.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import team.bjtuss.bjtuselfservice.shared.feature.ddl.ScheduleCourseCell
import team.bjtuss.bjtuselfservice.shared.feature.review.COURSE_REVIEW_TAGS
import team.bjtuss.bjtuselfservice.shared.feature.review.CourseReviewGateway
import team.bjtuss.bjtuselfservice.shared.feature.review.CourseReviewPage
import team.bjtuss.bjtuselfservice.shared.feature.review.CourseReviewQuery
import team.bjtuss.bjtuselfservice.shared.feature.review.CourseReviewSubmission
import team.bjtuss.bjtuselfservice.shared.feature.review.CourseScoreInput
import team.bjtuss.bjtuselfservice.shared.feature.review.MAX_REVIEW_COMMENT
import team.bjtuss.bjtuselfservice.shared.feature.review.MAX_REVIEW_TAGS
import team.bjtuss.bjtuselfservice.shared.feature.review.ReviewItem
import team.bjtuss.bjtuselfservice.shared.feature.review.TEACHER_REVIEW_TAGS
import team.bjtuss.bjtuselfservice.shared.feature.review.TeacherScoreInput
import kotlin.math.round

/**
 * [交大小助手 P1.3] 课程详情弹窗（对齐 web 版 CourseDetailModal）：
 * 课程信息（代码 / 时间 / 地点 / 教师 / 周次）+ 课程评价区（摘要、按教师口碑、课程评价 / 老师评价
 * 两个 tab、最有用 / 最新发布排序、加载更多、有用投票、写评价表单）。
 *
 * 评价走 [CourseReviewGateway]：默认 [CourseReviewGateway.Unavailable]，界面会显示
 * 「评价服务尚未接入」并保留接口说明；接入后端后自动启用全部交互。
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CourseDetailSheet(
    cell: ScheduleCourseCell,
    gateway: CourseReviewGateway,
    onDismiss: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val scheme = MaterialTheme.colorScheme
    val tone = courseTone(cell.colorSeed, ddlIsDarkSurface())
    var sort by remember { mutableStateOf("helpful") }
    var tab by remember { mutableIntStateOf(0) }
    var page by remember { mutableStateOf<CourseReviewPage?>(null) }
    var loading by remember { mutableStateOf(false) }
    var loadingMore by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var reloadTick by remember { mutableIntStateOf(0) }
    var formTarget by remember { mutableStateOf<String?>(null) }

    LaunchedEffect(gateway.available, cell.courseCode, cell.name, cell.teacher, sort, reloadTick) {
        if (!gateway.available) {
            page = null
            return@LaunchedEffect
        }
        loading = true
        error = null
        gateway.fetchCourseReviews(
            CourseReviewQuery(
                courseCode = cell.courseCode.ifBlank { cell.name },
                courseName = cell.name,
                teacher = cell.teacher,
                sort = sort,
                limit = 20,
                offset = 0,
            ),
        ).onSuccess { page = it }
            .onFailure { error = it.message ?: "评价加载失败" }
        loading = false
    }

    DdlBottomSheet(title = cell.name, onDismiss = onDismiss) {
        // 课程基础信息
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.clip(RoundedCornerShape(4.dp)).background(tone).padding(horizontal = 4.dp, vertical = 8.dp))
            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    buildString {
                        if (cell.periodLabel.isNotBlank()) append(cell.periodLabel)
                        if (cell.startTime.isNotBlank()) {
                            if (isNotEmpty()) append(" · ")
                            append(cell.startTime)
                            if (cell.endTime.isNotBlank()) append("-").append(cell.endTime)
                        }
                    }.ifBlank { "上课时间待同步" },
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                val place = listOf(cell.location, cell.teacher).filter { it.isNotBlank() }.joinToString(" · ")
                if (place.isNotBlank()) {
                    Text(place, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
                }
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (cell.courseCode.isNotBlank()) DdlTag("课程代码 ${cell.courseCode}", scheme.primary)
            if (cell.weeksLabel.isNotBlank()) DdlTag(cell.weeksLabel, scheme.onSurfaceVariant)
            if (cell.isEvent) DdlTag("实验 / 单日事件", scheme.tertiary)
        }

        Spacer(Modifier.height(2.dp))
        Text("课程评价", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)

        if (!gateway.available) {
            Surface(
                shape = RoundedCornerShape(16.dp),
                color = ddlNestedSurface(),
                contentColor = scheme.onSurface,
                modifier = Modifier.fillMaxWidth().border(1.dp, scheme.outlineVariant.copy(alpha = 0.5f), RoundedCornerShape(16.dp)),
            ) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("评价服务尚未接入", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    Text(
                        "课程评价需要交大小助手的评价后端；本机已预留接口（CourseReviewGateway，接口与 web 版 /api/evaluations 一致），部署服务端后在 CourseReviewConfig 填入地址即可启用。",
                        style = MaterialTheme.typography.bodySmall,
                        color = scheme.onSurfaceVariant,
                    )
                }
            }
        } else {
            when {
                loading && page == null -> Text("评价加载中…", style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
                error != null && page == null -> {
                    Text("评价加载失败：$error", style = MaterialTheme.typography.bodySmall, color = scheme.error)
                    TextButton(onClick = { reloadTick += 1 }) { Text("重试") }
                }
                else -> page?.let { p ->
                    ReviewSummaryCard(p, onTeacherClick = { tab = 1 })
                    // tabs + 排序
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        val tabs = listOf("课程评价" to p.total, "老师评价" to p.teacherTotal)
                        Row(
                            Modifier.clip(RoundedCornerShape(50)).background(ddlControlSurface()).padding(3.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            tabs.forEachIndexed { index, (label, count) ->
                                val selected = tab == index
                                Box(
                                    Modifier
                                        .clip(RoundedCornerShape(50))
                                        .background(if (selected) scheme.primary else Color.Transparent)
                                        .clickable { tab = index }
                                        .padding(horizontal = 12.dp, vertical = 5.dp),
                                ) {
                                    Text(
                                        "$label $count",
                                        style = MaterialTheme.typography.labelMedium,
                                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                        color = if (selected) scheme.onPrimary else scheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                        Spacer(Modifier.weight(1f))
                        SortChip("最有用", sort == "helpful", onClick = { sort = "helpful" })
                        SortChip("最新", sort == "newest", onClick = { sort = "newest" })
                    }

                    val items = if (tab == 0) p.items else p.teacherItems
                    val total = if (tab == 0) p.total else p.teacherTotal
                    if (items.isEmpty()) {
                        Text("还没有评价，来写第一条吧。", style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
                    } else {
                        items.forEach { item ->
                            ReviewCard(
                                item = item,
                                gateway = gateway,
                                onChanged = { reloadTick += 1 },
                            )
                        }
                    }
                    if (items.size < total) {
                        val loadingMoreNow = loadingMore
                        TextButton(
                            onClick = {
                                if (loadingMoreNow) return@TextButton
                                loadingMore = true
                                scope.launch {
                                    gateway.fetchCourseReviews(
                                        CourseReviewQuery(
                                            courseCode = cell.courseCode.ifBlank { cell.name },
                                            courseName = cell.name,
                                            teacher = cell.teacher,
                                            sort = sort,
                                            limit = 20,
                                            offset = items.size,
                                        ),
                                    ).onSuccess { more ->
                                        page = p.copy(
                                            items = if (tab == 0) p.items + more.items else p.items,
                                            teacherItems = if (tab == 1) p.teacherItems + more.teacherItems else p.teacherItems,
                                            total = if (tab == 0) more.total else p.total,
                                            teacherTotal = if (tab == 1) more.teacherTotal else p.teacherTotal,
                                        )
                                    }.onFailure { error = it.message ?: "加载更多失败" }
                                    loadingMore = false
                                }
                            },
                        ) { Text(if (loadingMore) "加载中…" else "加载更多") }
                    }
                    if (error != null) {
                        Text("操作失败：$error", style = MaterialTheme.typography.bodySmall, color = scheme.error)
                    }
                    val eligibility = p.eligibility
                    if (eligibility.reason.isNotBlank()) {
                        Text(eligibility.reason, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Button(onClick = { formTarget = "course" }, modifier = Modifier.weight(1f)) { Text("写课程评价") }
                        if (cell.teacher.isNotBlank()) {
                            Button(onClick = { formTarget = "teacher" }, modifier = Modifier.weight(1f)) { Text("写老师评价") }
                        }
                    }
                }
            }
        }
    }

    formTarget?.let { target ->
        ReviewFormSheet(
            target = target,
            cell = cell,
            gateway = gateway,
            termLabel = page?.eligibility?.termLabel.orEmpty(),
            onDismiss = { formTarget = null },
            onSubmitted = {
                formTarget = null
                reloadTick += 1
            },
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReviewSummaryCard(page: CourseReviewPage, onTeacherClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val s = page.summary
    if (s.count == 0 && page.teacherSummaries.isEmpty()) return
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = ddlNestedSurface(),
        contentColor = scheme.onSurface,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(
                        s.avgOverall?.let(::formatScore) ?: "--",
                        style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.Bold,
                        color = scheme.primary,
                    )
                    Text("平均分 · ${s.count} 条", style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
                }
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    s.avgGain?.let {
                        Text("收获度 ${formatScore(it)}", style = MaterialTheme.typography.bodySmall)
                    }
                    s.avgWorkload?.let {
                        Text("任务负担 ${formatScore(it)}", style = MaterialTheme.typography.bodySmall)
                    }
                    if (s.avgGain == null && s.avgWorkload == null) {
                        Text("综合印象", style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
                    }
                }
            }
            if (s.topTags.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    s.topTags.take(6).forEach { (tag, count) ->
                        DdlTag("$tag $count", scheme.secondary)
                    }
                }
            }
            if (page.teacherSummaries.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    page.teacherSummaries.forEach { t ->
                        Row(
                            Modifier
                                .clip(RoundedCornerShape(50))
                                .background(scheme.primary.copy(alpha = 0.12f))
                                .clickable(onClick = onTeacherClick)
                                .padding(horizontal = 10.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Text(
                                "${t.teacherName.ifBlank { "老师" }} ${t.avgOverall?.let(::formatScore) ?: "--"}（${t.count}）",
                                style = MaterialTheme.typography.labelMedium,
                                color = scheme.primary,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text("看口碑", style = MaterialTheme.typography.labelSmall, color = scheme.primary.copy(alpha = 0.8f))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SortChip(label: String, selected: Boolean, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Box(
        Modifier
            .clip(RoundedCornerShape(50))
            .background(if (selected) scheme.primary.copy(alpha = 0.14f) else Color.Transparent)
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 4.dp),
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelMedium,
            color = if (selected) scheme.primary else scheme.onSurfaceVariant,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReviewCard(item: ReviewItem, gateway: CourseReviewGateway, onChanged: () -> Unit) {
    val scope = rememberCoroutineScope()
    val scheme = MaterialTheme.colorScheme
    var busy by remember { mutableStateOf(false) }
    val dark = ddlIsDarkSurface()
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = ddlNestedSurface(),
        contentColor = scheme.onSurface,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    item.authorLabel,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = scheme.onSurfaceVariant,
                )
                if (item.termLabel.isNotBlank()) {
                    Text(item.termLabel, style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
                }
                if (item.isMine) DdlTag("我的", scheme.primary)
                Spacer(Modifier.weight(1f))
                Text(
                    "★".repeat(item.overallScore.coerceIn(0, 5)) + "☆".repeat((5 - item.overallScore).coerceIn(0, 5)),
                    fontSize = 12.sp,
                    color = Color(0xFFF5A623),
                )
            }
            if (item.subScores.isNotEmpty()) {
                Text(
                    item.subScores.joinToString(" · ") { (label, score) -> "$label $score" },
                    style = MaterialTheme.typography.labelSmall,
                    color = scheme.onSurfaceVariant,
                )
            }
            if (item.tags.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    item.tags.forEach { tag -> DdlTag(tag, courseTone(tag.hashCode(), dark)) }
                }
            }
            if (item.comment.isNotBlank()) {
                Text(
                    item.comment,
                    style = MaterialTheme.typography.bodyMedium,
                    color = scheme.onSurface,
                    maxLines = 12,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (item.createdAt.isNotBlank()) {
                    Text(item.createdAt.take(10), style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
                }
                Spacer(Modifier.weight(1f))
                TextButton(
                    onClick = {
                        if (busy) return@TextButton
                        busy = true
                        scope.launch {
                            gateway.toggleHelpful(item.targetType, item.id)
                                .onSuccess { onChanged() }
                            busy = false
                        }
                    },
                    enabled = !busy,
                ) {
                    Text(
                        (if (item.votedByMe) "已点有用" else "有用") + " ${item.helpfulCount}",
                        style = MaterialTheme.typography.labelMedium,
                        color = if (item.votedByMe) scheme.primary else scheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ReviewFormSheet(
    target: String,
    cell: ScheduleCourseCell,
    gateway: CourseReviewGateway,
    termLabel: String,
    onDismiss: () -> Unit,
    onSubmitted: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val scheme = MaterialTheme.colorScheme
    val isTeacher = target == "teacher"
    var overall by remember { mutableIntStateOf(3) }
    var second by remember { mutableIntStateOf(3) } // 收获度 / 讲课清晰度
    var third by remember { mutableIntStateOf(3) } // 任务负担 / 给分友好度
    var tags by remember { mutableStateOf(setOf<String>()) }
    var comment by remember { mutableStateOf("") }
    var submitting by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val tagOptions = if (isTeacher) TEACHER_REVIEW_TAGS else COURSE_REVIEW_TAGS
    val title = if (isTeacher) "评价老师${cell.teacher.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""}" else "评价课程"

    DdlBottomSheet(title = title, onDismiss = onDismiss) {
        StarRow(if (isTeacher) "综合满意度" else "综合评分", overall, onChange = { overall = it })
        StarRow(if (isTeacher) "讲课清晰度" else "收获度", second, onChange = { second = it })
        StarRow(if (isTeacher) "给分友好度" else "任务负担（越高越累）", third, onChange = { third = it })
        Text(
            "标签（最多 $MAX_REVIEW_TAGS 个，已选 ${tags.size}）",
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
        )
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            tagOptions.forEach { tag ->
                val selected = tag in tags
                Box(
                    Modifier
                        .clip(RoundedCornerShape(50))
                        .background(if (selected) scheme.primary.copy(alpha = 0.16f) else ddlControlSurface())
                        .border(1.dp, if (selected) scheme.primary else Color.Transparent, RoundedCornerShape(50))
                        .clickable {
                            tags = when {
                                selected -> tags - tag
                                tags.size >= MAX_REVIEW_TAGS -> tags
                                else -> tags + tag
                            }
                        }
                        .padding(horizontal = 12.dp, vertical = 7.dp),
                ) {
                    Text(
                        tag,
                        style = MaterialTheme.typography.labelMedium,
                        color = if (selected) scheme.primary else scheme.onSurfaceVariant,
                        fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal,
                    )
                }
            }
        }
        OutlinedTextField(
            value = comment,
            onValueChange = { if (it.length <= MAX_REVIEW_COMMENT) comment = it },
            modifier = Modifier.fillMaxWidth(),
            label = { Text("评语（选填，${comment.length}/$MAX_REVIEW_COMMENT）") },
            minLines = 3,
            maxLines = 6,
        )
        error?.let { Text(it, color = scheme.error, style = MaterialTheme.typography.bodySmall) }
        Button(
            onClick = {
                if (submitting) return@Button
                submitting = true
                error = null
                scope.launch {
                    val result = gateway.submitReview(
                        CourseReviewSubmission(
                            courseCode = cell.courseCode.ifBlank { cell.name },
                            courseName = cell.name,
                            teacherName = cell.teacher,
                            termLabel = termLabel,
                            course = if (isTeacher) null else CourseScoreInput(
                                overall = overall,
                                gain = second,
                                workload = third,
                                tags = tags.toList(),
                                comment = comment.trim(),
                            ),
                            teacher = if (isTeacher) TeacherScoreInput(
                                overall = overall,
                                clarity = second,
                                grading = third,
                                tags = tags.toList(),
                                comment = comment.trim(),
                            ) else null,
                        ),
                    )
                    submitting = false
                    result.onSuccess { onSubmitted() }
                        .onFailure { error = it.message ?: "提交失败" }
                }
            },
            enabled = !submitting,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(if (submitting) "提交中…" else "提交评价")
        }
    }
}

@Composable
private fun StarRow(label: String, value: Int, onChange: (Int) -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(label, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        (1..5).forEach { index ->
            Text(
                if (index <= value) "★" else "☆",
                fontSize = 24.sp,
                color = if (index <= value) Color(0xFFF5A623) else scheme.onSurfaceVariant.copy(alpha = 0.6f),
                modifier = Modifier
                    .clip(RoundedCornerShape(6.dp))
                    .clickable { onChange(index) }
                    .padding(horizontal = 2.dp),
            )
        }
    }
}

private fun formatScore(value: Double): String {
    val rounded = round(value * 10) / 10
    return if (rounded == rounded.toLong().toDouble()) rounded.toLong().toString() else rounded.toString()
}