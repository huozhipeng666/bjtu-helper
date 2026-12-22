plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.kotlin.multiplatform.library) apply false
    alias(libs.plugins.compose.compiler) apply false
    alias(libs.plugins.compose.multiplatform) apply false
    alias(libs.plugins.kotlin.multiplatform) apply false
    // [交大小助手] 自研 DDL 模块（Android Library，androidx Compose + Room）
    id("com.android.library") version "9.1.1" apply false
    id("com.google.devtools.ksp") version "2.3.16" apply false
}