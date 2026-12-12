package dev.pleiad.app.remote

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
     * The target read by the shell's small localStorage probe. The probe returns "<session>\n<host>" as a JavaScript
     * string; Android's evaluateJavascript callback wraps string results in JSON quotes.
     */
    fun savedTarget(raw: String?): OpenTarget? {
        if (raw.isNullOrEmpty() || raw == "null") return null
        val decoded = try {
            (JSONTokener(raw).nextValue() as? String) ?: raw
        } catch (_: Exception) { raw }
        val at = decoded.indexOf('\n')
        if (at <= 0) return null
        val session = decoded.substring(0, at)
        val host = decoded.substring(at + 1).takeIf { it.isNotEmpty() }
        return OpenTarget(session, host)
    }
}
