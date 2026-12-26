// Pleiad Plus のサインイン。
// config（起動時と前面のあいだ 5 分ごとに取り、失敗時は最後に取れたもの）、封印した pending/セッション、
// ログインの流れ（ASWebAuthenticationSession + PKCE、pleiad://auth 経由で戻る）を持つ。
// 画面が見るのは stateJson() だけ。ID トークンは Swift の中に留める（currentIdToken() は公式の中継が使う口）。
import Foundation
import PleiadRemote

final class PlusManager {
    private static let TICK_S: TimeInterval = 5 * 60
    private static let ACCOUNT_MIN_INTERVAL_MS: Int64 = 60 * 1000

    private let store = PlusStore()
    private let session: PlusSession
    private let clientTag: String
    /// 画面に出さない口（PushRegistrar の api 宛て）。
    let apiBase: String
    private let log: (String) -> Void

    private let worker = DispatchQueue(label: "dev.pleiad.plus.session", qos: .userInitiated)
    private var ticker: DispatchSourceTimer?

    // config と flowError は worker が書き、画面の state()・プラグインの list/open が別のスレッドから読む
    private let lock = NSLock()
    private var configValue: PlusConfig?
    private var config: PlusConfig? {
        get { lock.lock(); defer { lock.unlock() }; return configValue }
        set { lock.lock(); configValue = newValue; lock.unlock() }
    }
    private var flowErrorValue: String?
    private var flowError: String? {
        get { lock.lock(); defer { lock.unlock() }; return flowErrorValue }
        set { lock.lock(); flowErrorValue = newValue; lock.unlock() }
    }
    private var started = false
    private var foreground = false
    private var lastAccountAt: Int64 = 0
    private var hosts: [PlusHost] = []
    private var hostsError: String?
    var onChanged: (() -> Void)?
    private var changedListeners: [Int: () -> Void] = [:]
    private var nextListenerToken = 0
    var deviceIdProvider: (() throws -> String)?

    func addChangedListener(_ fn: @escaping () -> Void) -> Int {
        lock.lock(); defer { lock.unlock() }
        nextListenerToken += 1
        changedListeners[nextListenerToken] = fn
        return nextListenerToken
    }

    func removeChangedListener(_ token: Int) {
        lock.lock(); defer { lock.unlock() }
        changedListeners.removeValue(forKey: token)
    }
    var cloudPhoneTicketsEnabled: Bool { config?.cloudPhoneTickets == true }
    /// 画面以外の同期（APNs の登録合わせ = PushRegistrar）。onChanged と並んで emit から呼ぶ。
    var onSync: (() -> Void)?
    /// サインアウトの直前（ID トークンがまだ使えるうち）に呼ぶ。APNs の登録の解除が使う。
    var onSignOut: (() -> Void)?

    init(apiBase: String = "https://api.pleiad.dev", log: @escaping (String) -> Void = { _ in }) {
        self.apiBase = apiBase
        self.log = log
        let app = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        self.clientTag = "ios/\(app)"
        self.session = PlusSession(store: store.sessionStore(), log: log)
        self.config = store.config()
    }

    /// 一覧のページ（プラグイン）が載ったときに呼ぶ。WebView が張り直してもよいよう冪等。
    func start() {
        worker.async { [self] in
            if started { emit(); return }
            started = true
            let t = DispatchSource.makeTimerSource(queue: worker)
            t.schedule(deadline: .now() + Self.TICK_S, repeating: Self.TICK_S)
            t.setEventHandler { [weak self] in self?.tick() }
            t.resume()
            ticker = t
            refreshConfig()
            if session.signedIn() { fetchAccount() }
            emit()
        }
    }

    func setForeground(_ on: Bool) {
        worker.async { [self] in
            if on == foreground { return }
            foreground = on
            if on {
                refreshConfig()
                if session.signedIn() && (session.account?.billing?.object != nil || now() - lastAccountAt > Self.ACCOUNT_MIN_INTERVAL_MS) { fetchAccount() }
                emit()
            }
        }
    }

    private func tick() {
        if !foreground { return }
        refreshConfig()
        if session.signedIn() {
            _ = session.idToken(config?.refreshUrl)   // 前面のあいだ ID トークンを新しく保つ
            if now() - lastAccountAt > Self.ACCOUNT_MIN_INTERVAL_MS { fetchAccount() }
        }
        emit()
    }

