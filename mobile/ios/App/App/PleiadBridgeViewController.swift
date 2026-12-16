import UIKit
import Capacitor
import WebKit
import PleiadRemote

/// 同梱の起動画面だけに Capacitor を渡す。ホストのページは別の WKWebView で開く。
final class PleiadBridgeViewController: CAPBridgeViewController {
    /// SwiftUI owns the window now; the one shell scene registers its bridge here so app-level callbacks can find it.
    private(set) static weak var active: PleiadBridgeViewController?
    private static var pendingNotification: (hostId: String, session: String)?
    private static var pendingLink: URL?

    static func openNotification(hostId: String, session: String) {
        if let active {
            active.openNotification(hostId: hostId, session: session)
        } else {
            pendingNotification = (hostId, session)
        }
    }

    static func offerLink(_ url: URL) {
        if let active {
            active.offerLink(url)
        } else {
            pendingLink = url
        }
    }

    private(set) var hostWindow: HostViewController?
    private(set) var lastOpenedHost: (hostId: String, via: String)?
    /// 通知のタップの行き先（開いてからその会話を渡す）。窓の交代のあいだ覚えておく。
    private var notifyTarget: (hostId: String, session: String)?

    override func capacitorDidLoad() {
        Self.active = self
        if let pending = Self.pendingNotification {
            Self.pendingNotification = nil
            openNotification(hostId: pending.hostId, session: pending.session)
        }
        bridge?.registerPluginInstance(PleiadRemotePlugin())
        bridge?.registerPluginInstance(PleiadPlusPlugin())
        bridge?.registerPluginInstance(QRScannerPlugin())
        if let pending = Self.pendingLink {
            Self.pendingLink = nil
            offerLink(pending)
        }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // 最初のチャットは起動画面（www）が PleiadRemote.boot() で開く。ここでは何も復元しない。
        // ただし、通知のタップで起こされたときは、その行き先を先に開く（boot は開いた窓があれば何もしない）。
        if notifyTarget != nil { openNotifyTarget() }
    }

    func closeHostWindow(notifyClosed: Bool = false, completion: (() -> Void)? = nil) {
        guard let host = hostWindow else {
            completion?()
            return
        }
        hostWindow = nil
        host.leave(forget: false)
        host.dismiss(animated: true) {
            if notifyClosed { PleiadRemotePlugin.notifyHostClosed() }
            completion?()
        }
    }

    @discardableResult
    func openHost(_ hostId: String, via: String) -> Bool {
        guard let device = PleiadShell.device, hostWindow == nil, presentedViewController == nil, view.window != nil else { return false }
        lastOpenedHost = (hostId, via)
        let host = HostViewController(hostId: hostId, via: via, device: device)
        hostWindow = host
        host.onClose = { [weak self] in
            self?.closeHostWindow(notifyClosed: true)
        }
        host.onOpenPair = { [weak self] in
            self?.closeHostWindow(notifyClosed: false) {
                PleiadRemotePlugin.offerOpenPair()
            }
        }
        present(host, animated: true)
        return true
    }

    /// 通知のタップ（AppDelegate から）: そのホストの窓を開き、名指しの会話を渡す（web/mobile-notify.mjs の行き先）。
    func openNotification(hostId: String, session: String) {
        notifyTarget = (hostId, session)
        if hostWindow?.hostId == hostId {   // 同じホストの窓が開いていれば、それに渡すだけ
            notifyTarget = nil
            hostWindow?.openSession(session)
            return
        }
        if hostWindow != nil {   // 別ホストの窓は畳んでから開き直す
            closeHostWindow(notifyClosed: false) { [weak self] in self?.openNotifyTarget() }
        } else {
            openNotifyTarget()
        }
    }

    private func openNotifyTarget() {
        guard let t = notifyTarget else { return }
        guard let device = PleiadShell.device, hostWindow == nil, presentedViewController == nil, view.window != nil else { return }
        notifyTarget = nil
        guard let via = HostRoute.reopen(t.hostId, (try? device.store.hosts()) ?? []),
              openHost(t.hostId, via: via) else { return }
        hostWindow?.openSession(t.session)
    }

    func offerLink(_ url: URL) {
        // Pleiad Plus ログインの戻り道（ASWebAuthenticationSession が届かないときのフォールバックでもある）。
        // state の検証は PlusManager の中で行う。
        if ShellBridge.isAuthLink(scheme: url.scheme, host: url.host) {
            PleiadShell.plus?.onAuthLink(url.absoluteString)
            return
        }
        // OS のカメラなどから開かれた pleiad://pair?... は登録確認画面へ着地する。
        if ShellBridge.isPairLink(scheme: url.scheme, host: url.host) {
            let raw = url.absoluteString
            if hostWindow != nil {
                closeHostWindow(notifyClosed: false) {
                    PleiadRemotePlugin.offerLink(raw)
                }
            } else {
                PleiadRemotePlugin.offerLink(raw)
            }
            return
        }
        // pleiad://plus/enable|disable: この端末の入口の印
        if url.scheme?.lowercased() == "pleiad", url.host?.lowercased() == "plus" {
            switch url.path.hasSuffix("/") ? String(url.path.dropLast()) : url.path {
            case "/enable": PleiadShell.plus?.setEntrance(true)
            case "/disable": PleiadShell.plus?.setEntrance(false)
            default: break   // その他の pleiad://plus/… は無視
            }
            return
        }
        // pleiad://open?h=<hostId>&s=<会話>: 通知と同じ行き先（タップの経路は AppDelegate → openNotification）
        if url.scheme?.lowercased() == "pleiad", url.host?.lowercased() == "open" {
            let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            if let h = q.first(where: { $0.name == "h" })?.value, !h.isEmpty {
                openNotification(hostId: h, session: q.first(where: { $0.name == "s" })?.value ?? "")
            }
            return
        }
    }
}
