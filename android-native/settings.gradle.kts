pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "BJTUsHelperNative"

// P0：仅保留 Android 端两个模块（上游 multiplatform 的 shared + androidApp）。
// 桌面 / Windows / iOS 模块与 remote-site-template（Cloudflare 私人站点）未接入。
include(":shared")
include(":androidApp")
// [交大小助手] DDL 模块：独立 Room 库（bjtu-local.db）+ Compose 界面，经 LocalDdlContent 注入壳层。
include(":ddl")