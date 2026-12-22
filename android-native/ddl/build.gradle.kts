import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// [交大小助手] DDL 模块：独立 Room 库（bjtu-local.db）+ androidx Compose 界面。
// 依赖 `:shared` 只为读取 DdlHostBridge / DdlSourceItem（壳层注入的上游快照协议）。
plugins {
    id("com.android.library")
    alias(libs.plugins.compose.compiler)
    id("com.google.devtools.ksp")
}

android {
    namespace = "com.bjtu.helper.ddl"
    compileSdk = 36

    defaultConfig {
        minSdk = 26
    }

    buildFeatures {
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(project(":shared"))
    // 与 shared 使用同一组 org.jetbrains.compose 坐标，保证 Android 上解析到同一份 androidx Compose 运行时。
    implementation(libs.compose.runtime)
    implementation(libs.compose.foundation)
    implementation(libs.compose.material3)
    implementation(libs.compose.ui)
    implementation(libs.kotlinx.coroutines.core)
    implementation(libs.kotlinx.datetime)
    implementation(libs.androidx.activity.compose)

    // 独立 Room 库（沿用 M0 的 bjtu-local.db；与上游 SQLDelight 缓存库物理隔离）
    implementation("androidx.room:room-runtime:2.8.5")
    implementation("androidx.room:room-ktx:2.8.5")
    ksp("androidx.room:room-compiler:2.8.5")
}