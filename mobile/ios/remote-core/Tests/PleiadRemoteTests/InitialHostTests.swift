import XCTest
@testable import PleiadRemote

final class InitialHostTests: XCTestCase {
    private func host(_ id: String, online: Bool = true) -> PlusHost {
        PlusHost(hostId: id, publicKey: "key-\(id)", name: "pc-\(id)", platform: "mac", online: online, lastSeenAt: nil, createdAt: nil)
    }

    func testFirstOnlinePlusPcWins() {
        XCTAssertEqual(InitialHost.choose([], [host("a", online: false), host("b")]), InitialTarget(hostId: "b", via: "plus"))
    }

    func testCloudStates() {
        XCTAssertEqual(InitialHost.cloudFromApi(status: 404, body: nil).state, "stopped")
        let running: JSON = ["state": "running", "relayHostId": "h", "relayHostKey": "k", "relayUrl": "https://relay.example"]
        let cloud = InitialHost.cloudFromApi(status: 200, body: running)
        XCTAssertEqual(InitialHost.cloudAction(cloud), "open")
        var denied = cloud
        denied.reason = "denied"
        XCTAssertEqual(InitialHost.cloudAction(denied), "fail")
        var incomplete = cloud
        incomplete.relayHostKey = nil
        XCTAssertEqual(InitialHost.cloudAction(incomplete), "fail")
        XCTAssertEqual(InitialHost.cloudAction(MobileCloudHost(state: "stopped")), "cloud-stopped")
        XCTAssertEqual(InitialHost.cloudAction(MobileCloudHost(state: "stopped"), wake: true), "wake")
        XCTAssertEqual(InitialHost.cloudAction(MobileCloudHost(state: "stopped"), wakes: 2, wake: true), "fail")
        XCTAssertEqual(InitialHost.cloudAction(MobileCloudHost(state: "starting")), "wait")
    }

    func testCloudRowsAreConnectableOnlyWhenOpenableAndCarryNoRelay() {
        let tenant = PlusTenant(tenantId: "t", name: "T", kind: "personal", role: "owner", own: true)
        let running = InitialHost.cloudFromApi(status: 200, body: ["state": "running", "relayHostId": "h", "relayHostKey": "k", "relayUrl": "https://relay.example"])
        let row = InitialHost.cloudRow(tenant, running)
        XCTAssertEqual(row["canConnect"] as? Bool, true)
        XCTAssertNil(row["relayHostId"])
        XCTAssertNil(row["relayHostKey"])
        XCTAssertNil(row["relayUrl"])
        var denied = running
        denied.reason = "denied"
        XCTAssertEqual(InitialHost.cloudRow(tenant, denied)["canConnect"] as? Bool, false)
        var noId = running
        noId.relayHostId = nil
        XCTAssertEqual(InitialHost.cloudRow(tenant, noId)["canConnect"] as? Bool, false)
        var noKey = running
        noKey.relayHostKey = nil
        XCTAssertEqual(InitialHost.cloudRow(tenant, noKey)["canConnect"] as? Bool, false)
        var noUrl = running
        noUrl.relayUrl = nil
        XCTAssertEqual(InitialHost.cloudRow(tenant, noUrl)["canConnect"] as? Bool, false)
        XCTAssertEqual(InitialHost.cloudRow(tenant, MobileCloudHost(state: "stopped"))["canConnect"] as? Bool, false)
        XCTAssertTrue(row["reason"] is NSNull)
        XCTAssertEqual(InitialHost.cloudRow(tenant, MobileCloudHost(state: "unknown", reason: "capacity"))["reason"] as? String, "capacity")
    }

    func testOrganizationCloudRowsAreOnlyTicketedRolesAndPersonalComesFirst() {
        let rows = [
            PlusTenant(tenantId: "org-owner", name: "Oz Engine", kind: "organization", role: "owner"),
            PlusTenant(tenantId: "shared-personal", name: "Shared Personal", kind: "personal", role: "guest"),
            PlusTenant(tenantId: "personal", name: "自分のワークスペース", kind: "personal", role: "owner", own: true),
            PlusTenant(tenantId: "org-admin", name: "Admin Org", kind: "organization", role: "admin"),
            PlusTenant(tenantId: "org-member", name: "Member Org", kind: "organization", role: "member"),
            PlusTenant(tenantId: "org-guest", name: "Guest Org", kind: "organization", role: "guest"),
        ]
        XCTAssertEqual(InitialHost.cloudTicketTenants(rows).map { $0.tenantId }, ["personal", "org-owner", "org-admin"])
    }

    func testCloudErrorsAndPhoneConfig() {
        let pending = InitialHost.cloudFromApi(status: 403, body: ["error": ["code": "cloud_hosts_pending"]])
        XCTAssertTrue(pending.pending)
        XCTAssertEqual(InitialHost.cloudAction(pending), "hide")

        let capacity = InitialHost.cloudFromApi(status: 429, body: ["state": "unknown", "reason": "capacity"])
        XCTAssertEqual(capacity.reason, "capacity")
        XCTAssertEqual(InitialHost.cloudAction(capacity), "fail")

        let runnerDown = InitialHost.cloudFromApi(status: 503, body: ["state": "unknown", "reason": "runner_unavailable", "retryAt": "2026-12-06T00:00:15Z"])
        XCTAssertEqual(runnerDown.reason, "runner_unavailable")
        XCTAssertEqual(runnerDown.retryAt, "2026-12-06T00:00:15Z")

        XCTAssertEqual(PlusAdmission.ticketError(PlusApiError(401, "reauth_required")).code, "reauth-required")
        XCTAssertEqual(PlusAdmission.ticketError(PlusApiError(403, "reauth_required")).code, "reauth-required")
        XCTAssertTrue(PlusConfig.from(["cloudPhoneTickets": true]).cloudPhoneTickets)
        XCTAssertFalse(PlusConfig.from([:]).cloudPhoneTickets)

        func jwt(_ authTime: Int64?) -> String {
            let body = authTime.map { "{\"auth_time\":\($0)}" } ?? "{}"
            return "eyJhbGciOiJSUzI1NiJ9.\(Base64URL.encode(Bytes(body.utf8))).sig"
        }
        XCTAssertTrue(InitialHost.canWakeUnpaired(jwt(1000), nowSec: 1100))
        XCTAssertFalse(InitialHost.canWakeUnpaired(jwt(1000), nowSec: 1240))
        XCTAssertFalse(InitialHost.canWakeUnpaired(jwt(nil), nowSec: 1100))
        XCTAssertFalse(InitialHost.canWakeUnpaired(nil, nowSec: 1100))
        let r = HostRecord(hostId: "aaaaaaaaaaaaaaaaaaaaaaaaaa", hostName: "n", label: "", relayUrl: "https://r",
                           hostPublicKey: "k", deviceId: "d", port: 0, pairedAt: nil, lastConnectedAt: nil,
                           revokedAt: nil, via: "plus", uid: "u", cloudTenantId: "tenant-1")
        XCTAssertEqual(try HostRecord.from(r.json).cloudTenantId, "tenant-1")
        XCTAssertNil(r.publicJson["cloudTenantId"])
    }
}
