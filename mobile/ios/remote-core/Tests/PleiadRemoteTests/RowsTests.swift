// The rows stores of a host window (Rows.swift, the iOS port of RowsTest.kt): which stores each window gets, what is
// sent to them, and the HTTP calls. The same calls against the real relay are in InteropTests.
import Foundation
import XCTest
@testable import PleiadRemote

/// A loopback HTTP server that answers by path and remembers what was asked.
private final class RowsServer {
    private let listener: TcpListener
    let seen = BlockingQueue<String>()   // "<method> <path> <authorization>"

    init() throws {
        listener = try TcpListener(port: 0)
        let base = "http://127.0.0.1:\(listener.port)"
        spawn("rows-test-http") { [listener, seen] in
            while let sock = try? listener.accept() {
                spawn("rows-test-conn") {
                    defer { sock.close() }
                    do {
                        let reader = SocketReader(sock)
                        guard let req = try HttpHead.read(reader) else { return }
                        if let n = Int(req.headers["content-length"] ?? ""), n > 0 { _ = try reader.readFully(n) }
                        let path = req.startLine[1]
                        seen.put("\(req.startLine[0]) \(path) \(req.headers["authorization"] ?? "")")
                        func answer(_ head: String, _ body: String = "") throws {
                            try sock.write(Bytes("HTTP/1.1 \(head)\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)".utf8))
                        }
                        switch path {
                        case "/refused": try answer("401 Unauthorized", "{\"error\":\"UNAUTHORIZED\"}")
                        case "/moved": try answer("302 Found\r\nLocation: \(base)/elsewhere")
                        case "/events", "/quiet":
                            try sock.write(Bytes("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n: \n\ndata: {}\n\n".utf8))
                            if path == "/quiet" { _ = try reader.readByte() }   // until the client goes
                        default: try answer("200 OK", "{}")
                        }
                    } catch {}
                }
            }
        }
    }

    var url: String { "http://127.0.0.1:\(listener.port)" }
    func close() { listener.close() }
}

/// Counts the reads of the secrets.
private final class CountingVault: SecretVault {
    let protected = false
    var loads = 0
    private var data: Bytes?
    func load() throws -> Bytes? { loads += 1; return data }
    func save(_ data: Bytes) throws { self.data = data }
}

final class RowsTests: XCTestCase {
    private let hostA = String(repeating: "a", count: 26)
    private let hostB = String(repeating: "b", count: 26)
    private let hostC = String(repeating: "c", count: 26)
    private let plusApi = "https://api.example/"

    private func creds(_ hostId: String, _ relayUrl: String) -> HostCreds {
        HostCreds(hostId: hostId, hostPublicKey: Bytes(repeating: 0, count: 32), relayUrl: relayUrl,
                  deviceId: "d-\(hostId.prefix(1))", token: "token-\(hostId.prefix(1))", hostName: "pc")
    }

    private func window(_ hostId: String, _ relayUrl: String, _ via: String, _ uid: String? = nil) -> HostRecord {
        HostRecord(hostId: hostId, hostName: "pc", label: "", relayUrl: relayUrl, hostPublicKey: "", deviceId: "d", port: 0,
                   pairedAt: nil, lastConnectedAt: nil, revokedAt: nil, via: via, uid: uid)
    }

    private var own: [HostCreds] {
        [creds(hostB, "https://relay.one"), creds(hostA, "https://relay.one"), creds(hostC, "wss://relay.two")]
    }

    private func stores(_ window: HostRecord?, _ via: String, uid: String? = "user-1", plusUsable: Bool = true) -> [Rows.Store] {
        Rows.stores(window: window, via: via, own: own, plusApi: plusApi, uid: uid, plusUsable: plusUsable)
    }

    func testAPlusWindowOfTheSignedInAccountGetsEveryStore() throws {
        let all = stores(window(hostA, "https://relay.plus", "plus", "user-1"), "plus")
        XCTAssertEqual([false, false, true], all.map { $0.matches("plus:user-1") })
        XCTAssertEqual([false, true, false], all.map { $0.matches("server:wss://relay.two") })
        XCTAssertFalse(all.contains { $0.matches("plus:user-2") || $0.matches(nil) })
        XCTAssertEqual([false, false, true], all.map(\.plus))
        XCTAssertEqual("user-1", all.last?.uid)
        XCTAssertEqual("https://api.example/v1/rows/list", try all.last?.url("/v1/rows/list"))
        XCTAssertEqual(["authorization": "Bearer id-token"], all.last?.headers(plusToken: "id-token"))
        XCTAssertEqual("https://relay.one/v1/rows/list", try all[0].url("/v1/rows/list"))
        XCTAssertEqual("https://relay.two/v1/rows/events", try all[1].url("/v1/rows/events"))
        XCTAssertEqual(["authorization": "Bearer token-a,token-b", "x-pleiad-host": "\(hostA),\(hostB)", "x-pleiad-device": "d-a,d-b"],
                       all[0].headers())
        XCTAssertEqual(2, stores(window(hostA, "r", "plus", "user-1"), "plus", plusUsable: false).count, "Plus off: the own relays stay")
    }

    func testAnOwnRelayWindowGetsOnlyTheRelayItIsOn() {
        let got = stores(window(hostC, "wss://relay.two", "own"), "own")
        XCTAssertEqual(1, got.count)
        XCTAssertEqual(false, got.first?.plus)
        XCTAssertEqual("Bearer token-c", got.first?.headers()["authorization"])
    }

