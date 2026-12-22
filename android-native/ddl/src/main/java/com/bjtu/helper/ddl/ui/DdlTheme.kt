package com.bjtu.helper.ddl.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * [交大小助手] DDL 页主题适配层。
 *
 * DDL 不再自建 `MaterialTheme`（旧实现固定陶土橙 + 读系统深浅），而是直接吃环境里的
 * `MaterialTheme.colorScheme` —— 由上游 `PlatformAppTheme` 按「外观 → 色卡 / 动态取色 /
 * 纯黑 / 深浅模式」统一解析，所以换色、跟随系统深浅、纯黑、Material You 都与其它页面同步。
 *
 * 下面几个 `@Composable` 取色函数复刻上游 `feature/theme/ExpressiveSurfaces.kt` 的
 * 页面 / 卡片语义（上游是 internal，跨模块取不到）。深浅判断口径同上游
 * `ColorScheme.isDarkSurface`：按已解析配色的背景亮度判断，而不是系统 `isSystemInDarkTheme`。
 */

/** 兼容旧调用点：DDL 已跟随应用全局主题，这里只透传内容。 */
@Composable
fun DdlTheme(content: @Composable () -> Unit) {
    content()
}

@Composable
fun ddlAccent(): Color = MaterialTheme.colorScheme.primary

/** 上游 `ColorScheme.isDarkSurface`。 */
@Composable
fun ddlIsDarkSurface(): Boolean = MaterialTheme.colorScheme.background.luminance() < 0.18f

/** 上游 `ColorScheme.pageCanvas`：亮色 `surfaceContainer`，暗色 `background`。 */
@Composable
fun ddlPageCanvas(): Color = MaterialTheme.colorScheme.let {
    if (ddlIsDarkSurface()) it.background else it.surfaceContainer
}

/** 上游 `ColorScheme.contentCard`：亮色 `surfaceContainerLowest`，暗色 `surfaceContainer`。 */
@Composable
fun ddlContentCard(): Color = MaterialTheme.colorScheme.let {
    if (ddlIsDarkSurface()) it.surfaceContainer else it.surfaceContainerLowest
}

/** 上游 `ColorScheme.nestedSurface`：亮色 `surfaceContainer`，暗色 `surfaceContainerHigh`。 */
@Composable
fun ddlNestedSurface(): Color = MaterialTheme.colorScheme.let {
    if (ddlIsDarkSurface()) it.surfaceContainerHigh else it.surfaceContainer
}

/** 上游 `ColorScheme.controlSurface`：亮色 `surfaceContainerHigh`，暗色 `surfaceContainerHighest`。 */
@Composable
fun ddlControlSurface(): Color = MaterialTheme.colorScheme.let {
    if (ddlIsDarkSurface()) it.surfaceContainerHighest else it.surfaceContainerHigh
}

/** 紧急程度配色：全部从当前色卡派生，换色 / 深浅 / 纯黑都自动跟随。 */
@Composable
fun urgencyColor(urgency: String): Color {
    val scheme = MaterialTheme.colorScheme
    return when (urgency) {
        "overdue" -> scheme.error
        "today" -> scheme.primary
        "tomorrow" -> scheme.tertiary
        "thisweek" -> scheme.secondary
        else -> scheme.onSurfaceVariant
    }
}

@Composable
fun DdlTag(text: String, color: Color, modifier: Modifier = Modifier) {
    Box(
        modifier
            .clip(RoundedCornerShape(6.dp))
            .background(color.copy(alpha = 0.14f))
            .padding(horizontal = 6.dp, vertical = 2.dp),
    ) {
        Text(text, color = color, fontSize = 11.sp, fontWeight = FontWeight.Medium, maxLines = 1)
    }
}

@Composable
fun SectionHeader(title: String, count: Int, color: Color) {
    Row(
        Modifier.fillMaxWidth().padding(top = 14.dp, bottom = 6.dp, start = 2.dp, end = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Box(Modifier.clip(RoundedCornerShape(3.dp)).background(color).padding(3.dp))
        Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, color = color)
        Text("$count", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@Composable
fun ProgressLine(done: Int, total: Int, color: Color) {
    if (total <= 0) return
    val fraction = (done.toFloat() / total.toFloat()).coerceIn(0f, 1f)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(
            Modifier
                .weight(1f)
                .height(4.dp)
                .clip(RoundedCornerShape(2.dp))
                .background(color.copy(alpha = 0.18f)),
        ) {
            Box(
                Modifier
                    .fillMaxWidth(fraction)
                    .height(4.dp)
                    .clip(RoundedCornerShape(2.dp))
                    .background(color),
            )
        }
        Text("$done/$total", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** 统一的底部弹层：圆角、列内可滚动、避开导航栏与输入法；配色跟随应用主题的 surfaceContainerLow。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DdlBottomSheet(title: String, onDismiss: () -> Unit, content: @Composable ColumnScope.() -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.colorScheme.surfaceContainerLow,
        contentColor = MaterialTheme.colorScheme.onSurface,
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp)
                .imePadding()
                .navigationBarsPadding(),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                title,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold,
                color = MaterialTheme.colorScheme.onSurface,
            )
            content()
            Spacer(Modifier.height(20.dp))
        }
    }
}