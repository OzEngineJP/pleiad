package dev.pleiad.app.remote

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The notice page the proxy shows while the host is unreachable (docs/specs/remote-relay.md): a way back to the host list. */
class UnavailablePageTest {
    private val loop = Loop("test-loop")
    private val creds = HostCreds("h", ByteArray(32), "https://relay.example", "d", "t", "desk")

    @After fun done() = loop.shutdown()

    private fun page(state: String, texts: ProxyTexts = DefaultTexts) =
        DeviceProxy(loop, creds, KeyPair.generate(), texts = texts).unavailablePage(state)

    @Test fun hasAButtonBackToTheHostList() {
        for (state in listOf("offline", "host-offline", "revoked")) {
            val html = page(state)
            // Hidden until the app's host window provides window.backToHosts; the page has no CSP of its own, so the inline script runs
            assertTrue(state, html.contains("""<button type="button" id="back-to-hosts" hidden>Back</button>"""))
            assertTrue(state, html.contains("window.backToHosts()"))
            assertTrue(state, html.contains("typeof window.backToHosts==='function'"))
        }
    }

    @Test fun theButtonTextComesFromTheAppAndIsEscaped() {
        val texts = object : ProxyTexts by DefaultTexts {
            override fun backToHosts() = "<b>一覧</b>"
        }
        assertTrue(page("offline", texts).contains(">&lt;b&gt;一覧&lt;/b&gt;</button>"))
    }

    @Test fun keepsTheAutoRefreshExceptWhenRevoked() {
        assertTrue(page("offline").contains("""<meta http-equiv="refresh" content="5">"""))
        assertFalse(page("revoked").contains("http-equiv=\"refresh\""))
        // waiting for the person on the host's screen: reloading does not help
        assertFalse(page("reapprove").contains("http-equiv=\"refresh\""))
        assertTrue(page("reapprove").contains("allowed again on the host"))
        assertEquals(-1, page("offline").indexOf("Content-Security-Policy"))
    }

    @Test fun cloudHostOfflineShowsCloudSpecificNoticeWhilePcKeepsPcNotice() {
        val pcHtml = page("host-offline")
        assertTrue(pcHtml.contains("<h1>Can&#39;t reach the host</h1>"))
        assertTrue(pcHtml.contains("Make sure Pleiad is running on the host."))

        val cloudCreds = creds.copy(via = "plus", cloudTenantId = "07e2684e-5f8e-4a90-831a-2f63cc0d9823")
        val cloudHtml = DeviceProxy(loop, cloudCreds, KeyPair.generate(), texts = DefaultTexts).unavailablePage("host-offline")
        assertTrue(cloudHtml.contains("<h1>The cloud host is stopped or starting</h1>"))
        assertTrue(cloudHtml.contains("It will open automatically once connected."))
        assertTrue(cloudHtml.contains("tap &quot;Try again&quot;"))
        assertFalse(cloudHtml.contains("Make sure Pleiad is running on the host."))

        val blockedHtml = DeviceProxy(loop, cloudCreds, KeyPair.generate(), texts = DefaultTexts).unavailablePage("blocked")
        assertTrue(blockedHtml.contains("<h1>This account can&#39;t use the cloud host</h1>"))
        assertTrue(blockedHtml.contains("Check your subscription"))
        assertTrue(blockedHtml.contains("tap &quot;Try again&quot;"))
        assertFalse(blockedHtml.contains("official relay"))
    }
}
