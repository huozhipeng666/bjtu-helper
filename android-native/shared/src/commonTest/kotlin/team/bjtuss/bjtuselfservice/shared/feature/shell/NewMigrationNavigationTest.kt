package team.bjtuss.bjtuselfservice.shared.feature.shell

import kotlin.test.*
import team.bjtuss.bjtuselfservice.shared.cache.AppPreferences

class NewMigrationNavigationTest {
    @Test fun changelogFollowsSettingsAndUsesNativeNavigation() {
        val preferences = AppPreferences(bottomNavigationItems = emptyList())
        val sections = applicationSections(preferences)
        assertEquals(sections.indexOf(AppSection.SETTINGS) + 1, sections.indexOf(AppSection.CHANGELOG))
        assertTrue(shouldOpenNativeSectionRoute("CHANGELOG", true, bottomNavSections(preferences)))
        assertEquals("更新日志", nativeRouteTitle("CHANGELOG"))
    }

    @Test fun fixedEntriesAndLimitSurviveMalformedSavedConfiguration() {
        val preferences = AppPreferences(bottomNavigationItems = listOf("HOME", "MAILBOX", "MAILBOX", "UNKNOWN", "CLASSROOMS", "EXAMS", "COURSEWARE", "SETTINGS", "GRADES", "MORE"))
        val tabs = bottomNavSections(preferences)
        assertEquals(listOf(AppSection.HOME, AppSection.MAILBOX, AppSection.EXAMS, AppSection.COURSEWARE, AppSection.SETTINGS, AppSection.MORE), tabs)
        // 底栏只是快捷方式：已加到底栏的入口仍应出现在应用目录中。
        assertTrue(tabs.filter { it != AppSection.HOME && it != AppSection.MORE }.all { it in applicationSections(preferences) })
        assertFalse(AppSection.CLASSROOMS in applicationSections(preferences))
    }
    @Test fun emptySelectionFallsBackToDefaultFourTabs() {
        // [交大小助手] 上游首次启动把 BOTTOM_NAVIGATION_ITEMS 写成空串；空列表应回退默认四格，
        // 而不是只剩「首页 + 应用」。
        val preferences = AppPreferences(bottomNavigationItems = emptyList())
        assertEquals(listOf(AppSection.HOME, AppSection.SCHEDULE, AppSection.DDL, AppSection.MORE), bottomNavSections(preferences))
        assertEquals(listOf(AppSection.HOME, AppSection.SCHEDULE, AppSection.DDL, AppSection.MORE), bottomNavSections(AppPreferences(bottomNavigationItems = listOf(""))))
        assertTrue(AppSection.GRADES in applicationSections(preferences))
        assertTrue(shouldOpenNativeSectionRoute("GRADES", true, bottomNavSections(preferences)))
        assertFalse(shouldOpenNativeSectionRoute("SCHEDULE", true, bottomNavSections(preferences)))
    }
    @Test fun optionalPhysicsFeaturesFollowIndependentMasterSwitches() {
        val enabled = AppPreferences(bottomNavigationItems = emptyList(), physicsLabEnabled = true, aggregateAssignments = false)
        val sections = applicationSections(enabled)
        assertEquals(sections.indexOf(AppSection.PHYVLAB) + 1, sections.indexOf(AppSection.PHYSICS_LAB))
        val offline = enabled.copy(autoSyncPhyVlab = false, showPhyVlabInBottomNav = false)
        assertFalse(AppSection.PHYVLAB in applicationSections(offline))
        assertTrue(AppSection.PHYSICS_LAB in applicationSections(offline))
        val disabled = offline.copy(physicsLabEnabled = false)
        assertFalse(AppSection.PHYSICS_LAB in applicationSections(disabled))
        assertFalse(AppSection.PHYSICS_LAB in bottomNavSections(disabled.copy(bottomNavigationItems = listOf("PHYSICS_LAB"))))
        val pinned = enabled.copy(bottomNavigationItems = listOf("PHYSICS_LAB"))
        assertTrue(AppSection.PHYSICS_LAB in bottomNavSections(pinned))
        // 加到底栏后仍保留在应用目录。
        assertTrue(AppSection.PHYSICS_LAB in applicationSections(pinned))
        assertFalse(shouldOpenNativeSectionRoute("PHYSICS_LAB", true, bottomNavSections(pinned)))
        assertTrue(shouldOpenNativeSectionRoute("PHYSICS_LAB", true, bottomNavSections(enabled)))
    }
    @Test fun newInstallPutsAggregatedAssignmentsOnTheDefaultBar() {
        // [交大小助手] 默认底栏 = 首页 / 课程表 / DDL / 应用（仍可在设置里换位/移出/加回）。
        val tabs = bottomNavSections(AppPreferences())
        assertEquals(
            listOf(AppSection.HOME, AppSection.SCHEDULE, AppSection.DDL, AppSection.MORE),
            tabs,
        )
        assertFalse(AppSection.GRADES in tabs)
        assertFalse(AppSection.HOMEWORK in tabs)
        assertFalse(AppSection.PHYVLAB in tabs)
        assertFalse(AppSection.CITEL in tabs)
        assertTrue(AppSection.DDL in applicationSections(AppPreferences()))
    }
    @Test fun configuredMailboxBecomesTabWhileUnpinnedScheduleBecomesSecondaryRoute() {
        val tabs = bottomNavSections(AppPreferences(bottomNavigationItems = listOf("MAILBOX")))
        assertFalse(shouldOpenNativeSectionRoute("MAILBOX", true, tabs))
        assertTrue(shouldOpenNativeSectionRoute("SCHEDULE", true, tabs))
    }
}
