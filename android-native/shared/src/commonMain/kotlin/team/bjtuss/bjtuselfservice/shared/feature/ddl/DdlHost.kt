package team.bjtuss.bjtuselfservice.shared.feature.ddl

import androidx.compose.runtime.staticCompositionLocalOf

/**
 * [交大小助手] DDL 宿主桥（P2/P3）。
 *
 * DDL 业务模块位于独立的 Android 库 `:ddl`（androidx Compose + Room，数据库 `bjtu-local.db`），
 * `shared` 不直接依赖它；宿主 `androidApp` 通过 [LocalDdlContent] 把 DDL 根组合函数注入壳层，
 * 并通过 [LocalDdlHostBridge] 提供上游各来源（课程平台作业 / 物理在线 / CITEL / 考试 / 手动作业）的
 * 只读快照，以及课程名、教学周等辅助信息。
 */
data class DdlSourceItem(
    /** homework | phyvlab | citel | exam | manual */
    val source: String,
    /** 外部来源键：`homework:<upId>` / `phyvlab:<id>` / `citel:<id>` / `exam:<id>` / `manual:<uuid>` */
    val sourceKey: String,
    val title: String,
    /** yyyy-MM-dd；解析不出时为空串，并在 [unresolvedReason] 说明原因 */
    val dueDate: String = "",
    /** HH:mm；空串表示只有日期 */
    val dueTime: String = "",
    val courseName: String = "",
    val notes: String = "",
    /** 平台侧已完成/已提交 */
    val completed: Boolean = false,
    /** 平台侧已忽略（如课程平台作业「忽略」） */
    val ignored: Boolean = false,
    /** 非空表示无法生成 DDL（如平台未给出截止时间），导入页只展示不勾选 */
    val unresolvedReason: String? = null,
)

fun interface DdlSourceProvider {
    suspend fun load(): List<DdlSourceItem>
}

/** 教学周：week 为教学周序号，mondayIso 为该周周一日期（yyyy-MM-dd）。 */
data class DdlAcademicWeek(
    val week: Int,
    val mondayIso: String,
)

class DdlHostBridge(
    val homework: DdlSourceProvider? = null,
    val phyVlab: DdlSourceProvider? = null,
    val citel: DdlSourceProvider? = null,
    val exam: DdlSourceProvider? = null,
    val manual: DdlSourceProvider? = null,
    /** 当前账号课表中的课程名（用于课程选择与筛选） */
    val courseNames: () -> List<String> = { emptyList() },
    /** 本学期教学周（按教学周批量创建 DDL 用） */
    val academicWeeks: () -> List<DdlAcademicWeek> = { emptyList() },
)

/** 由宿主（androidApp）注入的 DDL 根界面；为 null 时壳层显示占位。 */
val LocalDdlContent = staticCompositionLocalOf<(@androidx.compose.runtime.Composable (DdlHostBridge) -> Unit)?> { null }

val LocalDdlHostBridge = staticCompositionLocalOf<DdlHostBridge?> { null }