import Foundation

/// The host a phone boots into. A usable PC comes first; only when none is usable does the shell wake the cloud host.
public struct InitialTarget: Equatable {
    public var hostId: String
    public var via: String
}

/// The cloud host state the Plus api answers with, reduced to what booting needs.
public struct MobileCloudHost: Equatable {
    public var state: String
    public var reason: String?
    public var retryAt: String?
    public var relayHostId: String?
    public var relayHostKey: String?
    public var relayUrl: String?

    public init(state: String, reason: String? = nil, retryAt: String? = nil,
                relayHostId: String? = nil, relayHostKey: String? = nil, relayUrl: String? = nil) {
        self.state = state
        self.reason = reason
        self.retryAt = retryAt
        self.relayHostId = relayHostId
        self.relayHostKey = relayHostKey
        self.relayUrl = relayUrl
    }
}

public enum InitialHost {
    /// The first usable PC in the account ledger's order. Offline ledger PCs do not keep the cloud host asleep.
    public static func choose(_ saved: [HostRecord], _ listed: [PlusHost]) -> InitialTarget? {
        if let online = listed.first(where: { $0.online && !$0.publicKey.isEmpty }) {
            return InitialTarget(hostId: online.hostId, via: "plus")
        }
        if let own = saved.first(where: { $0.via == "own" && $0.revokedAt == nil }) {
            return InitialTarget(hostId: own.hostId, via: "own")
        }
        return nil
    }

    /// Mirrors core/plus/cloud-desktop.mjs: 404 means the row does not exist yet, so the first wake creates it.
    public static func cloudFromApi(status: Int, body: JSON?) -> MobileCloudHost {
        if let state = body?["state"]?.string, ["stopped", "starting", "stopping", "running", "unknown"].contains(state) {
            return MobileCloudHost(
                state: state,
                reason: body?["reason"]?.string.flatMap { $0.isEmpty ? nil : $0 },
                retryAt: body?["retryAt"]?.string.flatMap { $0.isEmpty ? nil : $0 },
                relayHostId: body?["relayHostId"]?.string.flatMap { $0.isEmpty ? nil : $0 },
                relayHostKey: body?["relayHostKey"]?.string.flatMap { $0.isEmpty ? nil : $0 },
                relayUrl: body?["relayUrl"]?.string.flatMap { $0.isEmpty ? nil : $0 }
            )
        }
        if status == 404 { return MobileCloudHost(state: "stopped") }
        return MobileCloudHost(state: "unknown", reason: body?["error"]?["code"]?.string ?? "unavailable")
    }

    /// open / wake / wait / fail. Unknown is never woken just to look at it.
    public static func cloudAction(_ cloud: MobileCloudHost, wakes: Int = 0) -> String {
        if cloud.state == "running" && cloud.reason == nil && !(cloud.relayHostId ?? "").isEmpty &&
           !(cloud.relayHostKey ?? "").isEmpty && !(cloud.relayUrl ?? "").isEmpty { return "open" }
        if cloud.state == "starting" || cloud.state == "stopping" { return "wait" }
        if cloud.state == "stopped" && cloud.reason == nil { return wakes < 2 ? "wake" : "fail" }
        return "fail"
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
}
