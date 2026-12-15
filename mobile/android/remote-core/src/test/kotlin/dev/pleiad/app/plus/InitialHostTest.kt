package dev.pleiad.app.plus

import dev.pleiad.app.remote.HostRecord
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class InitialHostTest {
    private fun host(id: String, online: Boolean = true) = PlusHost(id, "key-$id", "pc-$id", "win32", online, null, null)
    private fun saved(id: String, via: String = "own", revoked: Long? = null) =
        HostRecord(id, id, "", "https://relay.example", "key", "dev", 0, null, null, revoked, via)

    @Test fun firstOnlinePlusPcWins() {
        assertEquals(InitialTarget("b", "plus"), InitialHost.choose(emptyList(), listOf(host("a", online = false), host("b"))))
    }

    @Test fun legacyOwnRelayIsTheNextCandidate() {
        assertEquals(InitialTarget("o", "own"), InitialHost.choose(listOf(saved("o")), listOf(host("a", online = false))))
    }

    @Test fun offlinePcAndRevokedOwnRelayFallThroughToCloud() {
        assertEquals(null, InitialHost.choose(listOf(saved("o", revoked = 1)), listOf(host("a", online = false))))
    }

    @Test fun cloud404IsStoppedAndRunningWithRelayOpens() {
        assertEquals("stopped", InitialHost.cloudFromApi(404, null).state)
        val running = InitialHost.cloudFromApi(200, JSONObject("""{"state":"running","relayHostId":"aaaaaaaaaaaaaaaaaaaaaaaaaa","relayHostKey":"key","relayUrl":"https://relay.example"}"""))
        assertEquals("open", InitialHost.cloudAction(running))
        assertEquals("fail", InitialHost.cloudAction(running.copy(reason = "denied")))
        assertEquals("fail", InitialHost.cloudAction(running.copy(relayHostKey = null)))
    }

    @Test fun cloudRowsAreConnectableOnlyWhenOpenableAndCarryNoRelay() {
        val tenant = PlusTenant("t", "T", "personal", "owner", own = true)
        val running = InitialHost.cloudFromApi(200, JSONObject("""{"state":"running","relayHostId":"aaaaaaaaaaaaaaaaaaaaaaaaaa","relayHostKey":"key","relayUrl":"https://relay.example"}"""))
        val row = InitialHost.cloudRow(tenant, running)
        assertEquals(true, row.getBoolean("canConnect"))
        assertEquals(false, row.has("relayHostId"))
        assertEquals(false, row.has("relayHostKey"))
        assertEquals(false, row.has("relayUrl"))
        assertEquals(false, InitialHost.cloudRow(tenant, running.copy(reason = "denied")).getBoolean("canConnect"))
        assertEquals(false, InitialHost.cloudRow(tenant, running.copy(relayHostId = null)).getBoolean("canConnect"))
        assertEquals(false, InitialHost.cloudRow(tenant, running.copy(relayHostKey = null)).getBoolean("canConnect"))
        assertEquals(false, InitialHost.cloudRow(tenant, running.copy(relayUrl = null)).getBoolean("canConnect"))
        assertEquals(false, InitialHost.cloudRow(tenant, MobileCloudHost("stopped")).getBoolean("canConnect"))
        assertEquals(JSONObject.NULL, row.get("reason"))
        assertEquals("capacity", InitialHost.cloudRow(tenant, MobileCloudHost("unknown", reason = "capacity")).get("reason"))
    }

    @Test fun stoppedWakesTwiceThenFailsAndStartingWaits() {
        assertEquals("cloud-stopped", InitialHost.cloudAction(InitialHost.cloudFromApi(200, JSONObject("""{"state":"stopped"}"""))))
        assertEquals("wake", InitialHost.cloudAction(InitialHost.cloudFromApi(200, JSONObject("""{"state":"stopped"}""")), wake = true))
        assertEquals("fail", InitialHost.cloudAction(MobileCloudHost("stopped"), wakes = 2, wake = true))
        assertEquals("wait", InitialHost.cloudAction(MobileCloudHost("starting")))
        assertEquals("fail", InitialHost.cloudAction(MobileCloudHost("unknown")))
    }

    @Test fun organizationCloudRowsAreOnlyTicketedRolesAndPersonalComesFirst() {
        val rows = listOf(
            PlusTenant("org-owner", "Oz Engine", "organization", "owner"),
            PlusTenant("shared-personal", "Shared Personal", "personal", "guest"),
            PlusTenant("personal", "自分のワークスペース", "personal", "owner", own = true),
            PlusTenant("org-admin", "Admin Org", "organization", "admin"),
            PlusTenant("org-member", "Member Org", "organization", "member"),
            PlusTenant("org-guest", "Guest Org", "organization", "guest"),
        )
        assertEquals(listOf("personal", "org-owner", "org-admin"), InitialHost.cloudTicketTenants(rows).map { it.tenantId })
    }

    @Test fun cloudErrorsMapPendingCapacityAndRetryAt() {
        val pending = InitialHost.cloudFromApi(403, JSONObject("""{"error":{"code":"cloud_hosts_pending"}}"""))
        assertEquals(true, pending.pending)
        assertEquals("hide", InitialHost.cloudAction(pending))

        val capacity = InitialHost.cloudFromApi(429, JSONObject("""{"state":"unknown","reason":"capacity"}"""))
        assertEquals("capacity", capacity.reason)
        assertEquals("fail", InitialHost.cloudAction(capacity))

        val runnerDown = InitialHost.cloudFromApi(503, JSONObject("""{"state":"unknown","reason":"runner_unavailable","retryAt":"2026-12-06T00:00:15Z"}"""))
        assertEquals("runner_unavailable", runnerDown.reason)
        assertEquals("2026-12-06T00:00:15Z", runnerDown.retryAt)
        assertEquals(PlusAdmission.ticketError(PlusApiError(401, "reauth_required")).code, "reauth-required")
        assertEquals(PlusAdmission.ticketError(PlusApiError(403, "reauth_required")).code, "reauth-required")
        assertEquals(true, PlusConfig.fromJson(JSONObject("""{"cloudPhoneTickets":true}""")).cloudPhoneTickets)
        assertEquals(false, PlusConfig.fromJson(JSONObject("{}")).cloudPhoneTickets)
        assertEquals(null, InitialHost.choose(listOf(saved("o")), emptyList(), skip = setOf("o")))

        val b64 = java.util.Base64.getUrlEncoder().withoutPadding()
        fun jwt(authTime: Long?) = "eyJhbGciOiJSUzI1NiJ9.${b64.encodeToString((if (authTime != null) """{"auth_time":$authTime}""" else "{}").toByteArray())}.sig"
        assertEquals(true, InitialHost.canWakeUnpaired(jwt(1000), nowSec = 1100))
        assertEquals(false, InitialHost.canWakeUnpaired(jwt(1000), nowSec = 1240))
        assertEquals(false, InitialHost.canWakeUnpaired(jwt(null), nowSec = 1100))
        assertEquals(false, InitialHost.canWakeUnpaired(null, nowSec = 1100))
        val rec = HostRecord.fromJson(HostRecord("h", "n", "", "https://r", "k", "d", 0, null, null, null, "plus", "u", null, "tenant-1").toJson())
        assertEquals("tenant-1", rec.cloudTenantId)
        assertEquals(false, rec.toPublicJson().has("cloudTenantId"))
    }
}
