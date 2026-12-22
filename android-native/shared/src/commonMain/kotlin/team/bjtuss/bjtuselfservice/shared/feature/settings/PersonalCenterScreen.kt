package team.bjtuss.bjtuselfservice.shared.feature.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import team.bjtuss.bjtuselfservice.shared.feature.common.ConnectedChoiceRow
import team.bjtuss.bjtuselfservice.shared.feature.common.GroupedCardPosition
import team.bjtuss.bjtuselfservice.shared.feature.common.GroupedCardRow
import team.bjtuss.bjtuselfservice.shared.feature.scroll.desktopTouchScroll
import team.bjtuss.bjtuselfservice.shared.feature.shell.LocalBottomBarClearance
import team.bjtuss.bjtuselfservice.shared.feature.shell.LocalTopBarClearance
import team.bjtuss.bjtuselfservice.shared.feature.shell.TopScrollColumn
import team.bjtuss.bjtuselfservice.shared.feature.theme.MonetPalettes
import team.bjtuss.bjtuselfservice.shared.feature.theme.ThemeMode
import team.bjtuss.bjtuselfservice.shared.feature.theme.ExpressiveSpacing
import team.bjtuss.bjtuselfservice.shared.feature.theme.contentCard
import team.bjtuss.bjtuselfservice.shared.platformSupportsDynamicColor
import team.bjtuss.bjtuselfservice.shared.update.AppUpdateChecker

/**
 * [交大小助手 P1.3] 个人中心（对齐 web 版 ProfileView）：从「应用」页顶部卡片进入；
 * 原「应用」网格里的「设置」「更新日志」已迁入这里。
 *
 * 融合交大小助手设置与原生设置，互补不重复：
 * - 这里负责：账号卡片、外观（主题模式 + 6 张主题配色 + 进阶外观入口）、应用设置入口、
 *   反馈（预留）、数据与隐私说明、关于（版本 / 更新日志）、退出账号；
 * - 原生「设置」页继续负责：底栏显示、启动与同步、作业聚合、错峰时间、物理/CITEL
 *   账号、Agent 插件、更新源、空间占用与清除数据、退出登录等开关型设置。
 */
