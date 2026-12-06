import UIKit
import Capacitor
import WebKit
import PleiadRemote

/// 同梱の起動画面だけに Capacitor を渡す。ホストのページは別の WKWebView で開く。
final class PleiadBridgeViewController: CAPBridgeViewController {
    private(set) var hostWindow: HostViewController?
    private(set) var lastOpenedHost: (hostId: String, via: String)?

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(PleiadRemotePlugin())
        bridge?.registerPluginInstance(PleiadPlusPlugin())
        bridge?.registerPluginInstance(QRScannerPlugin())
        // 通知は iOS の対象外。共通の www を変えずに入口を隠す。
        let script = "document.getElementById('notifyOpen')?.setAttribute('hidden', '');"
        webView?.configuration.userContentController.addUserScript(
            WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // 最初のチャットは起動画面（www）が PleiadRemote.boot() で開く。ここでは何も復元しない。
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
    }
}
