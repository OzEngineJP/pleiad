package dev.pleiad.app.remote

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class HostPageUrlTest {
    private val base = "http://127.0.0.1:4000/?token=t"
    private val encode: (String) -> String = { java.net.URLEncoder.encode(it, "UTF-8") }

    @Test fun aSavedConversationIsCarriedInTheExistingOpenParameters() {
        assertEquals("$base&open=s1", HostPageUrl.of(base, HostPageUrl.OpenTarget("s1"), "pleiad/chats/other", encode))
        assertEquals("$base&open=s1&host=h1", HostPageUrl.of(base, HostPageUrl.OpenTarget("s1", "h1"), null, encode))
        assertEquals("$base&open=s1", HostPageUrl.of(base, HostPageUrl.OpenTarget("s1", "local"), null, encode))
        assertEquals("$base&open=a+b%2Fc", HostPageUrl.of(base, HostPageUrl.OpenTarget("a b/c"), null, encode))
    }

    @Test fun withoutAConversationThePagesRouteIsKept() {
        assertEquals("$base#pleiad/chats/b%2F1", HostPageUrl.of(base, null, "pleiad/chats/b%2F1", encode))
        assertEquals("$base#pleiad/channels/channel/c", HostPageUrl.of(base, null, "pleiad/channels/channel/c", encode))
    }

    @Test fun otherFragmentsAndNothingLoadTheBareUrl() {
        assertEquals(base, HostPageUrl.of(base, null, null, encode))
        assertEquals(base, HostPageUrl.of(base, null, "", encode))
        assertEquals(base, HostPageUrl.of(base, null, "top", encode))
        assertNull(HostPageUrl.frameFragment("settings"))
    }

    @Test fun theSavedTargetProbeFollowsThePagesReadAddressRule() {
        assertEquals(
            HostPageUrl.OpenTarget("s1", "h1"),
            HostPageUrl.savedTarget(probeResult("{\"sessionId\":\"s1\",\"hostId\":\"h1\"}", null))
        )
        assertEquals(HostPageUrl.OpenTarget("s1"), HostPageUrl.savedTarget(probeResult("{\"sessionId\":\"s1\"}", null)))
        assertEquals(HostPageUrl.OpenTarget("old"), HostPageUrl.savedTarget(probeResult(null, "old")))
        assertEquals(HostPageUrl.OpenTarget("old"), HostPageUrl.savedTarget(probeResult("not json", "old")))
        assertEquals(HostPageUrl.OpenTarget("old"), HostPageUrl.savedTarget(probeResult("{}", "old")))
        assertNull(HostPageUrl.savedTarget(probeResult("{\"channelId\":\"c1\",\"threadId\":\"t1\"}", "old")))
        assertNull(HostPageUrl.savedTarget(probeResult("{\"botId\":\"b1\"}", "old")))
        assertNull(HostPageUrl.savedTarget(probeResult("{\"routineId\":\"r1\"}", "old")))
        assertNull(HostPageUrl.savedTarget("null"))
        assertNull(HostPageUrl.savedTarget(null))
        assertNull(HostPageUrl.savedTarget("\"\""))
    }

    private fun probeResult(view: String?, current: String?): String {
        val o = JSONObject()
        o.put("view", view ?: "")
        o.put("current", current ?: "")
        return JSONObject.quote(o.toString())
    }
}
