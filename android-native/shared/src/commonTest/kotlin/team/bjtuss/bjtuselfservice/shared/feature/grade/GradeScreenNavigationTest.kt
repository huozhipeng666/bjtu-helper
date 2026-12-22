package team.bjtuss.bjtuselfservice.shared.feature.grade

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import team.bjtuss.bjtuselfservice.shared.feature.shell.MailboxBackTarget
import team.bjtuss.bjtuselfservice.shared.feature.shell.mailboxBackTarget
import team.bjtuss.bjtuselfservice.shared.feature.shell.shouldHandleInlineMailboxBack
import team.bjtuss.bjtuselfservice.shared.feature.shell.shouldOpenNativeSectionRoute

class GradeScreenNavigationTest {
    @Test
    fun mailboxAndClassroomRootsPushNativelyFromMore() {
        assertTrue(shouldOpenNativeSectionRoute("MAILBOX", useNativeSecondaryRoutes = true))
        assertTrue(shouldOpenNativeSectionRoute("CLASSROOMS", useNativeSecondaryRoutes = true))
        assertTrue(shouldOpenNativeSectionRoute("CLASSROOM_OCCUPANCY", useNativeSecondaryRoutes = true))
        assertTrue(shouldOpenNativeSectionRoute("EXAMS", useNativeSecondaryRoutes = true))
        // [交大小助手] 默认底栏改为 首页 / 课程表 / DDL / 应用：位于默认底栏上的入口不压栈，
        // 其余目录入口（含物理在线）紧凑端由宿主压栈。
        assertTrue(shouldOpenNativeSectionRoute("PHYVLAB", useNativeSecondaryRoutes = true))
        assertFalse(shouldOpenNativeSectionRoute("DDL", useNativeSecondaryRoutes = true))
        assertFalse(shouldOpenNativeSectionRoute("MAILBOX", useNativeSecondaryRoutes = false))
        assertFalse(shouldOpenNativeSectionRoute("EXAMS", useNativeSecondaryRoutes = false))
    }

    @Test
    fun inlineMailboxDetailUsesTheTopBarBackAction() {
        assertEquals(
            MailboxBackTarget.LIST,
            mailboxBackTarget(
                useNativeSecondaryRoutes = false,
                hasSelectedMessage = true,
                isMessageLoading = false,
            ),
        )
        assertEquals(
            MailboxBackTarget.LIST,
            mailboxBackTarget(
                useNativeSecondaryRoutes = false,
                hasSelectedMessage = false,
                isMessageLoading = true,
            ),
        )
    }

    @Test
    fun mailboxRootAndNativeDetailKeepTheParentBackAction() {
        assertEquals(
            MailboxBackTarget.PARENT,
            mailboxBackTarget(
                useNativeSecondaryRoutes = false,
                hasSelectedMessage = false,
                isMessageLoading = false,
            ),
        )
        assertEquals(
            MailboxBackTarget.PARENT,
            mailboxBackTarget(
                useNativeSecondaryRoutes = true,
                hasSelectedMessage = true,
                isMessageLoading = false,
            ),
        )
        assertEquals(
            MailboxBackTarget.LIST,
            mailboxBackTarget(
                useNativeSecondaryRoutes = false,
                hasSelectedMessage = true,
                isMessageLoading = false,
            ),
        )
    }

    @Test
    fun inlineMailboxSystemBackReturnsToTheListBeforePoppingMore() {
        assertTrue(
            shouldHandleInlineMailboxBack(
                currentRouteIsMailbox = true,
                mailboxInlineDetail = true,
                mailboxInlineCompose = false,
            ),
        )
        assertTrue(
            shouldHandleInlineMailboxBack(
                currentRouteIsMailbox = true,
                mailboxInlineDetail = false,
                mailboxInlineCompose = true,
            ),
        )
        assertFalse(
            shouldHandleInlineMailboxBack(
                currentRouteIsMailbox = false,
                mailboxInlineDetail = true,
                mailboxInlineCompose = false,
            ),
        )
        assertFalse(
            shouldHandleInlineMailboxBack(
                currentRouteIsMailbox = true,
                mailboxInlineDetail = false,
                mailboxInlineCompose = false,
            ),
        )
    }
}
