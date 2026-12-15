package dev.pleiad.app.plus

import dev.pleiad.app.remote.HostRecord
import dev.pleiad.app.remote.PairingCodec
import org.json.JSONObject

/** The host a phone boots into. A usable PC comes first; a stopped cloud host is only woken by the person's retry. */
data class InitialTarget(val hostId: String, val via: String)

/** A workspace in Plus's /v1/tenants answer, reduced to what the phone's cloud rows need. */
/** own: Plus marks only the caller's own personal workspace (a guest's row of someone else's personal workspace is kind=personal too). */
data class PlusTenant(val tenantId: String, val name: String, val kind: String, val role: String, val own: Boolean = false)

/** The cloud host state the Plus api answers with, reduced to what booting needs. */
data class MobileCloudHost(
    val state: String,
    val reason: String? = null,
    val retryAt: String? = null,
    val relayHostId: String? = null,
    val relayHostKey: String? = null,
    val relayUrl: String? = null,
    val pending: Boolean = false,
)

object InitialHost {
    /**
     * Workspaces whose cloud host a phone may ask a ticket for. Plus refuses an organization's member/guest
     * (cloud_host_role), so listing them as openable would wake a host the phone cannot enter.
     */
    fun cloudTicketTenants(rows: List<PlusTenant>): List<PlusTenant> {
        val usable = rows.filter { row ->
            row.tenantId.isNotEmpty() && (row.own || (row.kind == "organization" && (row.role == "owner" || row.role == "admin")))
        }
        return usable.sortedWith(compareBy { if (it.own) 0 else 1 })
    }

    /**
     * The first usable PC in the account ledger's order. A Plus-online PC is usable without measuring it first;
     * a legacy own-relay pairing is the next candidate unless already skipped.
     * Offline ledger PCs are not usable, so they do not keep the cloud host asleep.
     */
    fun choose(saved: List<HostRecord>, listed: List<PlusHost>, skip: Set<String> = emptySet()): InitialTarget? {
        val online = listed.firstOrNull { it.online && it.publicKey.isNotEmpty() && it.hostId !in skip }
        if (online != null) return InitialTarget(online.hostId, "plus")
        val own = saved.firstOrNull { it.via == "own" && it.revokedAt == null && it.hostId !in skip }
        return own?.let { InitialTarget(it.hostId, "own") }
    }

    /** Mirrors core/plus/cloud-desktop.mjs: 404 means the row does not exist yet; 403 cloud_hosts_pending means hidden/no-host. */
    fun cloudFromApi(status: Int, body: JSONObject?): MobileCloudHost {
        val reason = body?.optString("reason")?.ifEmpty { null }
        val errCode = body?.optJSONObject("error")?.optString("code")?.ifEmpty { null }
        val retryAt = body?.optString("retryAt")?.ifEmpty { null }
        val isPending = (status == 403 && (errCode == "cloud_hosts_pending" || reason == "cloud_hosts_pending")) ||
            errCode == "cloud_hosts_pending" || reason == "cloud_hosts_pending"
        if (isPending) return MobileCloudHost("unknown", reason = "cloud_hosts_pending", pending = true)
        val state = body?.optString("state")?.takeIf { it in setOf("stopped", "starting", "stopping", "running", "unknown") }
        if (state != null) {
            return MobileCloudHost(
                state,
                reason,
                retryAt,
                body.optString("relayHostId").ifEmpty { null },
                body.optString("relayHostKey").ifEmpty { null },
                body.optString("relayUrl").ifEmpty { null },
            )
        }
        if (status == 404 || errCode == "not_found") return MobileCloudHost("stopped")
        return MobileCloudHost("unknown", reason ?: errCode ?: "unavailable", retryAt)
    }

    /** open / cloud-stopped / wake / wait / hide / fail. Unknown is never woken just to look at it. */
    fun cloudAction(cloud: MobileCloudHost, wakes: Int = 0, wake: Boolean = false): String {
        if (cloud.pending) return "hide"
        if (cloud.state == "running" && cloud.reason == null && !cloud.relayHostId.isNullOrEmpty()
            && !cloud.relayHostKey.isNullOrEmpty() && !cloud.relayUrl.isNullOrEmpty()) return "open"
        if (cloud.state == "starting" || cloud.state == "stopping") return "wait"
        if (cloud.state == "stopped" && cloud.reason == null) {
            if (!wake) return "cloud-stopped"
            return if (wakes < 2) "wake" else "fail"
        }
        return "fail"
    }

    /**
     * One row of the phone's cloud list. canConnect is the same decision boot makes, so a row is
     * only marked online when tapping it can open the host. Relay credentials stay out of the list.
     */
    fun cloudRow(tenant: PlusTenant, cloud: MobileCloudHost): JSONObject = JSONObject()
        .put("tenantId", tenant.tenantId)
        .put("tenantName", tenant.name)
        .put("kind", tenant.kind)
        .put("role", tenant.role)
        .put("state", cloud.state)
        .put("canConnect", cloudAction(cloud) == "open")
        .put("reason", cloud.reason ?: JSONObject.NULL)
        .put("retryAt", cloud.retryAt ?: JSONObject.NULL)

    /** The next inspect delay in milliseconds, bounded like the desktop's cloud opening loop. */
    fun cloudDelayMs(retryAt: String?, now: Long = System.currentTimeMillis()): Long {
        val at = try { java.time.Instant.parse(retryAt ?: return 1500).toEpochMilli() } catch (_: Exception) { return 1500 }
        return (at - now).coerceIn(1000, 10_000)
    }

    /** Extracts `auth_time` (epoch seconds) from a Firebase ID token JWT payload without verifying signatures. */
    fun jwtAuthTime(token: String?): Long? {
        val parts = token?.split('.') ?: return null
        if (parts.size != 3 || parts[1].isEmpty()) return null
        return try {
            val raw = String(PairingCodec.b64urlDecode(parts[1]), Charsets.UTF_8)
            val o = JSONObject(raw)
            val v = o.opt("auth_time")
            if (v is Number) v.toLong() else null
        } catch (_: Exception) {
            null
        }
    }

    /**
     * True when the ID token's login (`auth_time`) has enough headroom before Plus's 300 s recent-login window
     * that waking and waiting for an unpaired sleeping cloud host can finish in time to take cloud-ticket.
     */
    fun canWakeUnpaired(idToken: String?, nowSec: Long = System.currentTimeMillis() / 1000, maxAgeSec: Long = 180): Boolean {
        val authTime = jwtAuthTime(idToken) ?: return false
        return authTime <= nowSec + 60 && nowSec - authTime <= maxAgeSec
    }
}
