// The display name on the phone (the iOS port of plus/PlusProfileTest.kt): the same rules as the desktop's
// core/plus/profile.mjs and web/plus-profile.mjs. The pure parts; the HTTP call is the same one as the image's.
import Foundation
import XCTest
@testable import PleiadRemote

final class PlusProfileTests: XCTestCase {
    func testValidTrimsAndCountsCodePoints() {
        XCTAssertEqual(PlusProfile.valid(.string("  Taro Example ")), "Taro Example")
        XCTAssertNil(PlusProfile.valid(.string("   ")))
        XCTAssertNil(PlusProfile.valid(nil))
        XCTAssertNil(PlusProfile.valid(.int(42)))
        XCTAssertEqual(PlusProfile.valid(.string(String(repeating: "😀", count: 40))), String(repeating: "😀", count: 40))
        XCTAssertNil(PlusProfile.valid(.string(String(repeating: "😀", count: 41))))
        XCTAssertNil(PlusProfile.valid(.string(String(repeating: "a", count: 41))))
    }

    func testAccountReadsNameAndEditable() {
        let account = PlusAccount.from(["email": .string("person@example.invalid"), "displayName": .string(" Hanako "), "displayNameEditable": .bool(true)])
        XCTAssertEqual(account.displayName, "Hanako")
        XCTAssertTrue(account.displayNameEditable)
        // an older Plus says neither
        let older = PlusAccount.from(["email": .string("person@example.invalid")])
        XCTAssertNil(older.displayName)
        XCTAssertFalse(older.displayNameEditable)
    }

    func testBodySendsNullForBlankAndRefusesTooLong() throws {
        XCTAssertEqual(try PlusProfile.body("  ")["displayName"], JSON.null)
        XCTAssertEqual(try PlusProfile.body(nil)["displayName"], JSON.null)
        XCTAssertEqual(try PlusProfile.body(" Taro ")["displayName"]?.string, "Taro")
        XCTAssertThrowsError(try PlusProfile.body(String(repeating: "a", count: 41))) { error in
            XCTAssertEqual((error as? PlusApiError)?.status, 400)
        }
    }

    func testResultGivesNameOrStatus() {
        XCTAssertEqual(PlusProfile.result { "Taro" }["displayName"]?.string, "Taro")
        XCTAssertEqual(PlusProfile.result { nil }["displayName"], JSON.null)
        XCTAssertEqual(PlusProfile.result { throw PlusApiError(400, "bad_request") }["status"]?.int, 400)
        XCTAssertEqual(PlusProfile.result { throw URLError(.notConnectedToInternet) }["status"]?.int, 0)
    }
}