    private func refreshConfig() {
        let fetched = try? PlusApi.fetchConfig(apiBase, clientTag)
        if fetched == nil { log("config: unreachable") }
        config = PlusConfig.choose(fetched, config)
        if let fetched { store.saveConfig(fetched) }
        session.onConfig(config)   // 別のトークンプロジェクトなら封印したセッションを捨てる（再ログイン）
    }

    private func fetchAccount() {
        lastAccountAt = now()
        session.fetchAccount(apiBase, refreshUrl: config?.refreshUrl, clientTag: clientTag)
    }

    // ── ログイン ──

    /// ログインの試行を始めて、認証画面の URL を worker から done に渡す（プラグインが ASWebAuthenticationSession で開く）。
    /// config 未着なら nil。
    func login(lang: String, _ done: @escaping (String?) -> Void) {
        worker.async { [self] in
            guard let cfg = config, !cfg.loginUrl.isEmpty else { return done(nil) }
            let pending = PlusAuth.Pending(verifier: PlusAuth.b64url(randomBytes(32)), state: PlusAuth.b64url(randomBytes(32)), createdAt: now())
            store.savePending(pending)
            flowError = nil
            emit()
            done(PlusAuth.loginUrl(cfg.loginUrl, state: pending.state, codeChallenge: PlusAuth.challenge(pending.verifier), lang: lang))
        }
    }

    /// 認証画面が閉じられた（キャンセル）・開けなかった。進行中の試行を捨てて、画面を「ログイン」に戻す。
    /// Android の Custom Tabs は閉じたことを知れないので pending の TTL まで待つが、iOS はセッションが知らせる。
    func cancelLogin() {
        worker.async { [self] in
            if store.pending() == nil { return }
            store.clearPending()
            emit()
        }
    }

    /// pleiad://auth の戻り。worker で回る; ページが無いうちに来てもよい。
    func onAuthLink(_ url: String) {
        worker.async { [self] in
            guard let cb = PlusAuth.parseCallback(url) else { return }
            let pending = store.pending()
            func fail(_ error: String) {
                flowError = error
                store.clearPending()
                emit()
            }
            guard cb.error == nil else { return fail("failed") }
            guard let pending, pending.fresh(now()) else { return fail("failed") }
            guard PlusAuth.stateMatches(pending.state, cb.state) else { return fail("failed") }
            guard let code = cb.code else { return fail("failed") }
            do {
                let t = try PlusApi.exchangeCode(apiBase, code: code, codeVerifier: pending.verifier,
                                                 redirectUri: PlusAuth.CALLBACK_URL, clientTag: clientTag)
                store.clearPending()
                flowError = nil
                hostsLock.lock()
                if currentUid() != t.uid { hosts = []; hostsError = nil }
                session.signIn(t)
                hostsLock.unlock()
                emit()
                fetchAccount()
                emit()
            } catch let e as PlusApiError {
                log("token: http \(e.status) \(e.code)")
                fail(e.status == 400 ? "failed" : "unreachable")
            } catch {
                log("token: \(error)")
                fail("unreachable")
            }
        }
    }

    func logout() {
        worker.async { [self] in
            onSignOut?()   // APNs の登録は ID トークンが要る: 捨てる前に解除する
            hostsLock.lock()
            session.signOut()
            hosts = []
            hostsError = nil
            hostsLock.unlock()
            store.clearPending()
            flowError = nil
            emit()
        }
    }

    struct StoreBilling: Equatable {
        let key: String
        let offering: String
        let product: String
        let entitlement: String
    }

    func storeBilling() -> StoreBilling? {
        guard let rc = config?.billing?["revenuecat"],
              let key = rc["ios"]?["apiKey"]?.string, !key.isEmpty,
              let offering = rc["offering"]?.string, !offering.isEmpty,
              let product = rc["products"]?["ios"]?.string, !product.isEmpty,
              let entitlement = rc["entitlement"]?.string, !entitlement.isEmpty else { return nil }
        return StoreBilling(key: key, offering: offering, product: product, entitlement: entitlement)
    }

