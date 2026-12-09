package dev.pleiad.app.remote

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HostPageUrlTest {
    private val base = "http://127.0.0.1:4000/?token=t"
    private val encode: (String) -> String = { java.net.URLEncoder.encode(it, "UTF-8") }

    @Test fun aStillOwedNotificationIsSentAsOpen() {
        assertEquals("$base&open=s+1", HostPageUrl.of(base, "s 1", "pleiad/chats/b", encode))
    }

    @Test fun withoutANotificationThePageReloadsWhereItWas() {
        assertEquals("$base#pleiad/chats/b%2F1", HostPageUrl.of(base, null, "pleiad/chats/b%2F1", encode))
        assertEquals("$base#pleiad/channels/channel/c", HostPageUrl.of(base, "", "pleiad/channels/channel/c", encode))
    }

    @Test fun otherFragmentsAndNothingLoadTheBareUrl() {
        assertEquals(base, HostPageUrl.of(base, null, null, encode))
        assertEquals(base, HostPageUrl.of(base, null, "", encode))
        assertEquals(base, HostPageUrl.of(base, null, "top", encode))
        assertNull(HostPageUrl.frameFragment("settings"))
    }

    @Test fun aRecreatedWindowKeepsTheOwedNotificationElseThePagesRoute() {
        assertEquals(HostPageUrl.Kept("a", null), HostPageUrl.keep("a", "pleiad/chats/b"))
        // The notification was delivered (no longer owed): the route the page moved to wins, not the notification's conversation
        assertEquals(HostPageUrl.Kept(null, "pleiad/chats/b"), HostPageUrl.keep(null, "pleiad/chats/b"))
        assertEquals(HostPageUrl.Kept(null, null), HostPageUrl.keep(null, "x"))
        assertEquals(HostPageUrl.Kept(null, null), HostPageUrl.keep("", null))
    }
}
