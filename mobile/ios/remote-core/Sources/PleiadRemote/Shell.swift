// 殻とページの間の値・失敗コード・スクリプト。OS に依存せず試験できる部分。
import Foundation
public struct VaultError: Error, CustomStringConvertible {
    public let description: String
    public init(_ description: String) { self.description = description }
}

public enum ShellBridge {
    public static func hostEntry(_ h: HostRecord, _ st: LinkStatus?) -> JSON {
        var o = h.publicJson
        o.set("state", .string(st?.state ?? (h.revokedAt != nil ? "revoked" : "closed")))
        o.set("open", .bool(st != nil))
        return o
    }
    public static func offer(_ payload: String?, known: (String) throws -> Bool) throws -> JSON {
        let o = try PairingCodec.parse(payload)
        return ["hostId": .string(o.hostId), "hostName": .string(PairingCodec.cleanLabel(o.hostName)), "relayUrl": .string(o.relayUrl),
                "known": .bool(try known(o.hostId))]
    }
    public static func statusEvent(_ hostId: String, _ s: LinkStatus) -> JSON { s.json.with("hostId", .string(hostId)) }
    public static func reply(id: Int, result: JSON) -> JSON {
        ["id": .int(Int64(id)), "kind": .string("reply"), "result": result]
    }
    public static func failure(_ e: Error) -> (code: String, message: String, data: JSON?) {
        if let p = e as? PairError {
            return (p.code, p.description, ["detail": .string(p.detail), "closeCode": p.closeCode.map { .int(Int64($0)) } ?? .null])
        }
        if let v = e as? VaultError { return ("storage", v.description, nil) }
        let text = String(describing: e)
        return (text == "unknown-host" ? "unknown-host" : "internal", text, nil)
    }
    public static func foundation(_ j: JSON) -> Any {
        switch j {
        case .null: return NSNull()
        case .bool(let b): return b
        case .int(let i): return i
        case .double(let d): return d
        case .string(let s): return s
        case .array(let a): return a.map(foundation)
        case .object(let o): return o.mapValues(foundation)
        }
    }

    public static func foundationObject(_ j: JSON) -> [String: Any] { (foundation(j) as? [String: Any]) ?? [:] }
    public static func color(_ s: String?) -> (r: UInt8, g: UInt8, b: UInt8)? {
        guard let s, s.utf8.count == 7, s.hasPrefix("#") else { return nil }
        let digits = s.dropFirst()
        guard digits.allSatisfy({ $0.isHexDigit && $0.isASCII }), let v = UInt32(digits, radix: 16) else { return nil }
        return (UInt8(v >> 16 & 0xff), UInt8(v >> 8 & 0xff), UInt8(v & 0xff))
    }
    public static func isPairLink(scheme: String?, host: String?) -> Bool {
        scheme?.lowercased() == "pleiad" && host?.lowercased() == "pair"
    }
    public static func isAuthLink(scheme: String?, host: String?) -> Bool {
        scheme?.lowercased() == "pleiad" && host?.lowercased() == "auth"
    }
    public static func hostScript(template: String, info: JSON, origin: String, receiver: String) -> String {
        template
            .replacingOccurrences(of: "__PLEIAD_ORIGIN__", with: JSON.string(origin).serialized)
            .replacingOccurrences(of: "__PLEIAD_RECEIVER__", with: JSON.string(receiver).serialized)
            .replacingOccurrences(of: "__PLEIAD_INFO__", with: info.serialized)
    }
    public static func deliver(receiver: String, message: JSON) -> String {
        let name = JSON.string(receiver).serialized
        return "(() => { const f = window[\(name)]; if (typeof f === 'function') f(\(JSON.string(message.serialized).serialized)); })()"
    }

    /// 読み直しの前にページから読み出した、最後に開いていた会話。
    public struct HostOpenTarget: Equatable {
        public let sessionId: String
        public let hostId: String?
        public init(sessionId: String, hostId: String? = nil) {
            self.sessionId = sessionId
            self.hostId = hostId
        }
    }

    /// 中継のポートが変わるときの URL。会話は既存の ?open=/host を使い、なければページの #pleiad/… を引き継ぐ。
    public static func hostPageUrl(_ base: String, current: URL?, open: HostOpenTarget? = nil) -> URL? {
        guard var c = URLComponents(string: base) else { return nil }
        if let open, !open.sessionId.isEmpty {
            var query = c.queryItems ?? []
            query.append(URLQueryItem(name: "open", value: open.sessionId))
            if let host = open.hostId, !host.isEmpty, host != "local" {
                query.append(URLQueryItem(name: "host", value: host))
            }
            c.queryItems = query
            return c.url
        }
        guard let current, let fragment = URLComponents(url: current, resolvingAgainstBaseURL: false)?.percentEncodedFragment,
              fragment.hasPrefix("pleiad/") else { return c.url }
        c.percentEncodedFragment = fragment
        return c.url
    }

    /// ページの localStorage を読む小さな JS が返す、pleiad-view / pleiad-current の生の値を読む。
    /// ページの readAddress と同じく、読める pleiad-view が会話でなければ open は出さず、pleiad-current は予備に留める。
    public static func savedOpenTarget(_ text: String?) -> HostOpenTarget? {
        guard let text, let data = text.data(using: .utf8),
              let outer = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        if let viewText = outer["view"] as? String, !viewText.isEmpty, let viewData = viewText.data(using: .utf8),
           let view = try? JSONSerialization.jsonObject(with: viewData) as? [String: Any] {
            let hasPlace = ["sessionId", "channelId", "botId", "routineId"].contains { key in
                if let value = view[key] as? String, !value.isEmpty { return true }
                return false
            }
            if hasPlace {
                guard let session = view["sessionId"] as? String, !session.isEmpty else { return nil }
                var host: String? = nil
                if let h = view["hostId"] as? String, !h.isEmpty { host = h }
                return HostOpenTarget(sessionId: session, hostId: host)
            }
        }
        guard let current = outer["current"] as? String, !current.isEmpty else { return nil }
        return HostOpenTarget(sessionId: current)
    }
}
