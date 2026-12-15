import Foundation

/// The host a phone boots into. A usable PC comes first; a stopped cloud host is only woken by the person's retry.
public struct InitialTarget: Equatable {
    public var hostId: String
    public var via: String
}

/// A workspace in Plus's /v1/tenants answer, reduced to what the phone's cloud rows need.
public struct PlusTenant: Equatable {
    public var tenantId: String
    public var name: String
    public var kind: String
    public var role: String
    /// Plus marks only the caller's own personal workspace (a guest's row of someone else's personal workspace is kind=personal too).
    public var own: Bool

    public init(tenantId: String, name: String, kind: String, role: String, own: Bool = false) {
        self.tenantId = tenantId
        self.name = name
        self.kind = kind
        self.role = role
        self.own = own
    }
}

/// The cloud host state the Plus api answers with, reduced to what booting needs.
public struct MobileCloudHost: Equatable {
    public var state: String
    public var reason: String?
    public var retryAt: String?
    public var relayHostId: String?
    public var relayHostKey: String?
    public var relayUrl: String?
    public var pending: Bool

    public init(state: String, reason: String? = nil, retryAt: String? = nil,
                relayHostId: String? = nil, relayHostKey: String? = nil, relayUrl: String? = nil,
                pending: Bool = false) {
        self.state = state
        self.reason = reason
        self.retryAt = retryAt
        self.relayHostId = relayHostId
        self.relayHostKey = relayHostKey
        self.relayUrl = relayUrl
        self.pending = pending
    }
}

public enum InitialHost {
    /// Workspaces whose cloud host a phone may ask a ticket for. Plus refuses an organization's member/guest
    /// (cloud_host_role), so listing them as openable would wake a host the phone cannot enter.
    public static func cloudTicketTenants(_ rows: [PlusTenant]) -> [PlusTenant] {
        let usable = rows.filter { row in
            !row.tenantId.isEmpty && (row.own || (row.kind == "organization" && (row.role == "owner" || row.role == "admin")))
        }
        return usable.filter { $0.own } + usable.filter { !$0.own }
    }

    /// The first usable PC in the account ledger's order. Offline ledger PCs do not keep the cloud host asleep.
    public static func choose(_ saved: [HostRecord], _ listed: [PlusHost], skip: Set<String> = []) -> InitialTarget? {
        if let online = listed.first(where: { $0.online && !$0.publicKey.isEmpty && !skip.contains($0.hostId) }) {
            return InitialTarget(hostId: online.hostId, via: "plus")
        }
        if let own = saved.first(where: { $0.via == "own" && $0.revokedAt == nil && !skip.contains($0.hostId) }) {
            return InitialTarget(hostId: own.hostId, via: "own")
        }
        return nil
    }

    /// Mirrors core/plus/cloud-desktop.mjs: 404 means the row does not exist yet; 403 cloud_hosts_pending means hidden/no-host.
    public static func cloudFromApi(status: Int, body: JSON?) -> MobileCloudHost {
        let reason = body?["reason"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        let errCode = body?["error"]?["code"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        let retryAt = body?["retryAt"]?.string.flatMap { $0.isEmpty ? nil : $0 }
        let isPending = (status == 403 && (errCode == "cloud_hosts_pending" || reason == "cloud_hosts_pending")) ||
            errCode == "cloud_hosts_pending" || reason == "cloud_hosts_pending"
        if isPending { return MobileCloudHost(state: "unknown", reason: "cloud_hosts_pending", pending: true) }
        if let state = body?["state"]?.string, ["stopped", "starting", "stopping", "running", "unknown"].contains(state) {
            return MobileCloudHost(
                state: state,
                reason: reason,
                retryAt: retryAt,
                relayHostId: body?["relayHostId"]?.string.flatMap { $0.isEmpty ? nil : $0 },
                relayHostKey: body?["relayHostKey"]?.string.flatMap { $0.isEmpty ? nil : $0 },
                relayUrl: body?["relayUrl"]?.string.flatMap { $0.isEmpty ? nil : $0 }
            )
        }
        if status == 404 || errCode == "not_found" { return MobileCloudHost(state: "stopped") }
        return MobileCloudHost(state: "unknown", reason: reason ?? errCode ?? "unavailable", retryAt: retryAt)
    }

    /// open / cloud-stopped / wake / wait / hide / fail. Unknown is never woken just to look at it.
    public static func cloudAction(_ cloud: MobileCloudHost, wakes: Int = 0, wake: Bool = false) -> String {
        if cloud.pending { return "hide" }
        if cloud.state == "running" && cloud.reason == nil && !(cloud.relayHostId ?? "").isEmpty &&
           !(cloud.relayHostKey ?? "").isEmpty && !(cloud.relayUrl ?? "").isEmpty { return "open" }
        if cloud.state == "starting" || cloud.state == "stopping" { return "wait" }
        if cloud.state == "stopped" && cloud.reason == nil {
            if !wake { return "cloud-stopped" }
            return wakes < 2 ? "wake" : "fail"
        }
        return "fail"
    }

    /// One row of the phone's cloud list. canConnect is the same decision boot makes, so a row is
    /// only marked online when tapping it can open the host. Relay credentials stay out of the list.
    public static func cloudRow(_ tenant: PlusTenant, _ cloud: MobileCloudHost) -> [String: Any] {
        [
            "tenantId": tenant.tenantId,
            "tenantName": tenant.name,
            "kind": tenant.kind,
            "role": tenant.role,
            "state": cloud.state,
            "canConnect": cloudAction(cloud) == "open",
            "reason": cloud.reason.map { $0 as Any } ?? NSNull(),
            "retryAt": cloud.retryAt.map { $0 as Any } ?? NSNull(),
        ]
    }

    /// The next inspect delay in milliseconds, bounded like the desktop's cloud opening loop.
    public static func cloudDelayMs(_ retryAt: String?, now: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) -> Int64 {
        guard let retryAt else { return 1500 }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let at = f.date(from: retryAt) ?? ISO8601DateFormatter().date(from: retryAt) else { return 1500 }
        let wait = Int64(at.timeIntervalSince1970 * 1000) - now
        return min(10_000, max(1000, wait))
    }

    /// Extracts `auth_time` (epoch seconds) from a Firebase ID token JWT payload without verifying signatures.
    public static func jwtAuthTime(_ token: String?) -> Int64? {
        guard let token else { return nil }
        let parts = token.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3, !parts[1].isEmpty,
              let payload = Base64URL.decode(String(parts[1])),
              let json = try? JSON.parse(payload) else { return nil }
        return json["auth_time"]?.int
    }

    /// True when the ID token's login (`auth_time`) has enough headroom before Plus's 300 s recent-login window
    /// that waking and waiting for an unpaired sleeping cloud host can finish in time to take cloud-ticket.
    public static func canWakeUnpaired(_ idToken: String?, nowSec: Int64 = Int64(Date().timeIntervalSince1970), maxAgeSec: Int64 = 180) -> Bool {
        guard let authTime = jwtAuthTime(idToken) else { return false }
        return authTime <= nowSec + 60 && nowSec - authTime <= maxAgeSec
    }
}
