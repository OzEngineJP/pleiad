// The profile image on the phone (the iOS port of plus/PlusAvatarTest.kt): the same rules as the desktop's
// core/plus/avatar.mjs and web/plus-avatar.mjs. Mostly the pure parts; the HTTP calls are covered on
// Android, except the account check on the token and the size cap on the download (a one-shot loopback server).
import Foundation
import XCTest
@testable import PleiadRemote

private final class OneShotHttpServer {
    private let listener: TcpListener
    private let writtenBody = BlockingQueue<Int>()

    init(body: Data, contentType: String = "application/octet-stream") throws {
        listener = try TcpListener(port: 0)
        let bytes = Bytes(body)
        spawn("avatar-test-http") { [listener, writtenBody] in
            var sent = 0
            do {
                let sock = try listener.accept()
                defer { sock.close() }
                let reader = SocketReader(sock)
                guard let req = try HttpHead.read(reader) else {
                    writtenBody.put(0)
                    return
                }
                // Read the request body (the token refresh POSTs a form) so closing does not reset the connection.
                if let n = Int(req.headers["content-length"] ?? ""), n > 0 { _ = try reader.readFully(n) }
                let head = "HTTP/1.1 200 OK\r\nContent-Type: \(contentType)\r\nContent-Length: \(bytes.count)\r\nConnection: close\r\n\r\n"
                try sock.write(Bytes(head.utf8))
                while sent < bytes.count {
                    let end = min(sent + 8192, bytes.count)
                    try sock.write(Bytes(bytes[sent..<end]))
                    sent = end
                }
            } catch {}
            writtenBody.put(sent)
        }
    }

    var url: String { "http://127.0.0.1:\(listener.port)" }
    func written() -> Int? { writtenBody.poll(5_000) }
    func close() { listener.close() }
}

private final class AvatarMemStore: PlusSession.SessionStore {
    var record: SessionRecord?
    func load() -> SessionRecord? { record }
    func save(_ r: SessionRecord) { record = r }
    func clear() { record = nil }
}

private func jwt(_ uid: String) -> String {
    let payload = Base64URL.encode(Bytes("{\"sub\":\"\(uid)\"}".utf8))
    return "eyJhbGciOiJSUzI1NiJ9.\(payload).sig"
}

private func avatarBundle(_ uid: String, expiresAtMs: Int64 = 1_000_000 + 3_600_000) -> TokenBundle {
    TokenBundle(idToken: jwt(uid), refreshToken: "refresh-\(uid)", expiresAtMs: expiresAtMs, uid: uid,
                email: "\(uid)@example.com", tokenProjectId: "test-project", apiKey: "test-api-key")
}

