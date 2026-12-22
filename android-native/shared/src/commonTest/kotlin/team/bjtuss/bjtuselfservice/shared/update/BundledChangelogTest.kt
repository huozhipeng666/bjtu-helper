package team.bjtuss.bjtuselfservice.shared.update

import kotlin.test.*

class BundledChangelogTest {
    @Test fun versionsRemainDistinctIncludingTestAndDebugBuilds() {
        val entries = BundledChangelog.entries
        assertEquals(entries.size, entries.map { it.tag }.distinct().size)
        // [交大小助手 P1.4] 更新日志已替换为交大小助手自己的版本记录。
        assertTrue(entries.any { it.tag == "v2.0.4-p1.4" })
        assertTrue(entries.any { it.tag == "v2.0.4-p1.3" })
        assertTrue(entries.any { it.tag == "v2.0.4-p1.2" })
        assertTrue(entries.any { it.tag == "v2.0.4" })
        assertFalse(entries.any { it.tag == "v2.0.2-fix" || it.tag.endsWith("-KMP") })
    }

    @Test fun everyVersionHasThreeReadableSections() {
        BundledChangelog.entries.forEach { release ->
            assertEquals(listOf("新增", "优化", "修复"), release.sections.map { it.title }, release.tag)
            assertTrue(release.sections.all { section -> section.items.isNotEmpty() && section.items.all { it.body.isNotBlank() } })
            val texts = release.sections.flatMap { it.items }.flatMap { listOfNotNull(it.title, it.body) }
            assertFalse(texts.any { "**" in it || "`" in it })
            assertTrue(texts.all { it.isNotBlank() })
        }
    }

    @Test fun newestEntryIsTheCurrentHelperBuild() {
        val newest = BundledChangelog.entries.first()
        assertEquals(newest.tag, "v${AppUpdateChecker.HELPER_VERSION}")
        val added = newest.sections.single { it.title == "新增" }.items
        assertEquals("右上角同步小圆圈", added.first().title)
    }
}