package dev.pleiad.app.plus

// The Plus account's display name on the phone. The same rules as the desktop (core/plus/profile.mjs and
// web/plus-profile.mjs): 1–40 characters after trimming (a surrogate pair is one); blank or null goes back to the
// default (the Google account name, else the email before the @), which Plus decides. PATCH /v1/account/profile.

import org.json.JSONObject

object PlusProfile {
    /** Plus's limit (web/plus-profile.mjs DISPLAY_NAME_MAX). */
    const val DISPLAY_NAME_MAX = 40
    const val PATH = "/v1/account/profile"

    /** The trimmed name when it can be shown and stored (1–40 characters), else null (web/plus-profile.mjs validDisplayName). */
    fun valid(value: Any?): String? {
        if (value !is String) return null
        val name = value.trim()
        return if (name.codePointCount(0, name.length) in 1..DISPLAY_NAME_MAX) name else null
    }

    /** GET /v1/account's displayName (a bad one is dropped) and whether this Plus can change it (an older one doesn't say). */
    fun of(o: JSONObject): Pair<String?, Boolean> = valid(o.opt("displayName")) to (o.opt("displayNameEditable") == true)

    /**
     * The body to send: the trimmed name, or null to go back to the default (null, blank). A name over 40 characters
     * is a 400 here and never sent.
     */
    fun body(typed: String?): JSONObject {
        val trimmed = typed?.trim().orEmpty()
        if (trimmed.isEmpty()) return JSONObject().put("displayName", JSONObject.NULL)
        return JSONObject().put("displayName", valid(trimmed) ?: throw PlusApiError(400, "bad_request"))
    }

    /**
     * What the page gets for a change: { displayName } (the name Plus now shows; null when it gave none back) or
     * { status } — the Plus api's HTTP status, 0 when it could not be reached. web/plus-profile.mjs mobileProfileActions
     * maps it to the message.
     */
    fun result(run: () -> String?): JSONObject = try {
        JSONObject().put("displayName", run() ?: JSONObject.NULL)
    } catch (e: PlusApiError) {
        JSONObject().put("status", e.status)
    } catch (_: Exception) {
        JSONObject().put("status", 0)
    }
}
