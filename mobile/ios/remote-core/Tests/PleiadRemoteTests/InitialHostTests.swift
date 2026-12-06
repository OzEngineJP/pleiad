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
        XCTAssertEqual(InitialHost.cloudAction(InitialHost.cloudFromApi(status: 200, body: running)), "open")
        XCTAssertEqual(InitialHost.cloudAction(MobileCloudHost(state: "stopped")), "wake")
        XCTAssertEqual(InitialHost.cloudAction(MobileCloudHost(state: "stopped"), wakes: 2), "fail")
        XCTAssertEqual(InitialHost.cloudAction(MobileCloudHost(state: "starting")), "wait")
    }
}