    func allowsStoreAction(_ uid: String, purchase: Bool) -> Bool {
        let state = stateJson()
        guard uid == currentUid(), state["plus"]?.string == "on", state["login"]?.string == "in",
              let account = session.account, let billing = account.billing, billing.object != nil,
              account.status != "disabled", account.plan?["id"]?.string != "internal",
              billing["state"]?.string != "invited", storeBilling() != nil else { return false }
        return !purchase || billing["canPurchase"]?["store"]?.bool == true
    }

    func refreshBilling(_ uid: String, pending: PlusStorePending, done: @escaping (String?) -> Void) {
        worker.async { [self] in
            defer { emit() }
            guard uid == currentUid(), let token = idToken() else { return done(nil) }
            func reconcile(_ token: String) throws {
                _ = try PlusApi.postAuthed(apiBase, idToken: token, clientTag: clientTag,
                                           path: "/v1/billing/refresh", payload: pending.payload)
            }
            do {
                do { try reconcile(token) }
                catch let e as PlusApiError where e.status == 401 {
                    guard let token = currentIdToken(), uid == currentUid() else { return done(nil) }
                    try reconcile(token)
                }
            } catch { return done(nil) }
            fetchAccount()
            guard uid == currentUid(), session.error != "unreachable", let billing = session.account?.billing else { return done(nil) }
            let restored = billing["contracts"]?.array?.contains { contract in
                guard let state = contract["state"]?.string else { return false }
                return contract["source"]?.string == "ios" && ["active", "canceling", "past_due"].contains(state)
            } ?? false
            done(restored ? "restored" : billing["state"]?.string)
        }
    }

    func refreshAccount() {
        worker.async { [self] in if session.signedIn() { fetchAccount(); emit() } }
    }

    func billingLink(_ index: Int?) -> URL? {
        guard session.signedIn(), let cfg = config, let account = session.account,
              let billing = account.billing else { return nil }
        let contract = index.flatMap { index in
            billing["contracts"]?.array.flatMap { $0.indices.contains(index) ? $0[index] : nil }
        }
        let manage = contract?["manage"]
        let raw = index == nil ? cfg.billing?["supportUrl"]?.string : manage?["url"]?.string
        guard let raw, let url = URL(string: raw), url.scheme == "https", url.host != nil,
              url.user == nil, url.password == nil else { return nil }
        if index == nil { return url }
        guard account.plan?["id"]?.string != "internal", billing["state"]?.string != "invited" else { return nil }
        switch (contract?["source"]?.string, manage?["kind"]?.string) {
        case ("web", "stripe_portal"):
            guard let site = URL(string: cfg.accountUrl), site.scheme == "https", site.host == url.host,
                  site.port == url.port, url.path == "/billing/manage" else { return nil }
        case ("ios", "app_store"):
            guard url.host == "apps.apple.com", url.port == nil, url.path == "/account/subscriptions" else { return nil }
        case ("android", "google_play"):
            guard url.host == "play.google.com", url.port == nil, url.path == "/store/account/subscriptions" else { return nil }
        default: return nil
        }
        return url
    }

    func profileUrl() -> String? { config.flatMap { $0.profileUrl.isEmpty ? nil : $0.profileUrl } }

    /// Kotlin の呼び出し側（公式の中継）が使う ID トークン。画面には出さない。
    func currentIdToken() -> String? { session.idToken(config?.refreshUrl, force: true) }

    /// 持っている ID トークンを期限ぎりぎりまで使う口（画面の呼び出しが 401 のあと currentIdToken を聞く）。
    func idToken() -> String? { session.idToken(config?.refreshUrl) }

    func idTokenForUid(_ uid: String, force: Bool = false) throws -> String? {
        try session.idTokenForUid(config?.refreshUrl, uid: uid, force: force)
    }

    // 中継とホストの券。ここでは期限ぎりぎりまで使い（接続のたびに券を取るので）、
    // 401 なら新しくしてもう一度だけ聞く。
    private lazy var tickets = PlusTicketIssuer(
        post: { [self] path, body in
            guard let first = session.idToken(config?.refreshUrl) else { throw PairError("plus-signed-out") }
            do {
                return try PlusApi.postAuthed(apiBase, idToken: first, clientTag: clientTag, path: path, payload: body)
            } catch let e as PlusApiError {
                guard e.status == 401 && e.code != "reauth_required" else { throw e }
                guard let again = currentIdToken() else { throw PairError("plus-signed-out") }
                return try PlusApi.postAuthed(apiBase, idToken: again, clientTag: clientTag, path: path, payload: body)
            }
        },
        admission: { [self] in config?.admission }
    )