final class PlusAvatarTests: XCTestCase {
    private func webp(_ size: Int = 64) -> Data { Data("RIFF".utf8) + Data([0, 0, 0, 0]) + Data("WEBP".utf8) + Data(count: size - 12) }
    private func jpeg(_ size: Int = 64) -> Data { Data([0xff, 0xd8, 0xff]) + Data(count: size - 3) }
    private func png(_ size: Int = 64) -> Data { Data([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) + Data(count: size - 8) }

    func testAvatarVersionIsKnownOnlyWhenTheAccountSaysIt() throws {
        func read(_ text: String) throws -> (Bool, Int64?) {
            let r = PlusAvatar.versionOf(try JSON.parse(text))
            return (r.known, r.version)
        }
        XCTAssertTrue(try read(#"{"email":"a@example.com"}"#) == (false, nil))
        XCTAssertTrue(try read(#"{"avatarVersion":null}"#) == (true, nil))
        XCTAssertTrue(try read(#"{"avatarVersion":1733900000000}"#) == (true, 1733900000000))
        for bad in ["0", "-1", "1.5", "\"3\"", "true", "9007199254740992"] {
            XCTAssertTrue(try read(#"{"avatarVersion":"# + bad + "}") == (false, nil), bad)
        }
    }

    func testTheAccountCarriesTheImageFields() throws {
        let a = PlusAccount.from(try JSON.parse(#"{"email":"a@example.com","avatarVersion":5,"googlePhoto":true}"#))
        XCTAssertTrue(a.avatarKnown); XCTAssertEqual(5, a.avatarVersion); XCTAssertTrue(a.googlePhoto)
        let old = PlusAccount.from(try JSON.parse(#"{"email":"a@example.com"}"#))
        XCTAssertFalse(old.avatarKnown); XCTAssertNil(old.avatarVersion); XCTAssertFalse(old.googlePhoto)
    }

    func testOnlyWebpJpegAndPngUpTo100KBAreSent() {
        XCTAssertEqual("image/webp", PlusAvatar.type(webp()))
        XCTAssertEqual("image/jpeg", PlusAvatar.type(jpeg()))
        XCTAssertEqual("image/png", PlusAvatar.type(png()))
        XCTAssertNil(PlusAvatar.type(Data("GIF89a......".utf8)))
        XCTAssertNil(PlusAvatar.type(jpeg(11)))

        XCTAssertEqual(webp(), PlusAvatar.bytes(webp().base64EncodedString()))
        XCTAssertEqual(jpeg(PlusAvatar.MAX_BYTES), PlusAvatar.bytes(jpeg(PlusAvatar.MAX_BYTES).base64EncodedString()))
        XCTAssertNil(PlusAvatar.bytes(jpeg(PlusAvatar.MAX_BYTES + 1).base64EncodedString()))
        XCTAssertNil(PlusAvatar.bytes(Data("GIF89a......".utf8).base64EncodedString()))
        XCTAssertNil(PlusAvatar.bytes("data:image/webp;base64," + webp().base64EncodedString()))
        XCTAssertNil(PlusAvatar.bytes(""))
        XCTAssertNil(PlusAvatar.bytes(nil))
    }

    func testThePageGetsADataUrl() {
        XCTAssertEqual("data:image/jpeg;base64," + jpeg().base64EncodedString(), PlusAvatar.dataUrl(jpeg()))
        XCTAssertNil(PlusAvatar.dataUrl(Data("not an image".utf8)))
        XCTAssertNil(PlusAvatar.dataUrl(png(PlusAvatar.MAX_BYTES + 1)))
    }

    func testResultsAreAVersionOrAStatus() {
        XCTAssertEqual(.object(["avatarVersion": .int(7)]), PlusAvatar.result { 7 })
        XCTAssertEqual(.object(["avatarVersion": .null]), PlusAvatar.result { nil })
        XCTAssertEqual(.object(["status": .int(409)]), PlusAvatar.result { throw PlusApiError(409, "no_google_photo") })
        XCTAssertEqual(.object(["status": .int(0)]), PlusAvatar.result { throw URLError(.notConnectedToInternet) })
    }

    func testUidAndPath() {
        XCTAssertTrue(PlusAvatar.validUid("u_1-A"))
        XCTAssertFalse(PlusAvatar.validUid("../x"))
        XCTAssertFalse(PlusAvatar.validUid(""))
        XCTAssertFalse(PlusAvatar.validUid(nil))
        XCTAssertEqual("/v1/avatars/u1?v=5", PlusAvatar.path("u1", 5))
    }

    func testUidScopedTokenRejectsAnotherSignedInAccount() throws {
        let store = AvatarMemStore()
        let session = PlusSession(store: store, nowMs: { 1_000_000 })
        session.signIn(avatarBundle("u1"))
        let first = try session.idTokenForUid(nil, uid: "u1")
        XCTAssertEqual(jwt("u1"), first)

        session.signIn(avatarBundle("u2"))
        XCTAssertThrowsError(try session.idTokenForUid(nil, uid: "u1")) { error in
            XCTAssertEqual(403, (error as? PlusApiError)?.status)
            XCTAssertEqual("forbidden", (error as? PlusApiError)?.code)
        }
    }

    func testUidScopedTokenRejectsAnotherAccountAfterRefresh() throws {
        let body = Data("{\"id_token\":\"\(jwt("u2"))\",\"expires_in\":3600}".utf8)
        let server = try OneShotHttpServer(body: body, contentType: "application/json")
        defer { server.close() }
        let store = AvatarMemStore()
        let session = PlusSession(store: store, nowMs: { 1_000_000 })
        session.signIn(avatarBundle("u1", expiresAtMs: 1_000_000 + 4 * 60_000))
        XCTAssertThrowsError(try session.idTokenForUid(server.url, uid: "u1")) { error in
            XCTAssertEqual(403, (error as? PlusApiError)?.status)
            XCTAssertEqual("forbidden", (error as? PlusApiError)?.code)
        }
    }

    func testReadingTheImageStopsPastTheLimit() throws {
        let bodySize = 8 * 1024 * 1024
        let large = try OneShotHttpServer(body: Data(repeating: 0, count: bodySize))
        defer { large.close() }
        XCTAssertThrowsError(try PlusApi.getBytesAuthed(large.url, idToken: "id-1", clientTag: "ios/test", path: "", maxBytes: 4096)) { error in
            XCTAssertEqual(413, (error as? PlusApiError)?.status)
        }
        XCTAssertLessThan(large.written() ?? bodySize, bodySize)

        let small = try OneShotHttpServer(body: jpeg(4096))
        defer { small.close() }
        XCTAssertEqual(jpeg(4096), try PlusApi.getBytesAuthed(small.url, idToken: "id-1", clientTag: "ios/test", path: "", maxBytes: 4096))
    }
}
