package dev.pleiad.app.remote

import org.json.JSONObject
import org.json.JSONTokener

/**
 * What a host window loads again after its proxy moved. Pure: the activity passes the URL's encoded fragment and
 * Android's Uri.encode, so the JVM tests use strings.
 *
 * The page keeps the last open conversation in localStorage, but that storage belongs to the old proxy origin. Before
 * replacing the page, the shell reads the conversation out of the old page and carries it in the existing ?open=/host
 * parameters. Without one, the page's own #pleiad/… route is the next best route (a channel, settings, or a conversation
 * on this host). Anything else would reopen the newest conversation instead of the one the person was reading.
 */
object HostPageUrl {
    data class OpenTarget(val sessionId: String, val hostId: String? = null)

    /** The page's own route in a URL fragment (pleiad/chats/…, pleiad/channels/…), or null. */
    fun frameFragment(fragment: String?): String? = fragment?.takeIf { it.startsWith("pleiad/") }

    /** [base] is the proxy's page URL (it already has the token query). An open target wins over a fragment. */
    fun of(base: String, open: OpenTarget?, fragment: String?, encode: (String) -> String): String {
        if (open != null && open.sessionId.isNotEmpty()) {
            val host = open.hostId?.takeIf { it.isNotEmpty() && it != "local" }
            return base + "&open=" + encode(open.sessionId) + (host?.let { "&host=" + encode(it) } ?: "")
        }
        val route = frameFragment(fragment) ?: return base
        return "$base#$route"
    }

    /**
     * The target read by the shell's small localStorage probe. The probe returns the raw pleiad-view / pleiad-current
     * values as one JSON string; Android's evaluateJavascript callback wraps string results in JSON quotes.
     *
     * This follows the page's readAddress rule: a readable pleiad-view wins even when it is a channel/bot/routine (so no
     * conversation is carried and the page's own #pleiad/… route is used instead). pleiad-current is only the fallback
     * for a missing or unreadable pleiad-view.
     */
    fun savedTarget(raw: String?): OpenTarget? {
        if (raw.isNullOrEmpty() || raw == "null") return null
        val decoded = try {
            (JSONTokener(raw).nextValue() as? String) ?: raw
        } catch (_: Exception) { raw }
        val outer = try { JSONObject(decoded) } catch (_: Exception) { return null }
        val viewText = outer.optString("view")
        if (viewText.isNotEmpty()) {
            val view = try { JSONObject(viewText) } catch (_: Exception) { null }
            if (view != null) {
                val session = field(view, "sessionId")
                val hasPlace = session != null || field(view, "channelId") != null || field(view, "botId") != null ||
                    field(view, "routineId") != null
                if (hasPlace) return session?.let { OpenTarget(it, field(view, "hostId")) }
            }
        }
        return outer.optString("current").takeIf { it.isNotEmpty() }?.let { OpenTarget(it) }
    }

    private fun field(o: JSONObject, key: String): String? = o.optString(key).takeIf { it.isNotEmpty() }
}