    /// hostId へこの端末の鍵でつなぐための中継の券と受け入れの券。api に券が無ければ nil（ID トークンを使う）。
    /// PlusApiError（426: アプリを更新）・PairError("plus-signed-out") を投げる。ワーカーで呼ぶ（ブロックする）。
    func deviceTicket(_ hostId: String, keyPair: KeyPair) throws -> PlusTicket? {
        do { return try tickets.issue(PlusTickets.PURPOSE_DEVICE, keyPair, hostId) }
        catch let error as PlusApiError {
            if error.status == 403 && ["not_plus", "account_disabled"].contains(error.code) { refreshAccount() }
            throw error
        }
    }


    /// GET an authenticated Plus api path, refreshing the ID token once on a 401. Blocking: call from a worker.
    private func getPlus(_ path: String) throws -> JSON {
        guard let first = idToken() else { throw PairError("plus-signed-out") }
        do { return try PlusApi.getAuthed(apiBase, idToken: first, clientTag: clientTag, path: path) }
        catch let e as PlusApiError {
            guard e.status == 401 && e.code != "reauth_required" else { throw e }
            guard let again = currentIdToken() else { throw PairError("plus-signed-out") }
            return try PlusApi.getAuthed(apiBase, idToken: again, clientTag: clientTag, path: path)
        }
    }

    /// POST an authenticated Plus api path, refreshing the ID token once on a 401. Blocking: call from a worker.
    private func postPlus(_ path: String, _ body: JSON) throws -> JSON {
        guard let first = idToken() else { throw PairError("plus-signed-out") }
        do { return try PlusApi.postAuthed(apiBase, idToken: first, clientTag: clientTag, path: path, payload: body) }
        catch let e as PlusApiError {
            guard e.status == 401 && e.code != "reauth_required" else { throw e }
            guard let again = currentIdToken() else { throw PairError("plus-signed-out") }
            return try PlusApi.postAuthed(apiBase, idToken: again, clientTag: clientTag, path: path, payload: body)
        }
    }

    /// Run an authenticated Plus call, refreshing the ID token once on a 401 (as getPlus / postPlus). Blocking: call from a worker.
    private func withToken<T>(expectedUid: String? = nil, _ call: (String) throws -> T) throws -> T {
        func token(force: Bool) throws -> String {
            let value: String?
            if let expectedUid {
                value = try idTokenForUid(expectedUid, force: force)
            } else {
                value = force ? currentIdToken() : idToken()
            }
            guard let value else { throw PairError("plus-signed-out") }
            return value
        }
        do { return try call(try token(force: false)) }
        catch let e as PlusApiError {
            guard e.status == 401 && e.code != "reauth_required" else { throw e }
            return try call(try token(force: true))
        }
    }

    // ── the profile image: the same Plus calls as the desktop (core/plus/avatar.mjs) ──

    private let avatarLock = NSLock()
    private var avatarCache: (key: String, url: String)?

    /// Make the base64 image (the page cropped and encoded it) uid's image. Returns the new version. Throws PlusApiError.
    func avatarSet(_ uid: String?, _ base64: String?) throws -> Int64? {
        guard let bytes = PlusAvatar.bytes(base64) else { throw PlusApiError(400, "bad_request") }
        return try avatarSend(uid, "PUT", "/v1/account/avatar", bytes, "application/octet-stream")
    }

    /// Copy the Google photo once (409 when there is none).
    func avatarGoogle(_ uid: String?) throws -> Int64? {
        try avatarSend(uid, "POST", "/v1/account/avatar/google", Data("{}".utf8), "application/json; charset=utf-8")
    }

    func avatarDelete(_ uid: String?) throws -> Int64? {
        try avatarSend(uid, "DELETE", "/v1/account/avatar", nil, "application/octet-stream")
    }

