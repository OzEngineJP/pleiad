package dev.pleiad.app.remote

// Notifications while away (docs/specs/remote-relay.md): the data shapes. The host encrypts a small, fixed-size
// notice per device (core/notify/crypto.mjs); the device decrypts it here, decides what to show (NotifyPlanner) and the
// app turns that into Android notifications in the app's language. Pure JVM: nothing here touches Android.

import org.json.JSONObject

/** The device's own notification settings (per device; the host also keeps a copy so it can filter before sending). */
data class NotifySettings(
    val enabled: Boolean = false,
    val reply: Boolean = true,
    val failed: Boolean = true,
    val done: Boolean = true,
    /** Show the conversation title on the lock screen (default off: a generic sentence is shown instead). */
    val lockNames: Boolean = false,
    /** Do not notify about a conversation that is open on the PC (the host filters; this flag tells it to). */
    val skipPc: Boolean = true,
) {
    /** The shape the host's `notifyRegister` takes (core/notify/policy.mjs normalizeDeviceSettings). */
    fun toJson(): JSONObject = JSONObject()
        .put("enabled", enabled).put("reply", reply).put("failed", failed).put("done", done)
        .put("lockNames", lockNames).put("skipPc", skipPc)

    companion object {
        fun fromJson(o: JSONObject?): NotifySettings {
            if (o == null) return NotifySettings()
            val d = NotifySettings()
            return NotifySettings(
                enabled = o.optBoolean("enabled", d.enabled), reply = o.optBoolean("reply", d.reply),
                failed = o.optBoolean("failed", d.failed), done = o.optBoolean("done", d.done),
                lockNames = o.optBoolean("lockNames", d.lockNames), skipPc = o.optBoolean("skipPc", d.skipPc),
            )
        }
    }
}

object NoticeKind {
    const val APPROVAL = "approval"
    const val QUESTION = "question"
    const val FAILED = "failed"
    const val SCHEDULE_MISSED = "scheduleMissed"
    const val DONE = "done"
    /** A new device waits on the host's approval window. A notice only: it is allowed on the host's screen. */
    const val DEVICE = "device"
    const val CANCEL = "cancel"
    const val CALL_RING = "callRing"
    const val CALL_CLOSE = "callClose"
}

/** One decrypted notice. Titles are conversation names; a bot reply completion also carries the opening line of its post. */
data class PushNotice(
    val seq: Long,
    val at: Long,
    val kind: String,
    val hostId: String,
    val host: String,
    val session: String,
    val title: String,
    /** The approval / question id (approval, question, and cancel of an approval); the request id for [NoticeKind.DEVICE]. */
    val id: String?,
    /**
     * For [NoticeKind.CANCEL]: "approval" (decided somewhere), "seen" (a completion / failure was looked at) or
     * "device" (the device request was settled on the host).
     */
    val cancel: String?,
    val ringId: String? = null,
    val callId: String? = null,
    val fromName: String = "",
    val expiresAt: Long = 0,
    val label: String = "",
    /** The thread / DM whose notification replaces the previous one (empty = the session itself). */
    val collapse: String = "",
    /** The opening line of the bot's post (only for a bot reply completion). */
    val excerpt: String? = null,
    /** The bot's display name (only for a bot reply completion). */
    val actor: String = "",
) {
    companion object {
        fun fromJson(o: JSONObject): PushNotice? {
            if (o.optInt("v") != 1) return null
            val kind = o.optString("kind")
            val call = kind == NoticeKind.CALL_RING || kind == NoticeKind.CALL_CLOSE
            if (!call && kind !in setOf(NoticeKind.APPROVAL, NoticeKind.QUESTION, NoticeKind.FAILED, NoticeKind.SCHEDULE_MISSED, NoticeKind.DONE, NoticeKind.DEVICE, NoticeKind.CANCEL)) return null
            fun id(field: String) = (o.opt(field) as? String)?.takeIf { it.length in 1..200 }
            if (call && (id("ringId") == null || id("hostId") == null)) return null
            if (kind == NoticeKind.CALL_RING && (id("callId") == null || o.opt("fromName") !is String || o.optLong("expiresAt") <= 0)) return null
            val seq = o.optLong("seq", 0)
            if (seq <= 0) return null
            return PushNotice(
                seq = seq, at = o.optLong("at", 0), kind = kind, hostId = o.optString("hostId"), host = o.optString("host"), session = o.optString("session"),
                title = o.optString("title"), collapse = o.optString("collapse"), excerpt = o.optString("excerpt").takeIf { it.isNotEmpty() }, actor = o.optString("actor"),
                id = o.optString("id").takeIf { it.isNotEmpty() }, cancel = o.optString("cancel").takeIf { it.isNotEmpty() },
                ringId = id("ringId"), callId = id("callId"), fromName = o.optString("fromName"), expiresAt = o.optLong("expiresAt"), label = o.optString("label"),
            )
        }
    }
}

/** What the app should do to the notification shade. The app keys notifications by [key] (a stable id per key). */
sealed interface NotifyAction {
    val key: String

    /**
     * One conversation's notification (one per conversation: a newer one overwrites). [attention] = needs a reply or
     * failed (high-priority channel), otherwise the completion channel. [silent]: post without alerting (a completion
     * under a bundle — the bundle carries the alert — or a quiet re-post after a re-count).
     */
    data class Post(
        override val key: String,
        val kind: String,
        val hostId: String,
        val host: String,
        val session: String,
        val title: String,
        val at: Long,
        val attention: Boolean,
        val silent: Boolean = false,
        /** Number of approvals / questions pending in this conversation. */
        val pending: Int = 1,
        val excerpt: String? = null,
        val actor: String = "",
    ) : NotifyAction

    /** "N conversations finished" for one host: the group summary on top of the completions' own notifications. */
    data class Bundle(
        override val key: String,
        val hostId: String,
        val host: String,
        val count: Int,
        /** Newest first. */
        val titles: List<String>,
        /** Opened when the bundle is tapped: the newest finished conversation. */
        val session: String,
        val at: Long,
        val silent: Boolean = false,
    ) : NotifyAction

    data class Ring(
        override val key: String, val hostId: String, val ringId: String,
        val fromName: String, val expiresAt: Long, val label: String,
    ) : NotifyAction {
        fun shouldNotify(frontHost: String?, locked: Boolean) = locked || frontHost != hostId
        fun revealNames(locked: Boolean, lockNames: Boolean) = !locked || lockNames
    }
    data class Close(override val key: String) : NotifyAction
    data class Cancel(override val key: String) : NotifyAction
}
