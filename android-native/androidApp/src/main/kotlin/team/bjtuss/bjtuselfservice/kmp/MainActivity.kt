package team.bjtuss.bjtuselfservice.kmp

import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.lifecycle.ViewModelProvider
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import team.bjtuss.bjtuselfservice.kmp.live.CourseLiveUpdates
import team.bjtuss.bjtuselfservice.shared.App
import team.bjtuss.bjtuselfservice.shared.AuthenticatedSession
import team.bjtuss.bjtuselfservice.kmp.update.AndroidUpdateHost
import team.bjtuss.bjtuselfservice.kmp.update.observeAndroidUpdateInstallation
import team.bjtuss.bjtuselfservice.shared.logging.AppLog

class MainActivity : ComponentActivity() {
    private val nativeHostState = team.bjtuss.bjtuselfservice.shared.feature.shell.NativeHostState()
    private val refreshRate = AndroidRefreshRateController(this)
    private lateinit var runtimeOwner: AndroidAppRuntimeOwner
    private val publishSession: (AuthenticatedSession?) -> Unit = { runtimeOwner.publish(it) }
    // 卡片 Live 菜单第一次开启时申请通知权限；结果交回实时动态协调器。
    private val notificationPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        CourseLiveUpdates.onPermissionResult(this, granted)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        AndroidAuthenticatedSessionRegistry.installLifecycle(application)
        // 课表快照写入后通知桌面小组件重排、实时动态重新对齐（进程内一次即可，重复调用无副作用）。
        team.bjtuss.bjtuselfservice.shared.feature.widget.installAndroidCourseWidgetStore(this) {
            team.bjtuss.bjtuselfservice.kmp.widget.CourseWidgetUpdater.updateAll(it)
            CourseLiveUpdates.reconcile(it)
        }
        CourseLiveUpdates.install(this)
        CourseLiveUpdates.attachPermissionRequester {
            notificationPermission.launch(android.Manifest.permission.POST_NOTIFICATIONS)
        }
        // 课程回放下载/合成时的保活：前台服务负责通知栏进度，任务本身仍在会话作用域里跑。
        team.bjtuss.bjtuselfservice.shared.media.PlaybackPlatformHooks.backgroundHost =
            team.bjtuss.bjtuselfservice.kmp.playback.AndroidPlaybackBackgroundHost(applicationContext)
        enableImmersiveEdgeToEdge()
        // 调试日志只在 debug 构建开启；release 保持关闭。
        AppLog.enabled = BuildConfig.DEBUG
        // 不要在此处预热 WebView：Chromium 会让 HyperOS 把应用标成「跟随应用内设置」并锁 60Hz。
        refreshRate.start()
        runtimeOwner = ViewModelProvider(this)[AndroidAppRuntimeOwner::class.java]
        val fileGateway = AndroidFileGateway(this)
        observeAndroidUpdateInstallation()
        setContent {
            AndroidUpdateHost {
                // [交大小助手] DDL 模块：界面与宿主桥经 App(...) 传入壳层（LocalDdlContent / LocalDdlHostBridge）。
                val ddlBridge = androidx.compose.runtime.remember { AndroidDdlBridge.build() }
                // [交大小助手] 新首页（此刻 / 接下来 / 本周）与页面跳转命令总线。
                val commandBus = androidx.compose.runtime.remember { team.bjtuss.bjtuselfservice.shared.feature.shell.AppCommandBus() }
                val homeBridge = androidx.compose.runtime.remember(commandBus) { AndroidHomeBridge.build(commandBus) }
                // [交大小助手 P1.3] 新课程表（日/周视图）+ 课程评价网关（默认未接入，留接口）。
                val reviewGateway = androidx.compose.runtime.remember { com.bjtu.helper.ddl.data.CourseReviewConfig.gateway() }
                val scheduleBridge = androidx.compose.runtime.remember(commandBus, reviewGateway) {
                    AndroidScheduleBridge.build(commandBus, reviewGateway)
                }
                App(
                    appRuntime = runtimeOwner.runtime,
                    accountSecurityStore = runtimeOwner.securityStore,
                    cacheStoreHandle = runtimeOwner.cacheStore,
                    fileGateway = fileGateway,
                    playbackRecovery = runtimeOwner.playbackRecovery,
                    directoryGateway = fileGateway,
                    nativeNavigationEnabled = true,
                    nativeHostState = nativeHostState,
                    ddlContent = { bridge -> com.bjtu.helper.ddl.ui.DdlRoot(bridge) },
                    ddlHostBridge = ddlBridge,
                    appCommandBus = commandBus,
                    homeContent = { bridge -> com.bjtu.helper.ddl.ui.AssistantHomeRoot(bridge) },
                    homeHostBridge = homeBridge,
                    scheduleContent = { bridge -> com.bjtu.helper.ddl.ui.ScheduleRoot(bridge) },
                    scheduleHostBridge = scheduleBridge,
                    onOpenExternalUrl = ::openExternalUrl,
                    onOpenNativeRoute = { routeId ->
                        if (BuildConfig.DEBUG) Log.d("NativeNavigation", "Root requested route=$routeId sessionReady=${AndroidAuthenticatedSessionRegistry.session != null}")
                        startActivity(NativeDetailActivity.intentFor(this, routeId))
                    },
                    onAuthenticatedSessionChanged = publishSession,
                )
            }
        }
    }

    override fun onResume() {
        super.onResume()
        AndroidAuthenticatedSessionRegistry.session?.reportActivePage(null)
        AndroidAuthenticatedSessionRegistry.notifyAppBecameActive()
        // 从设置页回来时通知权限可能变了；也补上后台没按时到的换课。
        CourseLiveUpdates.reconcile(this)
        refreshRate.apply()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) refreshRate.apply()
    }

    override fun onDestroy() {
        refreshRate.stop()
        CourseLiveUpdates.attachPermissionRequester(null)
        super.onDestroy()
    }

    private fun openExternalUrl(url: String) {
        openHttpsUrl(this, url)
    }
}
