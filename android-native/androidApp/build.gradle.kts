import java.io.File
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// 来源：BJTUselfService-KMP-Refreshed v2.0.4-Expressive（MIT）。
// 本文件相对上游的改动（P0）：
//  1. applicationId 改为 com.bjtu.helper.native（与现有 WebView 版 com.bjtu.helper 共存，不覆盖）；
//     namespace 保持不变（源码包名仍是 team.bjtuss.bjtuselfservice.kmp，Manifest 相对类名才能解析）。
//  2. minSdk 28 -> 26（经确认可接受到 26）。
//  3. 去掉上游强制要求的 ~/.android/bjtu-kmp-upload.keystore 与 4 个签名 secret：
//     debug 使用本机默认 debug 签名；release 暂用同一个 debug 签名（P6 正式发布时换 bjtu-helper-release.jks）。
//  4. 关闭 ABI 拆分（P0 只出一个通用 debug APK，方便真机安装）。
plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.compose.multiplatform)
    alias(libs.plugins.compose.compiler)
}

android {
    namespace = "team.bjtuss.bjtuselfservice.kmp"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.bjtu.helper.native"
        minSdk = 26
        targetSdk = 35
        versionCode = 6
        versionName = "2.0.4-p1.4"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    buildTypes {
        debug {
            // 默认 debug 签名（~/.android/debug.keystore），开箱即装。
        }
        release {
            // P6 再接入 android-shell/bjtu-helper-release.jks；P0/P1 只出 debug 过渡包。
            signingConfig = signingConfigs.getByName("debug")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(project(":shared"))
    // [交大小助手] 自研 DDL 模块（Room bjtu-local.db + Compose 界面），经 LocalDdlContent 注入壳层。
    implementation(project(":ddl"))
    implementation(libs.androidx.activity.compose)
    // 桌面小组件读 shared 的时间模型；与 shared 同一版本，不是新依赖。
    implementation(libs.kotlinx.datetime)
    // 任务持久目录使用 shared 同版本的 Path 类型。
    implementation(libs.kotlinx.io.core)
    debugImplementation(libs.compose.material3)
    debugImplementation(libs.compose.ui.tooling)
}