    func testOtherWindowsGetNothing() {
        XCTAssertTrue(stores(window(hostA, "r", "plus", "user-2"), "plus").isEmpty, "a Plus record of another account")
        XCTAssertTrue(stores(window(hostA, "r", "plus", "user-1"), "plus", uid: nil).isEmpty, "signed out")
        XCTAssertTrue(stores(nil, "own").isEmpty, "no record")
        XCTAssertTrue(stores(nil, "plus").isEmpty, "no record on Plus")
    }

    func testTheKeyStaysTheSameAndTellsNothing() {
        let w = window(hostA, "r", "plus", "user-1")
        let keys = stores(w, "plus").map(\.key)
        XCTAssertEqual(keys, stores(w, "plus").map(\.key))
        XCTAssertEqual(3, Set(keys).count)
        XCTAssertTrue(keys.allSatisfy { $0.count == 43 && $0.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" } })
        let other = Rows.stores(window: window(hostA, "r", "plus", "user-2"), via: "plus", own: own, plusApi: plusApi, uid: "user-2", plusUsable: true)
        XCTAssertNotEqual(keys.last, other.last?.key, "another account has another key")
    }

    func testRecordsAndOwnCredentialsComeFromOneReadOfTheSecrets() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("rows-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: dir) }
        let vault = CountingVault()
        let store = try DeviceStore(dir: dir, vault: vault)
        try store.saveHost(creds(hostA, "https://relay.one"))
        try store.saveHost(creds(hostA, "https://relay.plus"), via: "plus", uid: "user-1")
        vault.loads = 0
        let read = try store.hostsWithCredentials(via: "own")
        XCTAssertEqual(1, vault.loads)
        XCTAssertEqual(["own", "plus"], read.hosts.map(\.via).sorted())
        XCTAssertEqual(["token-a"], read.creds.map(\.token))
        XCTAssertEqual("https://relay.one", read.creds.first?.relayUrl)
        try store.saveHost(creds(hostB, "https://relay.one"))
        vault.loads = 0
        let updated = try store.hostsWithCredentials(via: "own")
        XCTAssertEqual(["token-a", "token-b"], updated.creds.map(\.token).sorted())
        XCTAssertEqual(1, vault.loads)
    }

    func testOnlyTheRowsPathsPass() {
        XCTAssertTrue(["/v1/rows/list", "/v1/rows/changes", "/v1/rows/read", "/v1/items/read", "/v1/items/write"].allSatisfy { Rows.postPath($0) })
        for path in [nil, "", "/v1/items/put", "/v1/items/remove", "/v1/items/write?x", "/v1/items/read/../write", "/v1/rows/put", "/v1/rows/remove", "/v1/rows/events", "/v1/rows/list/../put", "/v1/hosts"] as [String?] {
            XCTAssertFalse(Rows.postPath(path), path ?? "nil")
        }
        XCTAssertEqual(30_002, Rows.timeoutMs(101))
        XCTAssertEqual(701_089, Rows.timeoutMs(Rows.writeBytes))
        XCTAssertFalse(Rows.eventsPath("/v1/items/events"))
        XCTAssertTrue(Rows.eventsPath("/v1/rows/events"))
        XCTAssertFalse(Rows.eventsPath("/v1/rows/list"))
    }

    func testEachEventIsToldOnceWhereverTheBytesAreCut() {
        let parser = RowsEventParser()
        XCTAssertEqual([false], parser.feed(Data(": keepalive\n\nda".utf8)))
        XCTAssertEqual([], parser.feed(Data("ta: {}\r\n".utf8)))
        XCTAssertEqual([true, true], parser.feed(Data("\r\ndata: {}\n\n".utf8)))
    }

    // ── HTTP ──

    private let auth = ["authorization": "Bearer secret"]

    func testARefusalComesBackWithItsStatus() throws {
        let server = try RowsServer()
        defer { server.close() }
        let reply = try RowsHttp.post("\(server.url)/refused", headers: auth, body: "{}")
        XCTAssertEqual(401, reply.status)
        XCTAssertEqual("{\"error\":\"UNAUTHORIZED\"}", reply.body)
        XCTAssertEqual("POST /refused Bearer secret", server.seen.poll(5_000))
    }

    func testARedirectIsNotFollowed() throws {
        let server = try RowsServer()
        defer { server.close() }
        XCTAssertEqual(302, try RowsHttp.post("\(server.url)/moved", headers: auth, body: "{}").status)
        _ = server.seen.poll(5_000)
        XCTAssertNil(server.seen.poll(300), "the credentials went nowhere else")
    }

    private func listen(_ url: String) throws -> (BlockingQueue<String>, RowsEventStream) {
        let got = BlockingQueue<String>()
        let stream = try RowsEventStream(url: url, headers: auth, onOpen: { got.put("open \($0)") }, onEvent: { got.put($0 ? "data" : "alive") },
                                         onClose: { got.put($0 == nil ? "end" : "error") })
        return (got, stream)
    }

    func testAStreamTellsOpenEachEventAndItsEnd() throws {
        let server = try RowsServer()
        defer { server.close() }
        let (got, stream) = try listen("\(server.url)/events")
        defer { stream.cancel() }
        XCTAssertEqual(["open 200", "alive", "data", "end"], [got.poll(10_000), got.poll(10_000), got.poll(10_000), got.poll(10_000)])
    }

    func testCancellingAStreamEndsIt() throws {
        let server = try RowsServer()
        defer { server.close() }
        let (got, stream) = try listen("\(server.url)/quiet")
        XCTAssertEqual(["open 200", "alive", "data"], [got.poll(10_000), got.poll(10_000), got.poll(10_000)])
        stream.cancel()
        XCTAssertEqual("end", got.poll(10_000))
    }
}
