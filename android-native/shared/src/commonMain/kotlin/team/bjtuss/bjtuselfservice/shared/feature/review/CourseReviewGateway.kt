package team.bjtuss.bjtuselfservice.shared.feature.review

/**
 * [交大小助手] 课程评价 / 老师评价 —— 预留的后端接口契约。
 *
 * 数据字段与 web 版 `web/src/api.ts` 的评价接口（`GET /api/evaluations/course`、
 * `PUT /api/evaluations`、`POST /api/evaluations/{targetType}/{id}/vote|report`、
 * `DELETE /api/evaluations/{targetType}/{id}`）一一对应；原生默认**不连接任何服务器**
 * （[CourseReviewGateway.Unavailable]），页面会显示「评价服务尚未接入」。
 * 以后部署交大小助手服务端时，只需在 `:ddl` 的 `CourseReviewConfig`（或宿主注入）里
 * 填入服务地址，即可直接启用，无需改动界面。
 */
class ReviewServiceUnavailableException(message: String = "评价服务尚未接入") : Exception(message)

/** 评价查询条件（对应 web `GET /api/evaluations/course?courseCode&courseName&teacher&sort&limit&offset`）。 */
data class CourseReviewQuery(
    val courseCode: String,
    val courseName: String,
    val teacher: String = "",
    /** helpful = 最有用（默认）；newest = 最新发布 */
    val sort: String = "helpful",
    val limit: Int = 20,
    val offset: Int = 0,
)

/** 单条公开评价（课程评价 / 老师评价共用；`targetType` = course | teacher）。 */
data class ReviewItem(
    val id: Long,
    val targetType: String,
    val authorLabel: String = "匿名同学",
    val termLabel: String = "",
    val overallScore: Int = 0,
    /** 子项分：课程 = 收获度 / 任务负担；老师 = 讲课清晰度 / 给分友好度 */
    val subScores: List<Pair<String, Int>> = emptyList(),
    val tags: List<String> = emptyList(),
    val comment: String = "",
    val createdAt: String = "",
    val helpfulCount: Int = 0,
    val votedByMe: Boolean = false,
    val isMine: Boolean = false,
    /** 综合分档位文案，如「90+」「80-89」 */
    val scoreBand: String = "",
    val teacherName: String = "",
    val teacherKey: String = "",
    val courseName: String = "",
)

data class CourseReviewSummary(
    val count: Int = 0,
    val avgOverall: Double? = null,
    val avgGain: Double? = null,
    val avgWorkload: Double? = null,
    val topTags: List<Pair<String, Int>> = emptyList(),
)

data class TeacherReviewSummary(
    val teacherKey: String = "",
    val teacherName: String = "",
    val avgOverall: Double? = null,
    val count: Int = 0,
)

/** 当前用户在该课程上的评价资格（对应 web `eligibility`）。 */
data class CourseReviewEligibility(
    val verified: Boolean = false,
    val canCreate: Boolean = false,
    /** before_open / open / expired / 未验证 … */
    val phase: String = "",
    val reason: String = "",
    val termKey: String = "",
    val termLabel: String = "",
)

data class CourseReviewPage(
    val summary: CourseReviewSummary = CourseReviewSummary(),
    val teacherSummaries: List<TeacherReviewSummary> = emptyList(),
    val items: List<ReviewItem> = emptyList(),
    val teacherItems: List<ReviewItem> = emptyList(),
    val total: Int = 0,
    val teacherTotal: Int = 0,
    val eligibility: CourseReviewEligibility = CourseReviewEligibility(),
)

/** 提交评价的表单：课程卡 / 老师卡可各自为空（对应 web `UpsertEvaluationInput`）。 */
data class CourseReviewSubmission(
    val courseCode: String,
    val courseName: String,
    val teacherName: String,
    val termKey: String = "",
    val termLabel: String = "",
    val course: CourseScoreInput? = null,
    val teacher: TeacherScoreInput? = null,
)

data class CourseScoreInput(
    val overall: Int,
    val gain: Int,
    val workload: Int,
    val tags: List<String> = emptyList(),
    val comment: String = "",
)

data class TeacherScoreInput(
    val overall: Int,
    val clarity: Int,
    val grading: Int,
    val tags: List<String> = emptyList(),
    val comment: String = "",
)

/** 评价后端网关。默认实现 [Unavailable] 表示未配置服务地址。 */
interface CourseReviewGateway {
    /** 是否配置了评价后端；false 时界面显示「评价服务尚未接入」并禁用提交。 */
    val available: Boolean get() = true

    suspend fun fetchCourseReviews(query: CourseReviewQuery): Result<CourseReviewPage>

    suspend fun submitReview(submission: CourseReviewSubmission): Result<Unit>

    suspend fun toggleHelpful(targetType: String, id: Long): Result<Pair<Boolean, Int>> =
        Result.failure(ReviewServiceUnavailableException())

    suspend fun report(targetType: String, id: Long, reason: String, detail: String): Result<Unit> =
        Result.failure(ReviewServiceUnavailableException())

    suspend fun deleteMine(targetType: String, id: Long): Result<Unit> =
        Result.failure(ReviewServiceUnavailableException())

    companion object {
        /** 未接入任何评价后端时的占位实现：所有请求都失败并提示「评价服务尚未接入」。 */
        val Unavailable: CourseReviewGateway = object : CourseReviewGateway {
            override val available: Boolean = false
            override suspend fun fetchCourseReviews(query: CourseReviewQuery): Result<CourseReviewPage> =
                Result.failure(ReviewServiceUnavailableException())
            override suspend fun submitReview(submission: CourseReviewSubmission): Result<Unit> =
                Result.failure(ReviewServiceUnavailableException())
        }
    }
}

/** 评价标签（对齐 web `COURSE_EVAL_TAGS`，最多选 [MAX_REVIEW_TAGS] 个）。 */
val COURSE_REVIEW_TAGS: List<String> = listOf(
    "硬核干货", "实用性强", "内容前沿", "入门友好", "任务适中", "作业偏多",
    "实验耗时", "水课省心", "适合跨专业", "期末闭卷", "大作业结课", "考核透明",
)

/** 老师评价标签（对齐 web `TEACHER_EVAL_TAGS`）。 */
val TEACHER_REVIEW_TAGS: List<String> = listOf(
    "讲课清晰", "逻辑严谨", "板书/PPT好", "互动充分", "答疑耐心", "温和友善",
    "严格考勤", "不怎么点名", "捞人给力", "给分大方", "给分严格", "考前划重点",
)

const val MAX_REVIEW_TAGS: Int = 5
const val MAX_REVIEW_COMMENT: Int = 500
const val MAX_REPORT_DETAIL: Int = 200

val REPORT_REASON_LABELS: List<Pair<String, String>> = listOf(
    "abuse" to "辱骂 / 人身攻击",
    "privacy" to "泄露隐私",
    "spam" to "广告 / 灌水",
    "inaccurate" to "失实信息",
    "other" to "其他",
)