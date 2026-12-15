// 同梱の一覧用の API。Android と同じメソッド・応答・イベントを返す（通知の 4 メソッドを含む）。
import Foundation
import Capacitor
import PleiadRemote
@objc(PleiadRemotePlugin)
final class PleiadRemotePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PleiadRemotePlugin"
    let jsName = "PleiadRemote"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "info", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "parse", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pair", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "admit", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelPair", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "boot", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clouds", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openCloud", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "rename", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takePairLink", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeOpenPair", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "restoreLastHost", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "notifyState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "notifyUpdate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "notifyEnable", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "notifyOpenSystemSettings", returnType: CAPPluginReturnPromise),
    ]

    private static let worker = DispatchQueue(label: "pleiad-plugin", qos: .userInitiated, attributes: .concurrent)
    private static weak var instance: PleiadRemotePlugin?
    private static let linkLock = NSLock()
    private static var pendingLink: String?
    private static var pendingOpenPair = false
    private static let OWN_FALLBACK_PROBE_MS = 2500
    private static let CLOUD_WAIT_DEADLINE_S: TimeInterval = 100
    static func offerLink(_ payload: String) {
        linkLock.lock(); pendingLink = payload; linkLock.unlock()
        instance?.notifyListeners("pairLink", data: [:])
    }
    static func offerOpenPair() {
        linkLock.lock(); pendingOpenPair = true; linkLock.unlock()
        instance?.notifyListeners("openPair", data: [:])
    }
    static func notifyHostClosed() {
        instance?.notifyListeners("hostClosed", data: [:])
    }

    private let pairLock = NSLock()
    private var pairing: Pairing?
    private var statusToken: Int?

    override func load() {
        PleiadRemotePlugin.instance = self
        statusToken = PleiadShell.device?.onStatus { [weak self] hostId, s in
            self?.notifyListeners("status", data: ShellBridge.foundationObject(ShellBridge.statusEvent(hostId, s)))
        }
        PleiadShell.startPlus()
    }

    deinit {
        if let statusToken { PleiadShell.device?.offStatus(statusToken) }
    }

    private func bg(_ call: CAPPluginCall, _ fn: @escaping (RemoteDevice) throws -> Void) {
        PleiadRemotePlugin.worker.async {
            do { try fn(PleiadShell.requireDevice()) } catch {
                let f = ShellBridge.failure(error)
                call.reject(f.message, f.code, nil, f.data.map(ShellBridge.foundationObject))
            }
        }
    }

    @objc func info(_ call: CAPPluginCall) {
        bg(call) { device in
            call.resolve(["deviceName": PleiadShell.deviceName, "app": device.app, "encrypted": device.store.protected])
        }
    }

    @objc func list(_ call: CAPPluginCall) {
        bg(call) { device in
            guard let plus = PleiadShell.plus else {
                let hosts = try device.list().map { ShellBridge.foundation(ShellBridge.hostEntry($0.0, $0.1)) }
                return call.resolve(["hosts": hosts])
            }
            let usePlus = plus.plusUsable
            let fetched = usePlus ? plus.fetchHosts() : plus.cachedHosts()
            if let relay = plus.currentRelayUrl() { device.updatePlusRelay(relay) }
            // いま読んだ台帳から外れた PC は、こちらも忘れる（読みに失敗したときは忘れない）。自分の中継のペアリングは残る。
            let ledgerRead = usePlus && fetched.read
            if ledgerRead {
                for rec in PlusHostList.gone(try device.store.hosts(), fetched.hosts) {
                    _ = try device.remove(rec.hostId, via: "plus")
                    PleiadShell.push?.hostGone(rec.hostId)
                }
            }
            // 1 台 1 行。via はタップで開く経路（PlusHostList.combine）、both は両方の経路でペアリング済みの印。
            let rows = PlusHostList.combine(try device.store.hosts(), fetched.hosts, usePlus && fetched.error != "no-relay",
                                          device.connectedVia(), ledgerRead)
            var arr = [Any]()
            for row in rows {
                let h = row.record
                let plusHost = row.plus
                guard let hostId = h?.hostId ?? plusHost?.hostId else { continue }
                // ?? と && の右（autoclosure）には try を置けないので、先に読んでから組み合わせる
                let other: HostRecord? = row.both ? try device.store.host(hostId, via: row.via == "own" ? "plus" : "own") : nil
                let ownLabel = try device.store.host(hostId, via: "own")?.label
                var o = ShellBridge.foundationObject(h?.publicJson ?? [:])
                o["hostId"] = hostId
                let label = [h?.label, other?.label, ownLabel].compactMap { $0 }.first { !$0.isEmpty }
                o["hostName"] = label ?? plusHost?.name ?? h?.hostName ?? ""
                o["via"] = row.via
                o["both"] = row.both
                let lastConnected = [h?.lastConnectedAt, other?.lastConnectedAt].compactMap { $0 }.max()
                o["lastConnectedAt"] = lastConnected.map { $0 as Any } ?? NSNull()
                if let online = row.online { o["online"] = online }
                // その行の経路のプロキシの状態だけを出す（別の経路の窓の状態を見せない）
                let st = device.proxy(hostId).flatMap { $0.creds.via == row.via ? $0.link.status : nil }
                // Plus の行で、まだ許可の無い鍵（"unpaired"）かもう一度許可が要る鍵（"reapprove"）は、
                // タップでホストの画面へ問い合わせる（admit()）。
                let plusRec: HostRecord? = row.via == "plus" ? try device.store.host(hostId, via: "plus") : nil
                let plusCreds = row.via == "plus" ? try device.store.credentials(hostId, via: "plus") : nil
                let idle: String
                if row.via == "plus" && plusRec?.reapproveAt != nil { idle = "reapprove" }
                else if h?.revokedAt != nil && h?.via == row.via { idle = "revoked" }
                else if row.via == "plus" && plusCreds == nil { idle = "unpaired" }
                else { idle = "closed" }
                o["state"] = st?.state ?? idle
                o["open"] = st != nil
                arr.append(o)
            }
            call.resolve(["hosts": arr, "plusError": (usePlus ? fetched.error : nil) ?? NSNull()])
        }
    }
    /// Cloud workspaces the phone may open. Inspecting rows never wakes their hosts.
    @objc func clouds(_ call: CAPPluginCall) {
        bg(call) { _ in
            guard let plus = PleiadShell.plus, plus.plusUsable, plus.cloudPhoneTicketsEnabled else {
                return call.resolve(["clouds": [Any]()])
            }
            var arr = [Any]()
            for tenant in try plus.cloudTenants() {
                let cloud: MobileCloudHost
                do {
                    cloud = InitialHost.cloudFromApi(status: 200, body: try plus.cloudInspect(tenant.tenantId))
                } catch let e as PlusApiError {
                    let mapped = InitialHost.cloudFromApi(status: e.status, body: e.body)
                    if mapped.pending || (e.status == 403 && e.code == "cloud_host_role") { continue }
                    if e.status == 404 || e.status == 429 || e.status == 503 {
                        cloud = mapped
                    } else {
                        cloud = MobileCloudHost(state: "unknown", reason: e.code.isEmpty ? "unavailable" : e.code)
                    }
                }
                arr.append([
                    "tenantId": tenant.tenantId,
                    "tenantName": tenant.name,
                    "kind": tenant.kind,
                    "role": tenant.role,
                    "state": cloud.state,
                    "canConnect": InitialHost.cloudAction(cloud) == "open",
                    "reason": cloud.reason.map { $0 as Any } ?? NSNull(),
                    "retryAt": cloud.retryAt.map { $0 as Any } ?? NSNull(),
                ])
            }
            call.resolve(["clouds": arr])
        }
    }

    /// Open one cloud workspace. The row tap is the explicit action that may wake its stopped host.
    @objc func openCloud(_ call: CAPPluginCall) {
        guard let tenantId = call.getString("tenantId") else { return call.reject("tenantId", "unknown-host") }
        let wakeCloud = call.getBool("wakeCloud") ?? false
        bg(call) { [weak self] device in
            guard let self else { return }
            if self.hasOpenHostWindow() {
                call.resolve(["status": "opened"])
                return
            }
            guard let plus = PleiadShell.plus, plus.plusUsable else {
                call.resolve(["status": "signed-out"])
                return
            }
            guard plus.cloudPhoneTicketsEnabled else {
                call.resolve(["status": "unavailable", "code": "plus-no-relay"])
                return
            }
            let tenant: PlusTenant?
            do {
                tenant = try plus.cloudTenants().first(where: { $0.tenantId == tenantId })
            } catch let e as PlusApiError {
                if (e.status == 401 || e.status == 403) && e.code == "reauth_required" {
                    call.resolve(["status": "reauth-required"])
                    return
                }
                call.resolve(["status": "unavailable", "code": e.code.isEmpty ? "unavailable" : e.code])
                return
            }
            guard let tenant else {
                call.resolve(["status": "no-host"])
                return
            }
            let outcome = try self.bootCloud(device, tenant.tenantId, call: call, wakeCloud: wakeCloud)
            if outcome["status"] as? String != "opened" { call.resolve(outcome) }
        }
    }

    @objc func parse(_ call: CAPPluginCall) {
        bg(call) { device in
            let offer = try ShellBridge.offer(call.getString("payload")) { try device.store.host($0) != nil }
            call.resolve(ShellBridge.foundationObject(offer))
        }
    }
    @objc func pair(_ call: CAPPluginCall) {
        guard let payload = call.getString("payload") else { return call.reject("payload", "payload") }
        let handle = Pairing()
        pairLock.lock()
        pairing?.cancel()
        pairing = handle
        pairLock.unlock()
        bg(call) { [weak self] device in
            defer {
                if let self {
                    self.pairLock.lock()
                    if self.pairing === handle { self.pairing = nil }
                    self.pairLock.unlock()
                }
            }
            let rec = try device.pair(payload, onCode: { code in self?.notifyListeners("pairCode", data: ["code": code]) }, handle: handle)
            call.resolve(["host": ShellBridge.foundation(rec.publicJson)])
        }
    }

    // Plus のホストにこの端末の許可を求める。ホストの画面に QR と同じ確認コードが出て、それを pairCode でも送る。
    // ホストの画面で許可されると解決する。cancelPair() でやめる。
    @objc func admit(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId") else { return call.reject("hostId", "unknown-host") }
        let handle = Pairing()
        pairLock.lock()
        pairing?.cancel()
        pairing = handle
        pairLock.unlock()
        bg(call) { [weak self] device in
            defer {
                if let self {
                    self.pairLock.lock()
                    if self.pairing === handle { self.pairing = nil }
                    self.pairLock.unlock()
                }
            }
            guard let plus = PleiadShell.plus else { throw UnknownHost() }
            guard let host = plus.cachedHosts().hosts.first(where: { $0.hostId == hostId }) else { throw UnknownHost() }
            // 券の呼び出しが 401 で ID トークンを取り直すので、待たせる前に無理に取り直さない
            guard let token = plus.idToken() else { throw PairError("plus-signed-out") }
            guard let relay = plus.currentRelayUrl() else { throw PairError("unreachable") }
            let uid = plus.currentUid()
            let rec = try device.admitPlus(hostId, mode: PlusAdmission.MODE_PAIR, uid: uid) { kp in
                try PlusAdmission.admit(host: host, relayUrl: relay, idToken: token, keyPair: kp, name: PleiadShell.deviceName,
                                        app: device.app, mode: PlusAdmission.MODE_PAIR,
                                        onCode: { code in self?.notifyListeners("pairCode", data: ["code": code]) },
                                        handle: handle,
                                        ticket: { try plus.deviceTicket(hostId, keyPair: kp) }).with(uid: uid)
            }
            PleiadShell.push?.sync()   // 新しい Plus の組は通知の対象に加わる
            call.resolve(["host": ShellBridge.foundation(rec.publicJson)])
        }
    }

    @objc func cancelPair(_ call: CAPPluginCall) {
        pairLock.lock()
        pairing?.cancel()
        pairing = nil
        pairLock.unlock()
        call.resolve()
    }

    @objc func open(_ call: CAPPluginCall) {
        guard let hostId = call.getString("hostId") else { return call.reject("hostId", "unknown-host") }
        let requested = call.getString("via").flatMap { $0 == "own" || $0 == "plus" ? $0 : nil }
        bg(call) { [weak self] device in
            guard let plus = PleiadShell.plus else {
                if try device.store.host(hostId) == nil { throw UnknownHost() }
                self?.presentHost(hostId, via: "own", call: call)
                return
            }
            let listed = plus.cachedHosts().hosts.first(where: { $0.hostId == hostId })
            let plusVisible = plus.plusUsable
            let hasOwn = try device.store.credentials(hostId, via: "own") != nil
            let plusRec = try device.store.host(hostId, via: "plus")
            let hasPlus = plusVisible && (plusRec != nil || listed != nil)
            // ページが経路をくれたときはそれ（一覧が選んだもの）。無いときは同じ規則: 接続中の窓は経路を保ち、
            // Plus の台帳でオンラインなら Plus、それ以外は自分の中継。「アカウントに見えるなら何でも Plus」ではない。
            guard let via = requested.flatMap({ ($0 == "own" && hasOwn) || ($0 == "plus" && hasPlus) ? $0 : nil })
                ?? HostRoute.choose(hasOwn: hasOwn, hasPlus: hasPlus, plusOnline: listed?.online,
                                    connectedVia: device.connectedVia()[hostId]) else { throw UnknownHost() }
            let current = device.proxy(hostId)?.link.status
            if via == "plus" {
                switch current?.state {
                case "signed-out": throw PairError("plus-signed-out")
                case "blocked": throw PairError("plus-no-relay")
                case "limit": throw PairError("plus-limit")
                case "update": throw PairError("plus-update")
                case "removed": throw PairError("plus-removed")
                default: break
                }
                // アカウントだけではこの端末は入れない: ページはまず admit() でホストに問い合わせる
                if try device.store.host(hostId, via: "plus")?.reapproveAt != nil { throw PairError("plus-reapprove") }
                if try device.store.credentials(hostId, via: "plus") == nil { throw PairError("plus-unpaired") }
            }
            if try device.store.credentials(hostId, via: via) == nil { throw UnknownHost() }
            _ = try device.open(hostId, via: via)
            self?.presentHost(hostId, via: via, call: call)
        }
    }

    private func presentHost(_ hostId: String, via: String, call: CAPPluginCall, result: [String: Any]? = nil) {
        DispatchQueue.main.async {
            guard let root = self.bridge?.viewController as? PleiadBridgeViewController,
                  root.openHost(hostId, via: via) else { return call.reject("host window unavailable", "internal") }
            if let result { call.resolve(result) } else { call.resolve() }
        }
    }

    private func hasOpenHostWindow() -> Bool {
        DispatchQueue.main.sync {
            (self.bridge?.viewController as? PleiadBridgeViewController)?.hostWindow != nil
        }
    }

    /// Open hostId in the host WebView. The caller is on the plugin worker.
    private func openHostNow(_ device: RemoteDevice, _ hostId: String, requested: String?, call: CAPPluginCall, result: [String: Any]? = nil) throws {
        guard let plus = PleiadShell.plus else {
            if try device.store.credentials(hostId, via: "own") == nil { throw UnknownHost() }
            _ = try device.open(hostId, via: "own")
            presentHost(hostId, via: "own", call: call, result: result)
            return
        }
        let listed = plus.cachedHosts().hosts.first(where: { $0.hostId == hostId })
        let hasOwn = try device.store.credentials(hostId, via: "own") != nil
        let plusRec = try device.store.host(hostId, via: "plus")
        let hasPlus = plus.plusUsable && (plusRec != nil || listed != nil)
        guard let via = requested.flatMap({ ($0 == "own" && hasOwn) || ($0 == "plus" && hasPlus) ? $0 : nil })
            ?? HostRoute.choose(hasOwn: hasOwn, hasPlus: hasPlus, plusOnline: listed?.online,
                                connectedVia: device.connectedVia()[hostId]) else { throw UnknownHost() }
        let current = device.proxy(hostId)?.link.status
        if via == "plus" {
            switch current?.state {
            case "signed-out": throw PairError("plus-signed-out")
            case "blocked": throw PairError("plus-no-relay")
            case "limit": throw PairError("plus-limit")
            case "update": throw PairError("plus-update")
            case "removed": throw PairError("plus-removed")
            default: break
            }
        }
        if try device.store.credentials(hostId, via: via) == nil { throw UnknownHost() }
        _ = try device.open(hostId, via: via)
        presentHost(hostId, via: via, call: call, result: result)
    }

    /// Admit this device to a PC on the Plus ledger, showing the same approval code. Cancellable via cancelPair().
    private func admitPc(_ device: RemoteDevice, _ host: PlusHost) throws {
        guard let plus = PleiadShell.plus else { throw PairError("plus-signed-out") }
        guard let token = plus.idToken() else { throw PairError("plus-signed-out") }
        guard let relay = plus.currentRelayUrl() else { throw PairError("unreachable") }
        let uid = plus.currentUid()
        let handle = Pairing()
        pairLock.lock()
        pairing?.cancel()
        pairing = handle
        pairLock.unlock()
        defer {
            pairLock.lock()
            if pairing === handle { pairing = nil }
            pairLock.unlock()
        }
        _ = try device.admitPlus(host.hostId, mode: PlusAdmission.MODE_PAIR, uid: uid) { kp in
            try PlusAdmission.admit(host: host, relayUrl: relay, idToken: token, keyPair: kp, name: PleiadShell.deviceName,
                                    app: device.app, mode: PlusAdmission.MODE_PAIR,
                                    onCode: { code in self.notifyListeners("pairCode", data: ["code": code]) },
                                    handle: handle,
                                    ticket: { try plus.deviceTicket(host.hostId, keyPair: kp) }).with(uid: uid)
        }
    }

    private func probeOwnProxy(_ device: RemoteDevice, _ hostId: String) -> Bool {
        guard let px = device.proxy(hostId) else { return false }
        let stopAt = Date().addingTimeInterval(Double(PleiadRemotePlugin.OWN_FALLBACK_PROBE_MS) / 1000)
        while Date() < stopAt {
            let st = px.link.state
            if st == "connected" { return true }
            if st == "revoked" { return false }
            Thread.sleep(forTimeInterval: 0.1)
        }
        return px.link.state == "connected"
    }

    /// The first usable PC, otherwise the personal workspace's cloud host. No-op while a host window is already open.
    @objc func boot(_ call: CAPPluginCall) {
        let wakeCloud = call.getBool("wakeCloud") ?? false
        bg(call) { [weak self] device in
            guard let self else { return }
            if self.hasOpenHostWindow() {
                call.resolve(["status": "opened"])
                return
            }
            guard let plus = PleiadShell.plus else {
                if let target = InitialHost.choose(try device.store.hosts(), []) {
                    try self.openHostNow(device, target.hostId, requested: target.via, call: call, result: ["status": "opened"])
                } else {
                    call.resolve(["status": "signed-out"])
                }
                return
            }
            let state = plus.stateJson()
            let plusVisible = plus.plusUsable
            let fetched = plusVisible ? plus.fetchHosts() : plus.cachedHosts()
            if let relay = plus.currentRelayUrl() { device.updatePlusRelay(relay) }
            let cloudEligible = plusVisible && plus.cloudPhoneTicketsEnabled
            var skip = Set<String>()
            var fallbackOwn: String?
            while let target = InitialHost.choose(try device.store.hosts(), fetched.hosts, skip: skip) {
                if target.via == "plus" {
                    guard let host = fetched.hosts.first(where: { $0.hostId == target.hostId }) else {
                        skip.insert(target.hostId)
                        continue
                    }
                    let rec = try device.store.host(target.hostId, via: "plus")
                    let currentState = device.proxy(target.hostId)?.link.state
                    let creds = try device.store.credentials(target.hostId, via: "plus")
                    if currentState == "revoked" || creds == nil ||
                       rec?.revokedAt != nil || rec?.reapproveAt != nil {
                        try self.admitPc(device, host)
                    }
                    try self.openHostNow(device, target.hostId, requested: "plus", call: call, result: ["status": "opened"])
                    return
                }
                if device.proxy(target.hostId)?.link.state == "revoked" {
                    skip.insert(target.hostId)
                    continue
                }
                if !cloudEligible {
                    try self.openHostNow(device, target.hostId, requested: "own", call: call, result: ["status": "opened"])
                    return
                }
                if try device.store.credentials(target.hostId, via: "own") == nil {
                    skip.insert(target.hostId)
                    continue
                }
                _ = try device.open(target.hostId, via: "own")
                if self.probeOwnProxy(device, target.hostId) {
                    self.presentHost(target.hostId, via: "own", call: call, result: ["status": "opened"])
                    return
                }
                if device.proxy(target.hostId)?.link.state == "revoked" {
                    device.close(target.hostId)
                    skip.insert(target.hostId)
                    continue
                }
                if fallbackOwn == nil { fallbackOwn = target.hostId }
                skip.insert(target.hostId)
            }
            if state["login"]?.string != "in" {
                if let fallbackOwn {
                    self.presentHost(fallbackOwn, via: "own", call: call, result: ["status": "opened"])
                    return
                }
                call.resolve(["status": "signed-out"])
                return
            }
            guard cloudEligible else {
                if let fallbackOwn {
                    self.presentHost(fallbackOwn, via: "own", call: call, result: ["status": "opened"])
                    return
                }
                call.resolve(["status": "no-host"])
                return
            }
            let tenant: String?
            do {
                tenant = try plus.personalTenantId()
            } catch let e as PlusApiError {
                if let fallbackOwn {
                    self.presentHost(fallbackOwn, via: "own", call: call, result: ["status": "opened"])
                    return
                }
                if (e.status == 401 || e.status == 403) && e.code == "reauth_required" {
                    call.resolve(["status": "reauth-required"])
                    return
                }
                call.resolve(["status": "unavailable", "code": e.code.isEmpty ? "unavailable" : e.code])
                return
            }
            guard let tenant else {
                if let fallbackOwn {
                    self.presentHost(fallbackOwn, via: "own", call: call, result: ["status": "opened"])
                    return
                }
                call.resolve(["status": "no-host"])
                return
            }
            let cloudOutcome = try self.bootCloud(device, tenant, call: call, wakeCloud: wakeCloud)
            if cloudOutcome["status"] as? String == "opened" {
                if let own = fallbackOwn { device.close(own) }
                return
            }
            if let fallbackOwn {
                self.presentHost(fallbackOwn, via: "own", call: call, result: ["status": "opened"])
                return
            }
            call.resolve(cloudOutcome)
        }
    }

    private func hasCloudCreds(_ device: RemoteDevice, _ tenantId: String, _ hostId: String?) -> Bool {
        if let hostId {
            let rec = try? device.store.host(hostId, via: "plus")
            let creds = try? device.store.credentials(hostId, via: "plus")
            return creds != nil && rec?.revokedAt == nil && rec?.reapproveAt == nil
        }
        guard let hosts = try? device.store.hosts() else { return false }
        return hosts.contains {
            $0.via == "plus" && $0.cloudTenantId == tenantId &&
                (try? device.store.credentials($0.hostId, via: "plus")) != nil &&
                $0.revokedAt == nil && $0.reapproveAt == nil
        }
    }

    /// Inspect → (only when the person retried) wake → wait until the cloud host answers with relay credentials, then admit this phone and open it.
    private func bootCloud(_ device: RemoteDevice, _ tenantId: String, call: CAPPluginCall, wakeCloud: Bool) throws -> [String: Any] {
        guard let plus = PleiadShell.plus else { throw PairError("plus-signed-out") }
        let deadline = Date().addingTimeInterval(PleiadRemotePlugin.CLOUD_WAIT_DEADLINE_S)
        var wakes = 0
        while true {
            let cloud: MobileCloudHost
            do {
                cloud = InitialHost.cloudFromApi(status: 200, body: try plus.cloudInspect(tenantId))
            } catch let e as PlusApiError {
                if (e.status == 401 || e.status == 403) && e.code == "reauth_required" {
                    return ["status": "reauth-required"]
                }
                let mapped = InitialHost.cloudFromApi(status: e.status, body: e.body)
                if mapped.pending { return ["status": "no-host"] }
                if e.status == 403 && !e.code.isEmpty {
                    return ["status": "unavailable", "code": "plus-no-relay"]
                }
                if e.status == 503 && mapped.retryAt != nil && Date() < deadline {
                    Thread.sleep(forTimeInterval: Double(InitialHost.cloudDelayMs(mapped.retryAt)) / 1000)
                    continue
                }
                if e.status == 404 || e.status == 429 || e.status == 503 {
                    cloud = mapped
                } else {
                    return ["status": "unavailable", "code": e.code.isEmpty ? "unavailable" : e.code]
                }
            }
            switch InitialHost.cloudAction(cloud, wakes: wakes, wake: wakeCloud) {
            case "hide":
                return ["status": "no-host"]
            case "cloud-stopped":
                return ["status": "unavailable", "code": "cloud-offline"]
            case "open":
                guard let hostId = cloud.relayHostId, let key = cloud.relayHostKey, let relayUrl = cloud.relayUrl else {
                    return ["status": "unavailable", "code": "unavailable"]
                }
                let host = PlusHost(hostId: hostId, publicKey: key, name: "クラウド", platform: "cloud", online: true)
                let rec = try device.store.host(hostId, via: "plus")
                let existingCreds = try device.store.credentials(hostId, via: "plus")
                if existingCreds == nil || rec?.revokedAt != nil || rec?.reapproveAt != nil {
                    guard let token = plus.idToken() else { throw PairError("plus-signed-out") }
                    let uid = plus.currentUid()
                    let handle = Pairing()
                    pairLock.lock()
                    pairing?.cancel()
                    pairing = handle
                    pairLock.unlock()
                    defer {
                        pairLock.lock()
                        if pairing === handle { pairing = nil }
                        pairLock.unlock()
                    }
                    let remainingMs = max(PlusAdmission.WAIT_MS, Int(deadline.timeIntervalSinceNow * 1000))
                    do {
                        _ = try device.admitPlus(hostId, mode: PlusAdmission.MODE_PAIR, uid: uid) { kp in
                            try PlusAdmission.admit(host: host, relayUrl: relayUrl, idToken: token, keyPair: kp,
                                                    name: PleiadShell.deviceName, app: device.app, mode: PlusAdmission.MODE_PAIR,
                                                    onCode: { code in self.notifyListeners("pairCode", data: ["code": code]) },
                                                    handle: handle, pairTimeoutMs: remainingMs,
                                                    ticket: { try plus.cloudTicket(tenantId, hostId, keyPair: kp) })
                                .with(uid: uid, cloudTenantId: tenantId)
                        }
                    } catch let e as PairError where e.code == "reauth-required" {
                        return ["status": "reauth-required"]
                    } catch let e as PairError where e.code == "host-offline" {
                        return ["status": "unavailable", "code": "cloud-offline"]
                    }
                } else if rec?.cloudTenantId != tenantId {
                    _ = try device.store.updateHost(hostId, via: "plus") { $0.cloudTenantId = tenantId }
                }
                let readyCreds = try device.store.credentials(hostId, via: "plus")
                if readyCreds == nil { throw UnknownHost() }
                let px = try device.open(hostId, via: "plus")
                let st = px.link.state
                if st == "removed" || st == "blocked" || st == "offline" || st == "host-offline" { px.retryNow() }
                presentHost(hostId, via: "plus", call: call, result: ["status": "opened"])
                return ["status": "opened"]
            case "wake":
                if !hasCloudCreds(device, tenantId, cloud.relayHostId) && !InitialHost.canWakeUnpaired(plus.idToken()) {
                    return ["status": "reauth-required"]
                }
                do {
                    _ = try plus.cloudWake(tenantId)
                    wakes += 1
                } catch let e as PlusApiError {
                    if (e.status == 401 || e.status == 403) && e.code == "reauth_required" {
                        return ["status": "reauth-required"]
                    }
                    let mapped = InitialHost.cloudFromApi(status: e.status, body: e.body)
                    if mapped.pending { return ["status": "no-host"] }
                    if e.status == 503 && mapped.retryAt != nil && Date() < deadline {
                        Thread.sleep(forTimeInterval: Double(InitialHost.cloudDelayMs(mapped.retryAt)) / 1000)
                        continue
                    }
                    return ["status": "unavailable", "code": mapped.reason ?? (e.code.isEmpty ? "unavailable" : e.code)]
                }
            case "wait":
                if Date() >= deadline {
                    return ["status": "cloud-starting"]
                }
                Thread.sleep(forTimeInterval: Double(InitialHost.cloudDelayMs(cloud.retryAt)) / 1000)
            default:
                return ["status": "unavailable", "code": cloud.reason ?? "unavailable"]
            }
        }
    }

    @objc func rename(_ call: CAPPluginCall) {
        bg(call) { device in
            let hostId = call.getString("hostId") ?? ""
            let via = call.getString("via") ?? "own"
            let label = call.getString("label") ?? ""
            let rec: HostRecord
            if via == "both" {
                // 両方の経路でペアリング済みのホストは 1 行: どちらの経路で開いても名前が出るよう両方の記録に入れる
                guard let own = try device.rename(hostId, label, via: "own") else { throw UnknownHost() }
                if try device.store.host(hostId, via: "plus") != nil { _ = try device.rename(hostId, label, via: "plus") }
                rec = own
            } else if try via == "plus" && device.store.host(hostId, via: "plus") == nil {
                guard let plus = PleiadShell.plus,
                      let host = plus.cachedHosts().hosts.first(where: { $0.hostId == hostId }) else { throw UnknownHost() }
                guard let relay = plus.currentRelayUrl() else { throw PairError("unreachable") }
                rec = try device.store.savePlusLabel(hostId, publicKey: host.publicKey, hostName: host.name, relayUrl: relay,
                                                     uid: plus.currentUid(), label: label)
            } else {
                guard let r = try device.rename(hostId, label, via: via) else { throw UnknownHost() }
                rec = r
            }
            call.resolve(["host": ShellBridge.foundation(rec.publicJson)])
        }
    }

    @objc func remove(_ call: CAPPluginCall) {
        bg(call) { device in
            let hostId = call.getString("hostId") ?? ""
            _ = try device.remove(hostId, via: call.getString("via") ?? "own")
            PleiadShell.push?.hostGone(hostId)
            call.resolve()
        }
    }


    // ── 通知: アプリの通知の設定の画面。Android の NotifyControl に当たるのは NotifyControl ──

    /** { settings, permission, enabled, dismissed, plusOnly, targets } */
    @objc func notifyState(_ call: CAPPluginCall) {
        NotifyControl.state { call.resolve($0) }
    }

    /** 設定の一部を変える（reply / failed / done / lockNames / skipPc、または enabled = false）。入は notifyEnable から。 */
    @objc func notifyUpdate(_ call: CAPPluginCall) {
        var options: [String: Any] = [:]
        for (key, value) in call.options ?? [:] { if let key = key as? String { options[key] = value } }
        NotifyControl.update(options) { call.resolve($0) }
    }

    /** 許可がまだならここで尋ね、通知を入れて APNs の登録を合わせる。{ ok, permission, state } */
    @objc func notifyEnable(_ call: CAPPluginCall) {
        NotifyControl.enable { call.resolve($0) }
    }

    /** 端末の設定のアプリのページ（許可を断られたあと）。 */
    @objc func notifyOpenSystemSettings(_ call: CAPPluginCall) {
        NotifyControl.openSystemSettings()
        call.resolve()
    }

    @objc func takePairLink(_ call: CAPPluginCall) {
        PleiadRemotePlugin.linkLock.lock()
        let p = PleiadRemotePlugin.pendingLink
        PleiadRemotePlugin.pendingLink = nil
        PleiadRemotePlugin.linkLock.unlock()
        call.resolve(["payload": p.map { $0 as Any } ?? NSNull()])
    }

    @objc func takeOpenPair(_ call: CAPPluginCall) {
        PleiadRemotePlugin.linkLock.lock()
        let open = PleiadRemotePlugin.pendingOpenPair
        PleiadRemotePlugin.pendingOpenPair = false
        PleiadRemotePlugin.linkLock.unlock()
        call.resolve(["open": open])
    }

    @objc func restoreLastHost(_ call: CAPPluginCall) {
        bg(call) { [weak self] device in
            DispatchQueue.main.async {
                guard let root = self?.bridge?.viewController as? PleiadBridgeViewController,
                      let last = root.lastOpenedHost else { return call.resolve(["opened": false]) }
                PleiadRemotePlugin.worker.async {
                    do {
                        if try device.store.credentials(last.hostId, via: last.via) == nil {
                            return call.resolve(["opened": false])
                        }
                        _ = try device.open(last.hostId, via: last.via)
                        self?.presentHost(last.hostId, via: last.via, call: call, result: ["opened": true])
                    } catch {
                        call.resolve(["opened": false])
                    }
                }
            }
        }
    }
}
private struct UnknownHost: Error, CustomStringConvertible {
    var description: String { "unknown-host" }
}
