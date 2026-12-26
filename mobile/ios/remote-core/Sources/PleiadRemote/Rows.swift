import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

// The phone side of the rows stores (/v1/rows/*, relay/rows/contract.mjs): which stores a host window may read, and the
// HTTP calls to them. Credentials are added here and never go to the page. The Swift port of remote-core's Rows.kt.
public enum Rows {
    public static let eventsPath = "/v1/rows/events"
    private static let postPaths: Set<String> = ["/v1/rows/list", "/v1/rows/changes", "/v1/rows/read", "/v1/items/read", "/v1/items/write"]

    // relay/items/contract.mjs and client.mjs: UTF-8 bytes for the cap, UTF-16 units for upload time.
    static let writeBytes = 64 * 1024 * 1024
    static func timeoutMs(_ length: Int) -> Int { 30_000 + (length + 99) / 100 }

    public static func postPath(_ path: String?) -> Bool { path.map(postPaths.contains) == true }
    public static func eventsPath(_ path: String?) -> Bool { path == eventsPath }

    /// One rows store: the Plus account (uid set), or one own relay with the hosts this device is paired with there.
    public struct Store {
        public let key: String
        public let uid: String?
        let baseUrl: String
        let hosts: [HostCreds]

        public var plus: Bool { uid != nil }

        public func matches(_ target: String?) -> Bool {
            target == (uid.map { "plus:" + $0 } ?? "server:" + baseUrl)
        }

        public func url(_ path: String) throws -> String {
            guard plus else { return try Rows.httpUrl(relayUrl: baseUrl, path: path) }
            return (baseUrl.hasSuffix("/") ? String(baseUrl.dropLast()) : baseUrl) + path
        }

        /// plusToken is the ID token for the Plus store; an own relay takes the device tokens.
        public func headers(plusToken: String? = nil) -> [String: String] {
            if plus { return ["authorization": "Bearer \(plusToken ?? "")"] }
            return [
                "authorization": "Bearer \(hosts.map(\.token).joined(separator: ","))",
                "x-pleiad-host": hosts.map(\.hostId).joined(separator: ","),
                "x-pleiad-device": hosts.map(\.deviceId).joined(separator: ","),
            ]
        }
    }

    /// The stores a host window may read. The window's page comes from the host it is connected to, so the line is the
    /// same as for the account (HostViewController.accountState): a host connected via Plus with the signed-in account is
    /// the user's own PC and gets every store; any other host may be someone else's PC and gets only the own relay it is on.
    ///
    /// window is the record of the window's host on via; own the credentials of the via="own" records;
    /// uid the signed-in account and plusUsable whether Plus is on for it.
    public static func stores(window: HostRecord?, via: String, own: [HostCreds], plusApi: String, uid: String?,
                              plusUsable: Bool) -> [Store] {
        let mine = via == "plus" && uid != nil && window?.uid == uid
        var readable: [HostCreds] = []
        if mine { readable = own }
        else if via == "own", let window { readable = own.filter { $0.relayUrl == window.relayUrl } }
        var relayUrls: [String] = []
        for creds in readable where !relayUrls.contains(creds.relayUrl) { relayUrls.append(creds.relayUrl) }
        var stores = relayUrls.map { relayUrl -> Store in
            let hosts = readable.filter { $0.relayUrl == relayUrl }.sorted { $0.hostId < $1.hostId }
            return Store(key: key(["own", relayUrl] + hosts.map(\.hostId)), uid: nil, baseUrl: relayUrl, hosts: hosts)
        }
        if mine, plusUsable, let uid {
            stores.append(Store(key: key(["plus", plusApi, uid]), uid: uid, baseUrl: plusApi, hosts: []))
        }
        return stores
    }

    /// What the page holds instead of the address and the credentials: it only has to stay the same for the same store.
    private static func key(_ parts: [String]) -> String {
        Base64URL.encode(sha256(Bytes(parts.joined(separator: "\n").utf8)))
    }

    /// The rows endpoints are HTTP on the same relay origin as the device's WebSocket route.
    public static func httpUrl(relayUrl: String, path: String) throws -> String {
        let ws = try PairingCodec.relayWsUrl(relayUrl, path)
        if ws.hasPrefix("wss://") { return "https://" + ws.dropFirst("wss://".count) }
        if ws.hasPrefix("ws://") { return "http://" + ws.dropFirst("ws://".count) }
        throw PairError("relay-url", "invalid")
    }
}

