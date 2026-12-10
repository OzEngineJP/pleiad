// The profile image on the phone (the iOS port of plus/PlusAvatarTest.kt): the same rules as the desktop's
// core/plus/avatar.mjs and web/plus-avatar.mjs. Only the pure parts; the HTTP calls are covered on Android.
import Foundation
import XCTest
@testable import PleiadRemote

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
}
