package dev.pleiad.app.remote

/**
 * What a host window loads, and what it keeps across a re-created activity (docs/specs/remote-relay.md).
 * Pure: the activity passes the URL's encoded fragment and Android's Uri.encode, so the JVM tests use strings.
 *
 * A tapped notification's conversation (&open=) is owed until a page actually finishes. Without one, the window
 * reloads where the page was (#pleiad/…): an error retry or a re-created activity (rotation, coming back after the
 * system dropped it) must not fall back to the conversation the window started with, nor re-apply a notification
 * the page already opened (2026-12-09).
 */
object HostPageUrl {
    /** The page's own route in a URL fragment (pleiad/chats/…, pleiad/channels/…), or null. */
    fun frameFragment(fragment: String?): String? = fragment?.takeIf { it.startsWith("pleiad/") }

    /** [base] = the proxy's page URL (it has a query). [open] wins over [fragment]. */
    fun of(base: String, open: String?, fragment: String?, encode: (String) -> String): String {
        if (!open.isNullOrEmpty()) return base + "&open=" + encode(open)
        val route = frameFragment(fragment) ?: return base
        return "$base#$route"
    }

    /** What a re-created activity resumes: a still-owed notification, else the page's route. */
    data class Kept(val open: String?, val fragment: String?)

    fun keep(owedOpen: String?, fragment: String?): Kept =
        if (!owedOpen.isNullOrEmpty()) Kept(owedOpen, null) else Kept(null, frameFragment(fragment))
}