/// Incremental SSE parser for the rows nudge stream. Only whether each complete event has data matters here.
public final class RowsEventParser {
    private var rest: [UInt8] = []
    public init() {}

    /// One entry per event the bytes completed: true for a data event, false for a comment (the keepalive).
    public func feed(_ data: Data) -> [Bool] {
        var events: [Bool] = []
        for byte in data where byte != UInt8(ascii: "\r") {
            guard byte == UInt8(ascii: "\n"), rest.last == UInt8(ascii: "\n") else {
                rest.append(byte)
                continue
            }
            let event = String(decoding: rest, as: UTF8.self)
            rest.removeAll()
            events.append(event.split(separator: "\n").contains(where: { $0.hasPrefix("data:") }))
        }
        return events
    }
}

/// Both delegates below refuse redirects, so the credentials go only to the address that was built above.
public enum RowsHttp {
    public struct Reply {
        public let status: Int
        public let body: String
        public init(status: Int, body: String) {
            self.status = status
            self.body = body
        }
    }

    private final class Collector: NSObject, URLSessionDataDelegate {
        let done = DispatchSemaphore(value: 0)
        private let lock = NSLock()
        private var body = Data()
        private var status = 0
        private var error: Error?

        func result() -> (Int, Data, Error?) {
            lock.lock(); defer { lock.unlock() }
            return (status, body, error)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }

        func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
            lock.lock(); defer { lock.unlock() }
            body.append(data)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            lock.lock()
            self.error = error
            status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
            lock.unlock()
            done.signal()
        }
    }

    /// POST and return the status and body even for a refusal (the page maps the status to the rows error code).
    /// Blocking: call it off the main thread.
    public static func post(_ url: String, headers: [String: String], body: String, timeout: TimeInterval = 35) throws -> Reply {
        let writing = url.hasSuffix("/v1/items/write")
        if writing && body.utf8.count > Rows.writeBytes { return Reply(status: 413, body: "{\"error\":\"TOO_LARGE\"}") }
        let timeout = writing ? Double(Rows.timeoutMs(body.utf16.count)) / 1000 : timeout
        var req = try request(url, headers: headers, timeout: timeout)
        req.httpMethod = "POST"
        req.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        req.httpBody = Data(body.utf8)
        let collector = Collector()
        let session = URLSession(configuration: .ephemeral, delegate: collector, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        let task = session.dataTask(with: req)
        task.resume()
        if collector.done.wait(timeout: .now() + timeout + 5) == .timedOut {
            session.invalidateAndCancel()
            throw URLError(.timedOut)
        }
        let (status, data, error) = collector.result()
        if let error { throw error }
        return Reply(status: status, body: String(decoding: data, as: UTF8.self))
    }

    static func request(_ url: String, headers: [String: String], timeout: TimeInterval) throws -> URLRequest {
        guard let u = URL(string: url) else { throw PlusApiError(0, "bad_url") }
        var req = URLRequest(url: u, timeoutInterval: timeout)
        for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
        return req
    }
}

/// One events stream. onOpen gets the HTTP status, onEvent is called once per event (true for a data event, false for a
/// keepalive), onClose once at the end (nil for an end or a cancel).
public final class RowsEventStream: NSObject, URLSessionDataDelegate {
    private var session: URLSession?
    private let onOpen: (Int) -> Void
    private let onEvent: (Bool) -> Void
    private let onClose: (Error?) -> Void
    private let parser = RowsEventParser()
    private var cancelled = false
    private let lock = NSLock()

    public init(url: String, headers: [String: String], onOpen: @escaping (Int) -> Void, onEvent: @escaping (Bool) -> Void,
                onClose: @escaping (Error?) -> Void) throws {
        self.onOpen = onOpen
        self.onEvent = onEvent
        self.onClose = onClose
        // The store sends a comment line every 25 seconds; a stream that stays silent this long is dead.
        var req = try RowsHttp.request(url, headers: headers, timeout: 75)
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        super.init()
        let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
        self.session = session
        session.dataTask(with: req).resume()
    }

    public func cancel() {
        lock.lock(); cancelled = true; lock.unlock()
        session?.invalidateAndCancel()
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                           newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                           completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        onOpen(status)
        completionHandler((200...299).contains(status) ? .allow : .cancel)
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        parser.feed(data).forEach(onEvent)
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        lock.lock(); let ours = cancelled; lock.unlock()
        session.finishTasksAndInvalidate()   // the session holds its delegate until it is invalidated
        onClose(ours ? nil : error)
    }
}