    private func avatarSend(_ uid: String?, _ method: String, _ path: String, _ body: Data?, _ type: String) throws -> Int64? {
        guard let uid, uid == currentUid() else { throw PlusApiError(401, "unauthenticated") }
        let o: JSON
        do {
            o = try withToken(expectedUid: uid) { t in
                try PlusApi.sendAuthed(apiBase, idToken: t, clientTag: clientTag, method: method, path: path, body: body, contentType: type)
            }
        } catch is PairError {
            throw PlusApiError(401, "unauthenticated")
        }
        let version = PlusAvatar.savedVersion(o)
        session.noteAvatar(uid: uid, version: version)
        emit()
        return version
    }

    // ── the display name: the same Plus call as the desktop (plusProfileSet → PATCH /v1/account/profile) ──

    /// Set uid's display name to what the person typed; empty goes back to the account's name. Returns the name Plus
    /// shows now. Throws PlusApiError.
    func profileSet(_ uid: String?, _ typed: String?) throws -> String? {
        guard let uid, uid == currentUid() else { throw PlusApiError(401, "unauthenticated") }
        let body = Data(try PlusProfile.body(typed).serialized.utf8)
        let o: JSON
        do {
            o = try withToken(expectedUid: uid) { t in
                try PlusApi.sendAuthed(apiBase, idToken: t, clientTag: clientTag, method: "PATCH", path: PlusProfile.PATH,
                                       body: body, contentType: "application/json; charset=utf-8")
            }
        } catch is PairError {
            throw PlusApiError(401, "unauthenticated")
        }
        let name = PlusProfile.valid(o["displayName"])
        session.noteProfile(uid: uid, displayName: name)
        emit()
        return name
    }

    /// The signed-in uid's image at version as a data: URL (the last one read is kept), or nil when it can't be
    /// shown (none, signed out, another account, the network) — the page keeps the initial then.
    func avatarImage(_ uid: String?, _ version: Int64) -> String? {
        guard PlusAvatar.validUid(uid), let uid, uid == currentUid(), version >= 1 else { return nil }
        let key = "\(uid):\(version)"
        avatarLock.lock()
        let cached = avatarCache
        avatarLock.unlock()
        if let cached, cached.key == key { return cached.url }
        do {
            let bytes = try withToken { t in
                try PlusApi.getBytesAuthed(apiBase, idToken: t, clientTag: clientTag, path: PlusAvatar.path(uid, version), maxBytes: PlusAvatar.MAX_BYTES)
            }
            guard let url = PlusAvatar.dataUrl(bytes) else { return nil }
            avatarLock.lock()
            avatarCache = (key, url)
            avatarLock.unlock()
            return url
        } catch let e as PlusApiError {
            log("avatar: http \(e.status) \(e.code)".trimmingCharacters(in: .whitespaces))
            return nil
        } catch {
            log("avatar: \(type(of: error))")
            return nil
        }
    }

    /// The caller's own personal workspace (the cloud host a phone boots into lives there).
    func personalTenantId() throws -> String? {
        for row in try getPlus("/v1/tenants")["tenants"]?.array ?? [] {
            if row["own"]?.bool == true { return row["id"]?.string }
        }
        return nil
    }

    func cloudTenants() throws -> [PlusTenant] {
        let rows = try getPlus("/v1/tenants")["tenants"]?.array ?? []
        return InitialHost.cloudTicketTenants(rows.map {
            PlusTenant(tenantId: $0["id"]?.string ?? "", name: $0["name"]?.string ?? "",
                       kind: $0["kind"]?.string ?? "", role: $0["role"]?.string ?? "", own: $0["own"]?.bool ?? false)
        })
    }

    func cloudInspect(_ tenantId: String) throws -> JSON {
        try getPlus("/v1/tenants/\(tenantId)/cloud-host")
    }

    func cloudWake(_ tenantId: String) throws -> JSON {
        try postPlus("/v1/tenants/\(tenantId)/cloud-host/wake", [:])
    }

