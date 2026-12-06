package dev.pleiad.app.plus

import dev.pleiad.app.remote.HostRecord
import org.json.JSONObject

/** The host a phone boots into. A usable PC comes first; only when none is usable does the shell wake the cloud host. */
data class InitialTarget(val hostId: String, val via: String)

/** The cloud host state the Plus api answers with, reduced to what booting needs. */
data class MobileCloudHost(
    val state: String,
    val reason: String? = null,
    val retryAt: String? = null,
    val relayHostId: String? = null,
    val relayHostKey: String? = null,
    val relayUrl: String? = null,
)

object InitialHost {
    /**
     * The first usable PC in the account ledger's order. A Plus-online PC is usable without measuring it first;
     * a legacy own-relay pairing is the next candidate because Plus does not know whether that relay reaches it.
     * Offline ledger PCs are not usable, so they do not keep the cloud host asleep.
     */
    fun choose(saved: List<HostRecord>, listed: List<PlusHost>): InitialTarget? {
        val online = listed.firstOrNull { it.online && it.publicKey.isNotEmpty() }
        if (online != null) return InitialTarget(online.hostId, "plus")
        val own = saved.firstOrNull { it.via == "own" && it.revokedAt == null }
        return own?.let { InitialTarget(it.hostId, "own") }
    }

    /** Mirrors core/plus/cloud-desktop.mjs: 404 means the row does not exist yet, so the first wake creates it. */
    fun cloudFromApi(status: Int, body: JSONObject?): MobileCloudHost {
        val state = body?.optString("state")?.takeIf { it in setOf("stopped", "starting", "stopping", "running", "unknown") }
        if (state != null) {
            return MobileCloudHost(
                state,
                body?.optString("reason")?.ifEmpty { null },
                body?.optString("retryAt")?.ifEmpty { null },
                body?.optString("relayHostId")?.ifEmpty { null },
                body?.optString("relayHostKey")?.ifEmpty { null },
                body?.optString("relayUrl")?.ifEmpty { null },
            )
        }
        if (status == 404) return MobileCloudHost("stopped")
        return MobileCloudHost("unknown", body?.optJSONObject("error")?.optString("code")?.ifEmpty { null } ?: "unavailable")
    }

    /** open / wake / wait / fail. Unknown is never woken just to look at it. */
    fun cloudAction(cloud: MobileCloudHost, wakes: Int = 0): String {
        if (cloud.state == "running" && cloud.reason == null && !cloud.relayHostId.isNullOrEmpty()
            && !cloud.relayHostKey.isNullOrEmpty() && !cloud.relayUrl.isNullOrEmpty()) return "open"
        if (cloud.state == "starting" || cloud.state == "stopping") return "wait"
        if (cloud.state == "stopped" && cloud.reason == null) return if (wakes < 2) "wake" else "fail"
        return "fail"
    }

    /** The next inspect delay in milliseconds, bounded like the desktop's cloud opening loop. */
    fun cloudDelayMs(retryAt: String?, now: Long = System.currentTimeMillis()): Long {
        val at = try { java.time.Instant.parse(retryAt ?: return 1500).toEpochMilli() } catch (_: Exception) { return 1500 }
        return (at - now).coerceIn(1000, 10_000)
    }
}