@Composable
internal fun PersonalCenterWorkspace(
    model: SettingsScreenModel,
    profileName: String,
    profileStudentId: String,
    profileDepartment: String,
    onOpenSettings: () -> Unit,
    onOpenAppearance: () -> Unit,
    onOpenChangelog: () -> Unit,
    onLogout: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val state by model.state.collectAsState()
    val preferences = state.preferences
    val themeMode = ThemeMode.fromSetting(preferences.theme)
    val systemDark = isSystemInDarkTheme()
    val dark = themeMode.isDark(systemDark)
    val selectedPaletteId = MonetPalettes.byId(preferences.paletteId)?.id ?: MonetPalettes.BRAND_ID
    val scroll = rememberScrollState()

    BoxWithConstraints(modifier.fillMaxSize()) {
        val wide = maxWidth >= 740.dp
        val edge = if (wide) ExpressiveSpacing.wideEdge else ExpressiveSpacing.compactEdge
        TopScrollColumn(
            state = scroll,
            modifier = Modifier.fillMaxSize().desktopTouchScroll(scroll),
            contentPadding = PaddingValues(
                start = edge,
                end = edge,
                top = LocalTopBarClearance.current + 12.dp,
                bottom = LocalBottomBarClearance.current + 24.dp,
            ),
            verticalArrangement = Arrangement.spacedBy(ExpressiveSpacing.group),
        ) {
            ProfileHeaderCard(
                name = profileName,
                studentId = profileStudentId,
                department = profileDepartment,
            )

            // ---------------- 外观（交大小助手：主题模式 + 6 色圆点；原生：进阶外观页） ----------------
            ProfileSectionLabel("外观")
            GroupedCardRow(GroupedCardPosition.SINGLE) {
                Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("主题模式", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                        Text(
                            when (themeMode) {
                                ThemeMode.SYSTEM -> "跟随系统"
                                ThemeMode.LIGHT -> "浅色"
                                ThemeMode.DARK -> "深色"
                            },
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    ConnectedChoiceRow(
                        ThemeMode.entries,
                        themeMode,
                        { mode -> when (mode) {
                            ThemeMode.SYSTEM -> "跟随系统"
                            ThemeMode.LIGHT -> "浅色"
                            ThemeMode.DARK -> "深色"
                        } },
                        model::setThemeMode,
                    )
                }
            }
            GroupedCardRow(GroupedCardPosition.SINGLE) {
                Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(Modifier.padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("主题配色", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                        Text(
                            MonetPalettes.byId(selectedPaletteId)?.name ?: "交大蓝",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        MonetPalettes.all.forEach { palette ->
                            val selected = palette.id == selectedPaletteId
                            val dotColor = palette.scheme(dark).primary
                            Column(
                                Modifier
                                    .weight(1f)
                                    .clip(RoundedCornerShape(12.dp))
                                    .clickable { model.setPalette(palette.id) }
                                    .padding(vertical = 4.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Box(
                                    Modifier
                                        .size(34.dp)
                                        .clip(CircleShape)
                                        .background(dotColor)
                                        .then(
                                            if (selected) Modifier.border(2.dp, MaterialTheme.colorScheme.onSurface, CircleShape)
                                            else Modifier,
                                        ),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    if (selected) {
                                        Text("✓", color = Color.White, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                                    }
                                }
                                Text(
                                    palette.name,
                                    fontSize = 10.sp,
                                    lineHeight = 12.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    color = if (selected) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                                    fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                                )
                            }
                        }
                    }
                    Text(
                        "交大小助手同款 6 套配色（交大蓝 / 海蓝、威尼斯礁湖 / 青绿、议会大厦 / 紫罗兰、山茶粉紫 / 玫红、日出·印象 / 橙柚、睡莲 / 青柠）",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 4.dp),
                    )
                }
            }
            AppearanceEntryCard(
                paletteId = preferences.paletteId,
                dynamicColorEnabled = preferences.dynamicColor,
                wallpaperColorAvailable = platformSupportsDynamicColor(),
                theme = preferences.theme,
                pureBlack = preferences.pureBlack,
                paletteVariant = preferences.paletteVariant,
                onClick = onOpenAppearance,
            )

            // ---------------- 设置入口（原生设置） ----------------
            ProfileSectionLabel("设置")
            GroupedCardRow(GroupedCardPosition.SINGLE, color = MaterialTheme.colorScheme.contentCard, onClick = onOpenSettings) {
                Row(
                    Modifier.fillMaxWidth().padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("应用设置", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
                        Text(
                            "底栏显示 · 启动与同步 · 作业聚合 · 错峰时间 · 插件 · 更新与存储",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Text("›", fontSize = 22.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }

            // ---------------- 我的 ----------------
            ProfileSectionLabel("我的")
            GroupedCardRow(GroupedCardPosition.SINGLE) {
                Column(Modifier.fillMaxWidth()) {
                    ProfileInfoRow(title = "我的反馈", detail = "评价、反馈与建议（预留后端接口，暂未接入）")
                    ThinDivider()
                    ProfileInfoRow(title = "消息通知", detail = "课程与 DDL 本地提醒在「应用设置」里管理")
                }
            }

            // ---------------- 数据与隐私 ----------------
            ProfileSectionLabel("数据与隐私")
            Surface(
                shape = RoundedCornerShape(20.dp),
                color = MaterialTheme.colorScheme.contentCard,
                contentColor = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(
                        "课表、成绩、作业、DDL 等数据只保存在本机（Room / 本地缓存），不会上传到任何自建服务器；仅在同步学校教务平台、可选云服务（课程评价等）时联网。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(
                        "清除离线缓存、清除全部本地数据或卸载前清理，请到「应用设置 → 本地数据与会话」。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            // ---------------- 关于 ----------------
            ProfileSectionLabel("关于")
            GroupedCardRow(GroupedCardPosition.SINGLE, color = MaterialTheme.colorScheme.contentCard, onClick = onOpenChangelog) {
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text("更新日志", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                        Text("按版本查看改动说明", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    Text("›", fontSize = 22.sp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            GroupedCardRow(GroupedCardPosition.SINGLE, color = MaterialTheme.colorScheme.contentCard) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("版本", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    Text(
                        "交大小助手 原生 · ${AppUpdateChecker.CURRENT_VERSION}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            // ---------------- 退出账号 ----------------
            GroupedCardRow(GroupedCardPosition.SINGLE, color = MaterialTheme.colorScheme.contentCard, onClick = onLogout) {
                Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) {
                    Text(
                        "退出账号",
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            }
        }
    }
}

@Composable
private fun ProfileSectionLabel(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.SemiBold,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(start = 6.dp, bottom = 2.dp),
    )
}

@Composable
private fun ProfileHeaderCard(name: String, studentId: String, department: String) {
    val scheme = MaterialTheme.colorScheme
    Surface(
        shape = RoundedCornerShape(24.dp),
        color = scheme.contentCard,
        contentColor = scheme.onSurface,
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(
            Modifier.fillMaxWidth().padding(18.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Box(
                Modifier.size(56.dp).clip(CircleShape).background(scheme.primaryContainer),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    name.trim().take(1).ifBlank { "同" },
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.Bold,
                    color = scheme.onPrimaryContainer,
                )
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    name.ifBlank { "同学" },
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    listOf(studentId, department).filter { it.isNotBlank() }.joinToString(" · ").ifBlank { "北京交通大学" },
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Box(
                Modifier.clip(RoundedCornerShape(50)).background(scheme.primary.copy(alpha = 0.12f)).padding(horizontal = 10.dp, vertical = 4.dp),
            ) {
                Text("同学", style = MaterialTheme.typography.labelMedium, color = scheme.primary, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun ProfileInfoRow(title: String, detail: String) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun ThinDivider() {
    Box(
        Modifier
            .padding(horizontal = 16.dp)
            .fillMaxWidth()
            .height(0.5.dp)
            .background(MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f)),
    )
}

/** 应用页顶部的个人中心入口卡（对齐 web 版 ProfileEntryCard）。 */
@Composable
internal fun ProfileEntryCard(
    name: String,
    studentId: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val scheme = MaterialTheme.colorScheme
    GroupedCardRow(GroupedCardPosition.SINGLE, modifier = modifier, color = scheme.contentCard, onClick = onClick) {
        Row(
            Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                Modifier.size(44.dp).clip(CircleShape).background(scheme.primaryContainer),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    name.trim().take(1).ifBlank { "同" },
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    color = scheme.onPrimaryContainer,
                )
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
                Text(
                    name.ifBlank { "同学" },
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    listOf(studentId, "个人中心").filter { it.isNotBlank() }.joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.width(4.dp))
            Text("›", fontSize = 22.sp, color = scheme.onSurfaceVariant)
        }
    }
}