    private func cloudTicketExchange(_ path: String, _ hostId: String, keyPair: KeyPair, sendKindInExchange: Bool) throws -> JSON {
        let publicKey = PairingCodec.b64urlEncode(keyPair.publicKey)
        let deviceId = (try? deviceIdProvider?()).flatMap { $0.isEmpty ? nil : $0 }
        var req: [String: JSON] = ["publicKey": .string(publicKey), "deviceKind": .string("phone")]
        if let deviceId { req["deviceId"] = .string(deviceId) }
        let ch = try postPlus("\(path)/challenge", .object(req))
        guard let nonce = ch["nonce"]?.string, let server = ch["serverPublicKey"]?.string, let challengeId = ch["challengeId"]?.string else {
            throw PlusApiError(502, "bad_response")
        }
        let proof = try PlusTickets.proof(privateKey: keyPair.privateKey, hostId: hostId, nonce: nonce,
                                          serverPublicKey: server, purpose: PlusTickets.PURPOSE_DEVICE)
        var ex: [String: JSON] = ["challengeId": .string(challengeId), "proof": .string(proof)]
        if sendKindInExchange {
            ex["deviceKind"] = .string("phone")
            if let deviceId { ex["deviceId"] = .string(deviceId) }
        }
        return try postPlus(path, .object(ex))
    }

    /// The cloud-host pairing ticket for a phone. Sends deviceKind=phone and deviceId.
    func cloudTicket(_ tenantId: String, _ hostId: String, keyPair: KeyPair) throws -> PlusTicket {
        let o = try cloudTicketExchange("/v1/tenants/\(tenantId)/hosts/\(hostId)/cloud-ticket", hostId, keyPair: keyPair, sendKindInExchange: true)
        guard let relay = o["relay"]?.string, !relay.isEmpty else { throw PlusApiError(502, "bad_response") }
        return PlusTicket(relay: relay, admission: o["admission"]?.string)
    }

    /// Relay-only ticket for subsequent connections to an already-paired cloud host.
    func cloudRelayTicket(_ tenantId: String, _ hostId: String, keyPair: KeyPair) throws -> String {
        let o = try cloudTicketExchange("/v1/tenants/\(tenantId)/hosts/\(hostId)/cloud-relay-ticket", hostId, keyPair: keyPair, sendKindInExchange: false)
        guard let relay = o["relay"]?.string, !relay.isEmpty else { throw PlusApiError(502, "bad_response") }
        return relay
    }

    /// [read]: [hosts] はいま読んだ台帳（PlusHostList.combine の ledgerRead）。失敗時は最後に取れた一覧。
    struct HostsResult {
        var hosts: [PlusHost]
        var error: String?
        var read: Bool = false
    }

    private let hostsLock = NSLock()

    /// アカウントのホスト一覧を取り直す。つながらないときは最後に取れた一覧を返す。
    @discardableResult
    func fetchHosts() -> HostsResult {
        hostsLock.lock(); defer { hostsLock.unlock() }
        func expiredHosts() -> HostsResult {
            if session.signedIn() && session.error == "unreachable" { return HostsResult(hosts: hosts, error: "unreachable") }
            session.signOut()
            hostsError = "signed-out"
            flowError = "relogin"
            worker.async { [self] in emit() }
            return HostsResult(hosts: hosts, error: hostsError)
        }
        if hostsError == "signed-out" && !session.signedIn() { return HostsResult(hosts: hosts, error: hostsError) }
        let account = session.account
        if config?.state != "on" || account?.status != "plus" {
            hosts = []
            hostsError = nil
            return HostsResult(hosts: [])
        }
        do {
            guard var token = idToken() else { return expiredHosts() }
            let latest: [PlusHost]
            do {
                latest = try PlusApi.fetchHosts(apiBase, idToken: token, clientTag: clientTag)
            } catch let e as PlusApiError {
                guard e.status == 401 else { throw e }
                guard let t = currentIdToken() else {
                    return expiredHosts()
                }
                token = t
                do {
                    latest = try PlusApi.fetchHosts(apiBase, idToken: token, clientTag: clientTag)
                } catch let e2 as PlusApiError {
                    if e2.status == 401 { return expiredHosts() }
                    throw e2
                }
            }
            hosts = latest
            hostsError = nil
            return HostsResult(hosts: latest, read: true)
        } catch let e as PlusApiError {
            if e.status == 403 && (e.code == "not_plus" || e.code == "account_disabled") {
                hosts = []
                hostsError = "no-relay"
                return HostsResult(hosts: [], error: "no-relay")
            }
            log("hosts: http \(e.status) \(e.code)")
            hostsError = "unreachable"
            return HostsResult(hosts: hosts, error: "unreachable")
        } catch {
            log("hosts: \(error)")
            hostsError = "unreachable"
            return HostsResult(hosts: hosts, error: "unreachable")
        }
    }

