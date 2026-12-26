// ホストの窓。127.0.0.1 のプロキシを開き、main frame の同じオリジンだけに plyRemote を渡す。
import UIKit
import WebKit
import PleiadRemote
final class HostViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate, UIDocumentPickerDelegate {
    private static let bridgeName = "plyRemoteBridge"
    private static let worker = DispatchQueue(label: "pleiad-host")
    // Rows calls wait for a store that may not answer: they do not hold up [worker], or each other.
    private static let rowsCalls = DispatchQueue(label: "pleiad-rows", attributes: .concurrent)
    private lazy var rows = RowsBridge(device: device, hostId: hostId, via: via, plus: PleiadShell.plus)
    /// ページが保存している場所（pleiad-view / pleiad-current）の生の値を読む。会話かどうかは ShellBridge が決める。
    private static let savedOpenScript = """
        (() => {
          try {
            return JSON.stringify({
              view: localStorage.getItem('pleiad-view') || '',
              current: localStorage.getItem('pleiad-current') || ''
            });
          } catch (_) {
            return null;
          }
        })()
        """
    private static let darkPaper = UIColor(red: 0x1b / 255.0, green: 0x1c / 255.0, blue: 0x23 / 255.0, alpha: 1)

    let hostId: String
    let via: String
    var onClose: (() -> Void)?
    var onOpenPair: (() -> Void)?
    private let device: RemoteDevice
    private var plusToken: Int?
    private var proxy: DeviceProxy?
    private var web: WKWebView?
    private var origin = ""
    private var receiver = ""
    private var hello = false
    /// The window the page opened last, until its first navigation is routed (place). It is never shown.
    private var popup: WKWebView?
    private var downloads: [ObjectIdentifier: URL] = [:]
    private var downloadTasks: [ObjectIdentifier: WKDownload] = [:]
    private var exportDirectory: URL?
    private let topBand = UIView()
    private let content = UIView()
    private let spinner = UIActivityIndicatorView(style: .large)
    private var errorPanel: UIView?
    private var dark = false
    private var statusToken: Int?
    private var left = false
    /// 通知のタップで開く会話。ページが立つまで覚えておき、load で ?open= に乗せる（開いたあと開き直しにも効く）。
    private var pendingOpen: String?

