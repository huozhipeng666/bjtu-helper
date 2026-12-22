import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import org.jetbrains.kotlin.gradle.plugin.mpp.KotlinNativeTarget
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.TaskAction
import java.time.ZonedDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

// 来源：BJTUselfService-KMP-Refreshed v2.0.4-Expressive（MIT）。
// 本文件相对上游的改动：
//  - P0：去掉 desktop 目标（仅保留 Android）；
//  - P1.5：恢复上游 iOS 目标（iosArm64 / iosSimulatorArm64）与 appleMain/iosMain 源集（来源见 iosApp/README.md）。
//    iOS 目标只能在 macOS + Xcode 上编译；Windows 上仅做配置，相关编译任务自动跳过。
plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kotlin.multiplatform.library)
    alias(libs.plugins.compose.multiplatform)
    alias(libs.plugins.compose.compiler)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.sqldelight)
}

group = "team.bjtuss.bjtuselfservice"
version = "0.1.0"

// A packaging run supplies the same identifier to every target; otherwise use
// the local build time so successive local builds can be distinguished.
abstract class GeneratePackageBuildInfo : DefaultTask() {
    @get:Input
    abstract val packageBuildId: Property<String>

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @TaskAction
    fun generate() {
        val requestedId = packageBuildId.get()
        require(requestedId == "local" || requestedId == "bundle" || requestedId.matches(Regex("[0-9]+\\.[0-9]+"))) {
            "Invalid package build ID"
        }
        val id = when (requestedId) {
            "local" -> "local-" + ZonedDateTime.now(ZoneId.of("Asia/Shanghai")).format(DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss-SSS"))
            "bundle" -> "local"
            else -> requestedId
        }
        val output = outputDir.get().file("team/bjtuss/bjtuselfservice/shared/update/PackageBuildInfo.kt").asFile
        output.parentFile.mkdirs()
        val content = "package team.bjtuss.bjtuselfservice.shared.update\n\ninternal const val GENERATED_PACKAGE_BUILD_ID = \"$id\"\n"
        if (!output.isFile || output.readText() != content) output.writeText(content)
    }
}

val generatePackageBuildInfo = tasks.register<GeneratePackageBuildInfo>("generatePackageBuildInfo") {
    packageBuildId.set(
        providers.environmentVariable("BJTU_BUILD_ID_IN_APP_BUNDLE")
            .filter { it == "true" }.map { "bundle" }
            .orElse(providers.environmentVariable("BJTU_PACKAGE_BUILD_ID"))
            .orElse("local"),
    )
    outputDir.set(layout.buildDirectory.dir("generated/packageBuildInfo/commonMain"))
    // The clock is read at execution time, including when configuration cache is reused.
    outputs.upToDateWhen { false }
}

kotlin {
    android {
        namespace = "team.bjtuss.bjtuselfservice.shared"
        compileSdk = 36
        // 上游为 28；本项目经确认后尝试降到 26（Android 8.0）。
        minSdk = 26

        androidResources {
            enable = true
        }

        compilerOptions {
            jvmTarget.set(JvmTarget.JVM_17)
        }

        // 上游用 desktopTest 跑 commonTest；只保留 Android 后改为 Android host test（JVM 上跑），
        // 让上游 179 个 commonTest 文件继续作为回归护栏。任务名：:shared:testAndroidHostTest。
        withHostTestBuilder {}
    }

    // [交大小助手 P1.5] 恢复上游 iOS 目标（照搬上游 latest-v2.0.4 的 shared/build.gradle.kts）：
    // 框架名 BJTUShared（静态 framework），UIKit 表单桥走 cinterop uikitSheet。
    iosArm64()
    iosSimulatorArm64()
    // 手动添加 JVM 共用源集前先保留默认 Apple 层级。
    applyDefaultHierarchyTemplate()

    targets.withType<KotlinNativeTarget>().configureEach {
        compilations.getByName("main") {
            cinterops {
                create("uikitSheet") {
                    defFile(project.file("src/iosMain/cinterop/UIKitSheetBridge.def"))
                    // includeDirs 会把头文件登记为任务输入；只用 -I 时改了 .h 不会重新生成绑定。
                    includeDirs(project.file("src/iosMain/cinterop"))
                }
            }
        }
        binaries.framework {
            baseName = "BJTUShared"
            isStatic = true
        }
    }

    sourceSets {
        commonMain { kotlin.srcDir(generatePackageBuildInfo) }

        // 说明：上游的 mediaJvmMain（MP4 盒处理、SchoolTlsTrustManager 等 9 个文件）
        // 在只保留 Android 端后已合并进 androidMain（见 PATCHES.md）。

        commonMain.dependencies {
            implementation(libs.compose.runtime)
            implementation(libs.compose.foundation)
            implementation(libs.compose.material3)
            implementation("androidx.graphics:graphics-shapes:1.1.0")
            implementation(libs.compose.ui)
            implementation(libs.compose.resources)
            implementation(libs.navigation3.ui)
            implementation(libs.kotlinx.datetime)
            implementation(libs.ksoup)
            implementation(libs.ktor.client.core)
            implementation(libs.kotlinx.io.core)
            implementation(libs.kotlinx.serialization.json)
            implementation(libs.sqldelight.runtime)
            implementation(libs.kotlinx.coroutines.core)
        }

        commonTest.dependencies {
            implementation(kotlin("test"))
        }

        androidMain.dependencies {
            implementation(libs.ktor.client.okhttp)
            // Pin the concrete engine dependency instead of relying on Ktor's
            // transitive version so security review and upgrades are explicit.
            implementation(libs.okhttp)
            implementation(libs.sqldelight.android.driver)
        }

        // [交大小助手 P1.5] iOS 原生（appleMain 是 Apple 各端的公共上游）：网络走 Darwin(URLSession)，缓存库走原生 sqlite driver。
        appleMain.dependencies {
            implementation(libs.ktor.client.darwin)
            implementation(libs.sqldelight.native.driver)
        }
    }
}

sqldelight {
    databases {
        create("CacheDatabaseSql") {
            packageName.set("team.bjtuss.bjtuselfservice.shared.cache.db")
            schemaOutputDirectory.set(file("src/commonMain/sqldelight/databases"))
        }
    }
}

compose.resources {
    publicResClass = true
    packageOfResClass = "team.bjtuss.bjtuselfservice.shared.resources"
}

// 应用按手机时区显示时间；JVM 测试统一跑在北京时间，结果不随开发机或 CI 所在时区变化。
// 需要验证其他时区的测试显式传入时区。
tasks.withType<Test>().configureEach {
    systemProperty("user.timezone", "Asia/Shanghai")
    providers.systemProperty("assignmentScrollTop.artifactDir").orNull?.let { directory ->
        systemProperty("assignmentScrollTop.artifactDir", directory)
    }
}

// [交大小助手 P1.5] 恢复上游 iOS 模拟器测试时区覆盖：SIMCTL_CHILD_ 前缀的变量会传给模拟器里的测试进程。
tasks.withType<org.jetbrains.kotlin.gradle.targets.native.tasks.KotlinNativeSimulatorTest>().configureEach {
    environment("SIMCTL_CHILD_TZ", "Asia/Shanghai")
}