    func cachedHosts() -> HostsResult {
        hostsLock.lock(); defer { hostsLock.unlock() }
        if !session.signedIn() && !hosts.isEmpty && hostsError != "signed-out" {
            hostsError = "signed-out"
            flowError = "relogin"
            worker.async { [self] in emit() }
        }
        return HostsResult(hosts: hosts, error: hostsError)
    }
    func currentRelayUrl() -> String? { config.flatMap { $0.relayUrl.isEmpty ? nil : $0.relayUrl } }
    func currentUid() -> String? { session.record()?.uid }

    /// pleiad://plus/enable|disable: この端末の印を付けて状態を出し直す。
    func setEntrance(_ on: Bool) {
        worker.async { [self] in
            if store.entrance() == on { return }
            store.saveEntrance(on)
            emit()
        }
    }

    // ── 画面に出す状態 ──

    func stateJson() -> JSON {
        let app = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        // visibility が optin のあいだ、入口はこの端末に印（pleiad://plus/enable）があるときだけ出す
        let visible = config?.visibility == "public" || store.entrance()
        let plus: String
        switch config {
        case nil: plus = visible ? "unknown" : "off"
        case let cfg? where cfg.state == "off" || !visible: plus = "off"
        case let cfg? where cfg.state == "maintenance": plus = "maintenance"
        case let cfg? where cfg.minClientIOS != nil && PlusVersion.isOlder(app, cfg.minClientIOS!): plus = "update"
        default: plus = "on"
        }
        let pending = store.pending()
        let login: String
        if let p = pending, p.fresh(now()) { login = "pending" }
        else if session.signedIn() { login = "in" }
        else { login = "out" }
        let account = session.account
        var state: JSON = [
            "plus": .string(plus),
            "login": .string(login),
            "uid": session.record().map { .string($0.uid) } ?? .null,
            "billing": account?.billing ?? .null,
            "plan": account?.plan ?? .null,
            "limits": account?.limits ?? config?.billing?["plan"]?["limits"] ?? .null,
            "price": config?.billing?["plan"]?["price"] ?? .null,
            "storeConfigured": .bool(storeBilling() != nil),
            "billingSupport": .bool(billingLink(nil) != nil),
            "profileAvailable": .bool(profileUrl() != nil),
            "status": account?.status.map { .string($0) } ?? .null,
            "email": (account?.email).map { .string($0) } ?? session.record().map { .string($0.email) } ?? .null,
            "provider": (account?.provider).map { .string($0) } ?? .null,
            "error": (flowError ?? session.error).map { .string($0) } ?? .null,
        ]
        // The name only when Plus tells it; "editable" only when this Plus lets it be changed (the page offers the change then).
        state.set("displayName", (account?.displayName).map { JSON.string($0) })
        if account?.displayNameEditable == true { state.set("displayNameEditable", JSON.bool(true)) }
        // The image only when this Plus tells it (an older one doesn't: the page keeps the initial and offers nothing).
        guard let account, account.avatarKnown else { return state }
        // JSON.null, not nil: nil would drop the key ("no image" must still say null)
        let version: JSON = account.avatarVersion.map { JSON.int($0) } ?? JSON.null
        return state.with("avatarVersion", Optional(version)).with("googlePhoto", JSON.bool(account.googlePhoto))
    }

    /// 中継を使えるアカウント（プラグインの list/open が読む）。
    var plusUsable: Bool {
        let s = stateJson()
        return s["plus"]?.string == "on" && s["login"]?.string == "in" && s["status"]?.string == "plus"
    }

    private func emit() {
        onChanged?()
        lock.lock()
        let list = Array(changedListeners.values)
        lock.unlock()
        for fn in list { fn() }
        onSync?()
    }
    private func now() -> Int64 { Int64((Date().timeIntervalSince1970 * 1000).rounded()) }
}
