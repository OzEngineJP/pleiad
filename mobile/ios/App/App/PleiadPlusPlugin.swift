// 殻から Pleiad Plus への橋。同梱の一覧ページだけが見る。
// メソッド: state() · login()（ASWebAuthenticationSession で認証画面を開く; 結果は `state` イベントで届く）·
// logout() · openAccount()。イベント: `state`（state() と同じ形）。ID トークンはネイティブの中に留める。
import Foundation
import UIKit
import AuthenticationServices
import Capacitor
import PleiadRemote
import RevenueCat

@objc(PleiadPlusPlugin)
final class PleiadPlusPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "PleiadPlusPlugin"
    let jsName = "PleiadPlus"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "billingAction", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openBilling", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "state", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "login", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "logout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openAccount", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "avatarSet", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "avatarGoogle", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "avatarDelete", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "avatarImage", returnType: CAPPluginReturnPromise),
    ]

    override func load() {
        PleiadShell.plus?.onChanged = { [weak self] in
            guard let s = PleiadShell.plus?.stateJson() else { return }
            self?.notifyListeners("state", data: ShellBridge.foundationObject(s))
            PleiadShell.device?.retryPausedPlus()
            Task { @MainActor in
                if let plus = PleiadShell.plus { await PlusBillingCoordinator.updateStoreIdentity(plus) }
            }
        }
        PleiadShell.startPlus()
    }

    @objc func state(_ call: CAPPluginCall) {
        guard let s = PleiadShell.plus?.stateJson() else { return call.reject("plus is unavailable", "unavailable") }
        call.resolve(ShellBridge.foundationObject(s))
    }

    @objc func login(_ call: CAPPluginCall) {
        guard let plus = PleiadShell.plus else { return call.reject("plus is unavailable", "unavailable") }
        Task { @MainActor [weak self] in
            let anchor = self?.bridge?.viewController?.view.window ?? UIWindow()
            PlusBillingCoordinator.startAuth(plus, anchor: anchor) { ok in
                if ok { call.resolve() }
                else { call.reject("couldn't open the browser", "unreachable") }
            }
        }
    }

    @objc func logout(_ call: CAPPluginCall) {
        PleiadShell.plus?.logout()
        call.resolve()
    }

    @objc func openAccount(_ call: CAPPluginCall) {
        guard let urlString = PleiadShell.plus?.profileUrl(), let url = URL(string: urlString) else {
            return call.reject("plus is unavailable", "unavailable")
        }
        DispatchQueue.main.async {
            UIApplication.shared.open(url) { ok in
                ok ? call.resolve() : call.reject("couldn't open the browser", "unreachable")
            }
        }
    }

    // ── the profile image: { avatarVersion } or { status } (web/plus-avatar.mjs avatarFailure reads it) ──

    @objc func avatarSet(_ call: CAPPluginCall) {
        let uid = call.getString("uid"), image = call.getString("image")
        avatarCall(call) { try $0.avatarSet(uid, image) }
    }

    @objc func avatarGoogle(_ call: CAPPluginCall) {
        let uid = call.getString("uid")
        avatarCall(call) { try $0.avatarGoogle(uid) }
    }

    @objc func avatarDelete(_ call: CAPPluginCall) {
        let uid = call.getString("uid")
        avatarCall(call) { try $0.avatarDelete(uid) }
    }

    /// { src }: the image as a data: URL, null when it can't be shown (the page keeps the initial).
    @objc func avatarImage(_ call: CAPPluginCall) {
        let uid = call.getString("uid"), version = call.getInt("version").map(Int64.init)
        guard let plus = PleiadShell.plus, let version else { return call.resolve(["src": NSNull()]) }
        DispatchQueue.global(qos: .userInitiated).async {
            let src = plus.avatarImage(uid, version)
            call.resolve(["src": src.map { $0 as Any } ?? NSNull()])
        }
    }

    private func avatarCall(_ call: CAPPluginCall, _ run: @escaping (PlusManager) throws -> Int64?) {
        guard let plus = PleiadShell.plus else { return call.resolve(["status": 0]) }
        DispatchQueue.global(qos: .userInitiated).async {
            call.resolve(ShellBridge.foundationObject(PlusAvatar.result { try run(plus) }))
        }
    }

    @objc func billingAction(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let plus = PleiadShell.plus, let uid = call.getString("uid"), let action = call.getString("action") else {
                return call.reject("billing unavailable", "unavailable")
            }
            do {
                let result = try await PlusBillingCoordinator.runAction(plus, uid: uid, action: action)
                call.resolve(["result": result])
            } catch {
                call.reject("billing unavailable", "unavailable")
            }
        }
    }

    @objc func openBilling(_ call: CAPPluginCall) {
        guard let plus = PleiadShell.plus, let uid = call.getString("uid"), uid == plus.currentUid(),
              let url = plus.billingLink(call.getInt("index")) else { return call.reject("billing unavailable", "unavailable") }
        DispatchQueue.main.async {
            UIApplication.shared.open(url) { ok in
                ok ? call.resolve() : call.reject("couldn't open the browser", "unreachable")
            }
        }
    }
}
