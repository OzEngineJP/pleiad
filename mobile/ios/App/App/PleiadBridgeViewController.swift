import UIKit
import Capacitor
import WebKit
import PleiadRemote

/// 同梱の起動画面だけに Capacitor を渡す。ホストのページは別の WKWebView で開く。
final class PleiadBridgeViewController: CAPBridgeViewController {
    private(set) var hostWindow: HostViewController?

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(PleiadRemotePlugin())
        bridge?.registerPluginInstance(PleiadPlusPlugin())
        // 通知は iOS の対象外。共通の www を変えずに入口を隠す。
        let script = "document.getElementById('notifyOpen')?.setAttribute('hidden', '');"
        webView?.configuration.userContentController.addUserScript(
            WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // 最初のチャットは起動画面（www）が PleiadRemote.boot() で開く。ここでは何も復元しない。
    }

    @discardableResult
    func openHost(_ hostId: String, via: String) -> Bool {
        guard let device = PleiadShell.device, hostWindow == nil, presentedViewController == nil, view.window != nil else { return false }
        let host = HostViewController(hostId: hostId, via: via, device: device)
        hostWindow = host
        host.onLeave = { [weak self, weak host] in
            host?.dismiss(animated: true) { self?.hostWindow = nil }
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