    init(hostId: String, via: String = "own", device: RemoteDevice) {
        self.hostId = hostId
        self.via = via
        self.device = device
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override var preferredStatusBarStyle: UIStatusBarStyle { dark ? .lightContent : .darkContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        let isDark = traitCollection.userInterfaceStyle == .dark
        let paper = isDark ? HostViewController.darkPaper : .white
        applyBars(isDark, paper, paper)
        for v in [topBand, content] {
            v.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(v)
        }
        spinner.translatesAutoresizingMaskIntoConstraints = false
        spinner.startAnimating()
        content.addSubview(spinner)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            topBand.topAnchor.constraint(equalTo: view.topAnchor),
            topBand.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            topBand.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            topBand.bottomAnchor.constraint(equalTo: safe.topAnchor),
            content.topAnchor.constraint(equalTo: safe.topAnchor),
            content.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            content.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            spinner.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: content.centerYAnchor),
        ])

        let id = hostId
        statusToken = device.onStatus { [weak self] hid, s in
            guard hid == id else { return }
            DispatchQueue.main.async { self?.pushStatus(s) }
        }
        if let plus = PleiadShell.plus {
            plus.start()
            plusToken = plus.addChangedListener { [weak self] in
                DispatchQueue.main.async { self?.pushAccount() }
            }
        }
        openProxy()
    }

    private func openProxy() {
        errorPanel?.removeFromSuperview()
        errorPanel = nil
        spinner.startAnimating()
        let id = hostId
        HostViewController.worker.async { [weak self, device, via] in
            do {
                let px = try device.open(id, via: via)
                DispatchQueue.main.async { if let self, !self.left { self.showHost(px) } }
            } catch {
                NSLog("Pleiad: open host: %@", String(describing: error))
                DispatchQueue.main.async { self?.showError(ShellTexts.hostOpenFailed) }
            }
        }
    }

    private func closeHost() {
        leave(forget: false)
        if let onClose {
            onClose()
        } else {
            dismiss(animated: true)
        }
    }
    func leave(forget: Bool) {
        if left { return }
        left = true
        teardown()
        let id = hostId
        HostViewController.worker.async { [device] in device.close(id) }
    }

    private func teardown() {
        rows.closeAll()
        if let statusToken { device.offStatus(statusToken) }
        statusToken = nil
        if let plusToken { PleiadShell.plus?.removeChangedListener(plusToken) }
        plusToken = nil
        closePopup()
        for task in downloadTasks.values {
            task.delegate = nil
            task.cancel { _ in }
        }
        downloadTasks.removeAll()
        for file in downloads.values { removeDownload(file) }
        downloads.removeAll()
        clearExport()
        if let w = web {
            w.configuration.userContentController.removeScriptMessageHandler(forName: HostViewController.bridgeName)
            w.stopLoading()
        }
    }

    deinit {
        if let statusToken { device.offStatus(statusToken) }
        if let plusToken { PleiadShell.plus?.removeChangedListener(plusToken) }
    }

    private func showError(_ text: String) {
        guard !left else { return }
        errorPanel?.removeFromSuperview()
        spinner.stopAnimating()
        let label = UILabel()
        label.text = text
        label.numberOfLines = 0
        label.textColor = dark ? .white : .label
        let retry = UIButton(configuration: .plain(), primaryAction: UIAction(title: ShellTexts.retry) { [weak self] _ in
            guard let self else { return }
            if let px = self.proxy {
                self.load(px)
            } else {
                self.openProxy()
            }
        })
        let close = UIButton(configuration: .plain(), primaryAction: UIAction(title: ShellTexts.closeToStart) { [weak self] _ in
            self?.closeHost()
        })
        let panel = UIStackView(arrangedSubviews: [label, retry, close])
        panel.axis = .vertical
        panel.spacing = 12
        panel.backgroundColor = view.backgroundColor
        panel.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(panel)
        errorPanel = panel
        NSLayoutConstraint.activate([
            panel.topAnchor.constraint(equalTo: content.topAnchor, constant: 24),
            panel.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 24),
            panel.trailingAnchor.constraint(equalTo: content.trailingAnchor, constant: -24),
        ])
    }

    private func showHost(_ px: DeviceProxy) {
        proxy = px
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        cfg.preferences.javaScriptCanOpenWindowsAutomatically = false
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = .all
        cfg.userContentController.add(WeakMessageHandler(self), name: HostViewController.bridgeName)
        let w = WKWebView(frame: .zero, configuration: cfg)
        w.navigationDelegate = self
        w.uiDelegate = self
        w.isOpaque = false
        w.backgroundColor = view.backgroundColor
        w.scrollView.contentInsetAdjustmentBehavior = .never
        w.scrollView.showsVerticalScrollIndicator = false
        w.scrollView.showsHorizontalScrollIndicator = false
        w.scrollView.bounces = false
        w.allowsBackForwardNavigationGestures = true
        w.translatesAutoresizingMaskIntoConstraints = false
        content.insertSubview(w, at: 0)
        NSLayoutConstraint.activate([
            w.topAnchor.constraint(equalTo: content.topAnchor),
            w.bottomAnchor.constraint(equalTo: content.bottomAnchor),
            w.leadingAnchor.constraint(equalTo: content.leadingAnchor),
            w.trailingAnchor.constraint(equalTo: content.trailingAnchor),
        ])
        web = w
        load(px)
    }
    private func load(_ px: DeviceProxy, open: ShellBridge.HostOpenTarget? = nil) {
        // 通知のタップは会話を名指す: ページが立つ前に来たものは、読み直しより先にここで 1 回だけ ?open= に乗せる
        var target = open
        if let s = pendingOpen {
            pendingOpen = nil
            target = ShellBridge.HostOpenTarget(sessionId: s)
        }
        guard let w = web, let url = ShellBridge.hostPageUrl(px.url, current: w.url, open: target) else { return }
        errorPanel?.removeFromSuperview()
        errorPanel = nil
        origin = "http://127.0.0.1:\(px.port)"
        receiver = "__plyRemote" + UUID().uuidString.replacingOccurrences(of: "-", with: "")
        hello = false
        let ucc = w.configuration.userContentController
        ucc.removeAllUserScripts()
        if let script = remoteScript() {
            ucc.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        w.load(URLRequest(url: url))
    }

    private func readSavedOpenTarget(_ w: WKWebView, completion: @escaping (ShellBridge.HostOpenTarget?) -> Void) {
        w.evaluateJavaScript(HostViewController.savedOpenScript) { value, _ in
            completion(ShellBridge.savedOpenTarget(value as? String))
        }
    }

    /// ポートが変わる読み直しでは、古いオリジンのページが保存していた会話を新しい URL の既存の open/host に移す。
    private func reloadKeepingPlace(_ px: DeviceProxy) {
        guard let w = web else { return load(px) }
        readSavedOpenTarget(w) { [weak self] target in
            guard let self, !self.left, self.proxy.map({ $0 === px }) == true else { return }
            self.load(px, open: target)
        }
    }

    private func remoteScript() -> String? {
        guard let file = Bundle.main.url(forResource: "pleiad-remote", withExtension: "js"),
              let template = try? String(contentsOf: file, encoding: .utf8) else { return nil }
        let rec = try? device.store.host(hostId, via: via)
        let name = rec.map { $0.label.isEmpty ? $0.hostName : $0.label } ?? ""
        let info: JSON = ["hostId": .string(hostId), "hostName": .string(name), "relay": .string(rec?.relayUrl ?? ""),
                          "device": .string(PleiadShell.deviceName)]
        return ShellBridge.hostScript(template: template, info: info, origin: origin, receiver: receiver)
    }

    private func pushStatus(_ s: LinkStatus) {
        guard hello, let w = web else { return }
        w.evaluateJavaScript(ShellBridge.deliver(receiver: receiver, message: ["type": .string("status"), "status": s.json]))
    }

    private func pushAccount() {
        guard hello, let w = web, PleiadShell.plus != nil else { return }
        w.evaluateJavaScript(ShellBridge.deliver(receiver: receiver, message: ["type": .string("account"), "state": accountState()]))
    }

    /// The Plus state the page may see. A host that is not connected via Plus (an own relay, which may be someone
    /// else's PC) never gets the uid or the email; the plan stays because the side menu shows it.
    private func accountState() -> JSON {
        let state = PleiadShell.plus?.stateJson() ?? .object([:])
        return via == "plus" ? state : state.with("uid", nil).with("email", nil).with("avatarVersion", nil).with("googlePhoto", nil).with("displayName", nil).with("displayNameEditable", nil)
    }

    /// Ask before a Plus account action from a host that is not connected via Plus: such a host may be another
    /// person's PC. `action` runs only when the person says yes; otherwise the page gets `declined`.
    private func confirmPlusAction(_ id: Int?, _ message: String, declined: JSON, action: @escaping () -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: ShellTexts.scanCancel, style: .cancel) { [weak self] _ in self?.replyTo(id, declined) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in action() })
        presentDialog(a) { [weak self] in self?.replyTo(id, declined) }
    }

    /// A rows event-stream message (event, and status for open). Credentials never enter it.
    private func deliverRowsEvent(_ id: Int, _ piece: [String: JSON]) {
        guard !left, hello, let w = web else { return }
        var message = piece
        message["type"] = .string("rows-event")
        message["id"] = .int(Int64(id))
        w.evaluateJavaScript(ShellBridge.deliver(receiver: receiver, message: .object(message)))
    }

    private func replyTo(_ id: Int?, _ result: JSON) {
        guard let id, let w = web else { return }
        w.evaluateJavaScript(ShellBridge.deliver(receiver: receiver, message: ShellBridge.reply(id: id, result: result)))
    }
    func enterBackground() {
        web?.evaluateJavaScript("window.dispatchEvent(new Event('plyremote:stop'))")
    }

    /// 通知のタップが名指した会話を開く: ページが立っていれば出来事で、まだなら load の ?open= に回す。
    func openSession(_ sessionId: String) {
        if sessionId.isEmpty { return }
        guard let w = web else { pendingOpen = sessionId; return }
        let quoted = JSON.string(sessionId).serialized
        w.evaluateJavaScript("window.dispatchEvent(new CustomEvent('plyremote:open', { detail: { sessionId: \(quoted) } }))")
    }

    // 戻ったシーンだけを復帰させる。ポートが移った場合は新しい URL を開く。
    func enterForeground() {
        let id = hostId
        HostViewController.worker.async { [weak self, device] in
            let moved = device.resumeForeground()
            DispatchQueue.main.async {
                guard let self, !self.left, let px = self.proxy, !px.closed else { return }
                if moved.contains(id) { self.reloadKeepingPlace(px) }
                let st = px.link.state
                if st == "offline" || st == "host-offline" { px.retryNow() }
                self.web?.evaluateJavaScript("window.dispatchEvent(new Event('plyremote:start'))")
            }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.webView === web, message.frameInfo.isMainFrame else { return }
        let o = message.frameInfo.securityOrigin
        guard "\(o.protocol)://\(o.host):\(o.port)" == origin, let text = message.body as? String,
              let data = text.data(using: .utf8), let m = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        let reqId = m["id"] as? Int
        switch m["type"] as? String {
        case "hello":
            hello = true
            rows.closeAll()   // a new page: the streams of the one before are not listened to
            if let px = proxy { pushStatus(px.link.status) }
            pushAccount()
        case "retry": proxy?.retryNow()
        case "theme": applyTheme(m)
        case "back": closeHost()
        case "account.state":
            replyTo(reqId, accountState())
        case "account.login":
            guard let plus = PleiadShell.plus else { return replyTo(reqId, ["error": .string("unavailable")]) }
            Task { @MainActor [weak self] in
                let anchor = self?.view.window ?? UIWindow()
                PlusBillingCoordinator.startAuth(plus, anchor: anchor) { ok in
                    self?.replyTo(reqId, ok ? ["ok": .bool(true)] : ["error": .string("unreachable")])
                }
            }
        case "account.logout":
            let run: () -> Void = { [weak self] in
                PleiadShell.plus?.logout()
                self?.replyTo(reqId, ["ok": .bool(true)])
            }
            if via == "plus" { run() } else { confirmPlusAction(reqId, ShellTexts.plusHostLogoutConfirm, declined: ["ok": .bool(false)], action: run) }
        case "account.open":
            guard let urlString = PleiadShell.plus?.profileUrl(), let url = URL(string: urlString) else {
                return replyTo(reqId, ["error": .string("unavailable")])
            }
            UIApplication.shared.open(url) { [weak self] ok in
                self?.replyTo(reqId, ok ? ["ok": .bool(true)] : ["error": .string("unreachable")])
            }
        case "account.billingAction":
            guard let plus = PleiadShell.plus, let uid = plus.currentUid(), let action = m["action"] as? String else {
                return replyTo(reqId, ["result": .string("failed")])
            }
            let run: () -> Void = { [weak self] in
                Task { @MainActor in
                    do {
                        let result = try await PlusBillingCoordinator.runAction(plus, uid: uid, action: action)
                        self?.replyTo(reqId, ["result": .string(result)])
                    } catch {
                        self?.replyTo(reqId, ["result": .string("failed")])
                    }
                }
            }
            if via == "plus" { run() } else { confirmPlusAction(reqId, ShellTexts.plusHostBillingConfirm, declined: ["result": .string("failed")], action: run) }
        case "account.openBilling":
            let index = m["index"] as? Int
            guard let plus = PleiadShell.plus, let uid = plus.currentUid(), let url = plus.billingLink(index) else {
                return replyTo(reqId, ["error": .string("unavailable")])
            }
            let run: () -> Void = { [weak self] in
                UIApplication.shared.open(url) { ok in
                    self?.replyTo(reqId, ok ? ["ok": .bool(true)] : ["error": .string("unreachable")])
                }
            }
            if via == "plus" { run() } else { confirmPlusAction(reqId, ShellTexts.plusHostOpenBillingConfirm, declined: ["error": .string("unavailable")], action: run) }
        // The profile image, only on a host reached through Plus (on another host the page doesn't see this account).
        case "account.avatar.image":
            let version = (m["version"] as? NSNumber)?.int64Value
            guard via == "plus", let plus = PleiadShell.plus, let version else { return replyTo(reqId, ["src": .null]) }
            HostViewController.worker.async { [weak self] in
                let src = plus.avatarImage(plus.currentUid(), version)
                DispatchQueue.main.async { self?.replyTo(reqId, ["src": src.map { JSON.string($0) } ?? JSON.null]) }
            }
        case "account.avatar.set", "account.avatar.google", "account.avatar.delete":
            guard via == "plus", let plus = PleiadShell.plus else { return replyTo(reqId, ["status": .int(403)]) }
            let which = m["type"] as? String, image = m["image"] as? String
            HostViewController.worker.async { [weak self] in
                let uid = plus.currentUid()
                let result = PlusAvatar.result {
                    switch which {
                    case "account.avatar.set": return try plus.avatarSet(uid, image)
                    case "account.avatar.google": return try plus.avatarGoogle(uid)
                    default: return try plus.avatarDelete(uid)
                    }
                }
                DispatchQueue.main.async { self?.replyTo(reqId, result) }
            }
        // The display name, only on a host reached through Plus (as the image). null / empty: back to the account's name.
        case "account.profile.set":
            guard via == "plus", let plus = PleiadShell.plus else { return replyTo(reqId, ["status": .int(403)]) }
            let typed = m["displayName"] as? String
            HostViewController.worker.async { [weak self] in
                let result = PlusProfile.result { try plus.profileSet(plus.currentUid(), typed) }
                DispatchQueue.main.async { self?.replyTo(reqId, result) }
            }
        case "pair.open":
            onOpenPair?()
        // The rows stores (Plus and own relays). The page passes only a store key and a rows path; RowsBridge adds credentials.
        case "rows.stores":
            let target = m["target"] as? String
            HostViewController.rowsCalls.async { [weak self, rows] in
                let stores = rows.keys(target)
                DispatchQueue.main.async { self?.replyTo(reqId, ["stores": .array(stores)]) }
            }
        case "rows.post":
            let key = m["store"] as? String, path = m["path"] as? String, body = m["body"] as? String ?? ""
            HostViewController.rowsCalls.async { [weak self, rows] in
                let reply = rows.post(key, path, body)
                DispatchQueue.main.async { self?.replyTo(reqId, reply) }
            }
        case "rows.events":
            guard let reqId else { return }
            rows.open(reqId, m["store"] as? String, m["path"] as? String) { [weak self] piece in
                DispatchQueue.main.async { self?.deliverRowsEvent(reqId, piece) }
            }
        case "rows.events.close":
            if let reqId { rows.close(reqId) }
        // 通知の帯（web/mobile-notify.mjs）: 帯が殻に状態を聞き、入にする（許可はここで初めて尋ねる）
        case "notify.state": replyAsync(reqId) { done in NotifyControl.state(done) }
        case "notify.enable": replyAsync(reqId) { done in NotifyControl.enable(done) }
        case "notify.dismiss": NotifyControl.dismissBand()
        default: break
        }
    }

    /// ページの ask に、あとから返る答え（Foundation の辞書）で答える（replyTo と同じ { kind: "reply" } の形）。
    private func replyAsync(_ id: Int?, _ body: (@escaping ([String: Any]) -> Void) -> Void) {
        body { [weak self] result in
            DispatchQueue.main.async { self?.replyTo(id, HostViewController.jsonObject(result)) }
        }
    }

    /// Foundation の辞書を remote-core の JSON に（NSNumber は真偽と数を分ける）。
    private static func jsonObject(_ v: Any) -> JSON {
        switch v {
        case let n as NSNumber where CFGetTypeID(n) == CFBooleanGetTypeID(): return .bool(n.boolValue)
        case let n as NSNumber: return n.doubleValue.rounded() == n.doubleValue ? .int(n.int64Value) : .double(n.doubleValue)
        case let s as String: return .string(s)
        case let a as [Any]: return .array(a.map(jsonObject))
        case let o as [String: Any]: return .object(o.mapValues(jsonObject))
        default: return .null
        }
    }
    private func applyBars(_ dark: Bool, _ top: UIColor, _ bottom: UIColor) {
        self.dark = dark
        topBand.backgroundColor = top
        view.backgroundColor = bottom
        web?.backgroundColor = bottom
        setNeedsStatusBarAppearanceUpdate()
    }
    private func applyTheme(_ m: [String: Any]) {
        func color(_ key: String) -> UIColor? {
            ShellBridge.color(m[key] as? String).map { UIColor(red: CGFloat($0.r) / 255, green: CGFloat($0.g) / 255, blue: CGFloat($0.b) / 255, alpha: 1) }
        }
        applyBars(m["dark"] as? Bool ?? dark, color("top") ?? topBand.backgroundColor ?? .white,
                  color("bottom") ?? view.backgroundColor ?? .white)
    }

    private func originOf(_ u: URL) -> String { "\(u.scheme?.lowercased() ?? ""):\u{2f}/\(u.host ?? ""):\(u.port ?? -1)" }
    private func linkTarget(_ u: URL) -> LinkTarget {
        if let isolatedPort = proxy?.isolatedPort, isolatedPort > 0,
           u.scheme == "http", u.host == "localhost", u.port == isolatedPort, u.user == nil, u.password == nil,
           DeviceProxy.isIsolatedPagePath(u.path) { return .blocked }
        return LinkPolicy.classify(scheme: u.scheme, host: u.host, port: u.port, path: u.path, hasUserInfo: u.user != nil || u.password != nil,
                            proxyPort: proxy?.port ?? -1)
    }

    private func openOutside(_ u: URL) {
        switch linkTarget(u) {
        case .external: UIApplication.shared.open(u)
        case .hostOnly: showNotice(ShellTexts.linkHostOnly)
        default: break
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if webView === popup { return decisionHandler(place(webView, action)) }
        guard webView === web, let u = action.request.url else { return decisionHandler(.cancel) }
        if action.shouldPerformDownload {
            return decisionHandler(originOf(u) == origin || u.scheme == "blob" ? .download : .cancel)
        }
        if originOf(u) == origin { return decisionHandler(.allow) }
        let mainFrame = action.targetFrame?.isMainFrame ?? true
        if !mainFrame, let isolatedPort = proxy?.isolatedPort, isolatedPort > 0,
           u.scheme == "http", u.host == "localhost", u.port == isolatedPort, u.user == nil, u.password == nil,
           DeviceProxy.isIsolatedPagePath(u.path) { return decisionHandler(.allow) }
        if !mainFrame, ["about", "blob", "data"].contains(u.scheme?.lowercased() ?? "") { return decisionHandler(.allow) }
        if mainFrame { openOutside(u) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
        if webView === web, (response.isForMainFrame && !response.canShowMIMEType) || disposition.lowercased().hasPrefix("attachment") {
            return decisionHandler(.download)
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if webView === web { spinner.stopAnimating() }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if webView === web { spinner.stopAnimating() }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if webView === web, (error as NSError).code != NSURLErrorCancelled {
            showError(ShellTexts.hostOpenFailed)
        }
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if webView === web, let px = proxy, !left { load(px) } else if webView === popup { closePopup() }
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if webView === popup {
            if let u = action.request.url { webView.load(URLRequest(url: u)) }
            return nil
        }
        guard webView === web, !left else { return nil }
        if let u = action.request.url, !u.absoluteString.isEmpty, u.absoluteString != "about:blank" {
            openOutside(u)
            return nil
        }
        closePopup()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let p = WKWebView(frame: .zero, configuration: configuration)
        p.navigationDelegate = self
        p.uiDelegate = self
        popup = p
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { [weak self, weak p] in
            if let self, let p, self.popup === p { self.closePopup() }
        }
        return p
    }

    func webViewDidClose(_ webView: WKWebView) {
        if webView === popup { closePopup() }
    }
    private func place(_ p: WKWebView, _ action: WKNavigationAction) -> WKNavigationActionPolicy {
        guard let u = action.request.url else { return .cancel }
        if !(action.targetFrame?.isMainFrame ?? true) || u.absoluteString == "about:blank" { return .allow }
        openOutside(u)
        if p === popup {
            DispatchQueue.main.async { [weak self] in if let self, self.popup === p { self.closePopup() } }
        }
        return .cancel
    }
    private func closePopup() {
        guard let p = popup else { return }
        popup = nil
        p.stopLoading()
        p.removeFromSuperview()
    }
    private func showNotice(_ text: String) {
        let label = PaddedLabel()
        label.text = text
        label.numberOfLines = 0
        label.textColor = .white
        label.backgroundColor = UIColor(white: 0.1, alpha: 0.9)
        label.layer.cornerRadius = 10
        label.layer.masksToBounds = true
        label.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: content.centerXAnchor),
            label.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -32),
            label.widthAnchor.constraint(lessThanOrEqualTo: content.widthAnchor, constant: -48),
        ])
        UIView.animate(withDuration: 0.3, delay: 2.5, options: []) { label.alpha = 0 } completion: { _ in label.removeFromSuperview() }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        presentDialog(a) { completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: ShellTexts.scanCancel, style: .cancel) { _ in completionHandler(false) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        presentDialog(a) { completionHandler(false) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        a.addTextField { $0.text = defaultText }
        a.addAction(UIAlertAction(title: ShellTexts.scanCancel, style: .cancel) { _ in completionHandler(nil) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { [weak a] _ in completionHandler(a?.textFields?.first?.text ?? "") })
        presentDialog(a) { completionHandler(nil) }
    }
    private func presentDialog(_ a: UIViewController, otherwise: () -> Void) {
        if left || presentedViewController != nil || view.window == nil { return otherwise() }
        present(a, animated: true)
    }


    // A voice call asks for the microphone (getUserMedia); a channel call for the microphone and the camera. Only for the page
    // this window's own proxy served, in its main frame: iOS then shows its own prompt (NSMicrophoneUsageDescription /
    // NSCameraUsageDescription). Another origin or a subframe is denied; screen sharing never reaches here.
    private static let captureTypes: [WKMediaCaptureType] = [.microphone, .camera, .cameraAndMicrophone]
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let own = "\(origin.protocol)://\(origin.host):\(origin.port)" == self.origin
        decisionHandler(own && frame.isMainFrame && Self.captureTypes.contains(type) ? .grant : .deny)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        downloadTasks[ObjectIdentifier(download)] = download
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        downloadTasks[ObjectIdentifier(download)] = download
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("downloads", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        } catch {
            return completionHandler(nil)
        }
        let name = (suggestedFilename as NSString).lastPathComponent
        let file = dir.appendingPathComponent(name.isEmpty || name == "." || name == ".." ? "download" : name)
        downloads[ObjectIdentifier(download)] = file
        completionHandler(file)
    }

    func downloadDidFinish(_ download: WKDownload) {
        downloadTasks.removeValue(forKey: ObjectIdentifier(download))
        guard let file = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        guard !left, presentedViewController == nil else { return removeDownload(file) }
        exportDirectory = file.deletingLastPathComponent()
        let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
        picker.delegate = self
        present(picker, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloadTasks.removeValue(forKey: ObjectIdentifier(download))
        if let file = downloads.removeValue(forKey: ObjectIdentifier(download)) { removeDownload(file) }
    }

    // 保存・キャンセル後は受信した原本を残さない。保存先は利用者が選んだコピー。
    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { clearExport() }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { clearExport() }

    private func clearExport() {
        if let dir = exportDirectory { try? FileManager.default.removeItem(at: dir) }
        exportDirectory = nil
    }

    private func removeDownload(_ file: URL) { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }

}

/// The host window's rows stores. Credentials stay here: the page sees only opaque store keys, HTTP statuses, JSON bodies
/// and data-event nudges. Which stores a window gets and which paths pass are decided by remote-core's Rows.
/// keys() and post() block (network, the sealed files): call them off the main thread.
private final class RowsBridge {
    private let device: RemoteDevice
    private let hostId: String
    private let via: String
    private let plus: PlusManager?
    private let queue = DispatchQueue(label: "pleiad-rows-streams")   // streams and staleToken live here
    private var streams: [Int: RowsEventStream] = [:]
    /// The events endpoint refused the ID token: the next try takes a fresh one (the page reconnects by itself).
    private var staleToken = false

    init(device: RemoteDevice, hostId: String, via: String, plus: PlusManager?) {
        self.device = device
        self.hostId = hostId
        self.via = via
        self.plus = plus
    }

    private func stores() -> [Rows.Store] {
        let read = try? device.store.hostsWithCredentials(via: "own")
        let state = plus?.stateJson()
        let usable = state?["plus"]?.string == "on" && state?["login"]?.string == "in" && state?["status"]?.string == "plus"
        let window = read?.hosts.first { $0.hostId == hostId && $0.via == via }
        return Rows.stores(window: window, via: via, own: read?.creds ?? [], plusApi: plus?.apiBase ?? "",
                           uid: plus?.currentUid(), plusUsable: usable)
    }

    private func store(_ key: String?) -> Rows.Store? { stores().first { $0.key == key } }

    func keys(_ target: String?) -> [JSON] {
        stores().map { ["key": .string($0.key), "items": .bool(true),
                        "via": .string($0.plus ? "plus" : "own"), "selected": .bool($0.matches(target))] }
    }

    /// POST one rows endpoint. The result is always { status, body }; a transport failure is status 0.
    func post(_ key: String?, _ path: String?, _ body: String) -> JSON {
        func reply(_ status: Int, _ body: String) -> JSON { ["status": .int(Int64(status)), "body": .string(body)] }
        let signedOut = reply(401, "{\"error\":\"UNAUTHORIZED\"}")
        guard let path, Rows.postPath(path) else { return reply(404, "{\"error\":\"NOT_FOUND\"}") }
        guard let store = store(key) else { return reply(501, "{\"error\":\"NO_STORAGE\"}") }
        do {
            let url = try store.url(path)
            if !store.plus {
                let r = try RowsHttp.post(url, headers: store.headers(), body: body)
                return reply(r.status, r.body)
            }
            // another account signed in since the page took the key: never send as them
            guard let plus, let uid = store.uid, let token = try? plus.idTokenForUid(uid) else { return signedOut }
            var r = try RowsHttp.post(url, headers: store.headers(plusToken: token), body: body)
            if r.status == 401, let again = try? plus.idTokenForUid(uid, force: true) {
                r = try RowsHttp.post(url, headers: store.headers(plusToken: again), body: body)
            }
            return reply(r.status, r.body)
        } catch {
            return reply(0, "")
        }
    }

    /// Open the events endpoint. emit receives the messages for the page: open { status }, data and alive (the store's
    /// keepalive: the page gives up on a line that stays silent), then end or error.
    func open(_ id: Int, _ key: String?, _ path: String?, emit: @escaping ([String: JSON]) -> Void) {
        queue.async { [self] in
            streams.removeValue(forKey: id)?.cancel()
            func refuse(_ status: Int64) {
                emit(["event": .string("open"), "status": .int(status)])
                emit(["event": .string("end")])
            }
            guard let path, Rows.eventsPath(path) else { return refuse(404) }
            guard let store = store(key) else { return refuse(501) }
            var token: String?
            if store.plus {
                guard let plus, let uid = store.uid,
                      let fresh = try? plus.idTokenForUid(uid, force: staleToken) else { return refuse(401) }
                token = fresh
                staleToken = false
            }
            let isPlus = store.plus
            do {
                streams[id] = try RowsEventStream(
                    url: store.url(path), headers: store.headers(plusToken: token),
                    onOpen: { [weak self] status in
                        if status == 401, isPlus { self?.queue.async { self?.staleToken = true } }
                        emit(["event": .string("open"), "status": .int(Int64(status))])
                    },
                    onEvent: { data in emit(["event": .string(data ? "data" : "alive")]) },
                    onClose: { error in emit(["event": .string(error == nil ? "end" : "error")]) })
            } catch {
                emit(["event": .string("error")])
            }
        }
    }

    func close(_ id: Int) {
        queue.async { [self] in streams.removeValue(forKey: id)?.cancel() }
    }

    func closeAll() {
        queue.async { [self] in
            streams.values.forEach { $0.cancel() }
            streams.removeAll()
        }
    }
}

private final class WeakMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var target: WKScriptMessageHandler?
    init(_ target: WKScriptMessageHandler) { self.target = target }
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(c, didReceive: message)
    }
}

private final class PaddedLabel: UILabel {
    private let inset = UIEdgeInsets(top: 10, left: 16, bottom: 10, right: 16)
    override func drawText(in rect: CGRect) { super.drawText(in: rect.inset(by: inset)) }
    override var intrinsicContentSize: CGSize {
        let s = super.intrinsicContentSize
        return CGSize(width: s.width + inset.left + inset.right, height: s.height + inset.top + inset.bottom)
    }
}
