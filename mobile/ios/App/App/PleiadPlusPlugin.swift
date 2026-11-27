// 殻から Pleiad Plus への橋（docs/plus.md「iOS」。Android の PleiadPlusPlugin.kt）。同梱の一覧ページだけが見る。
// メソッド: state() · login()（ASWebAuthenticationSession で認証画面を開く; 結果は `state` イベントで届く）·
// logout() · openAccount()。イベント: `state`（state() と同じ形）。ID トークンはネイティブの中に留める。
import Foundation
import UIKit
import AuthenticationServices
import Capacitor
import PleiadRemote
import RevenueCat

@objc(PleiadPlusPlugin)
final class PleiadPlusPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    let identifier = "PleiadPlusPlugin"
    let jsName = "PleiadPlus"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "billingAction", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openBilling", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "state", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "login", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "logout", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openAccount", returnType: CAPPluginReturnPromise),
    ]

    // main だけが触る
    private var authSession: ASWebAuthenticationSession?
    private var loginSeq = 0

    override func load() {
        PleiadShell.plus?.onChanged = { [weak self] in
            guard let s = PleiadShell.plus?.stateJson() else { return }
            self?.notifyListeners("state", data: ShellBridge.foundationObject(s))
            PleiadShell.device?.retryPausedPlus()
            Task { @MainActor [weak self] in
                if let plus = PleiadShell.plus { await self?.updateStoreIdentity(plus) }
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
        let lang = NSLocale.preferredLanguages.first ?? "en"
        plus.login(lang: lang) { [weak self] urlString in
            DispatchQueue.main.async {
                guard let self, let urlString, let url = URL(string: urlString) else {
                    return call.reject("plus is unavailable", "unavailable")
                }
                self.present(url, plus: plus, call: call)
            }
        }
    }

    /// main で呼ぶ。前の試行のセッションは閉じ、その知らせは数に合わないので捨てる（新しい試行の pending を消さない）。
    private func present(_ url: URL, plus: PlusManager, call: CAPPluginCall) {
        authSession?.cancel()
        loginSeq += 1
        let seq = loginSeq
        // callbackURLScheme "pleiad": 認証画面が pleiad://auth に飛ぶとセッションが URL を受け取って閉じる。
        // Safari とクッキーを共有する（アカウントの画面でログイン済みならそのまま）。
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "pleiad") { [weak self] callback, error in
            DispatchQueue.main.async {
                guard let self, self.loginSeq == seq else { return }
                self.authSession = nil
                if let callback {
                    plus.onAuthLink(callback.absoluteString)
                } else if let err = error as? ASWebAuthenticationSessionError, err.code == .canceledLogin {
                    plus.cancelLogin()   // 閉じられた: 画面を「ログイン」に戻す
                } else if let error {
                    NSLog("Pleiad: auth session: %@", error.localizedDescription)
                    plus.onAuthLink("pleiad://auth?error=failed")
                }
            }
        }
        session.presentationContextProvider = self
        session.prefersEphemeralWebBrowserSession = false
        authSession = session
        if session.start() {
            call.resolve()
        } else {
            authSession = nil
            plus.cancelLogin()
            call.reject("couldn't open the browser", "unreachable")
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

    // The SDK is process-wide. Keep identity changes and purchases on the main actor.
    @MainActor private static var configuredKey: String?
    @MainActor private var billingBusy = false

    @MainActor private func syncStoreIdentity(_ plus: PlusManager) async throws -> Purchases? {
        let cfg = plus.storeBilling()
        let uid = plus.currentUid()
        if let cfg, let uid, !Purchases.isConfigured {
            Purchases.configure(withAPIKey: cfg.key, appUserID: uid)
            Self.configuredKey = cfg.key
        }
        guard Purchases.isConfigured else { return nil }
        let store = Purchases.shared
        if uid == nil || cfg == nil || cfg?.key != Self.configuredKey || (!store.isAnonymous && store.appUserID != uid) {
            if !store.isAnonymous { _ = try await store.logOut() }
        }
        guard let uid, let cfg, cfg.key == Self.configuredKey else { return nil }
        if store.appUserID != uid { _ = try await store.logIn(uid) }
        return !store.isAnonymous && store.appUserID == uid && plus.currentUid() == uid ? store : nil
    }

    @MainActor private func updateStoreIdentity(_ plus: PlusManager) async {
        guard !billingBusy else { return }
        billingBusy = true
        defer { billingBusy = false }
        var uid: String?
        var config: PlusManager.StoreBilling?
        repeat {
            uid = plus.currentUid()
            config = plus.storeBilling()
            _ = try? await syncStoreIdentity(plus)
        } while uid != plus.currentUid() || config != plus.storeBilling()
    }

    @objc func billingAction(_ call: CAPPluginCall) {
        Task { @MainActor in
            guard let plus = PleiadShell.plus, let uid = call.getString("uid"), uid == plus.currentUid(), !billingBusy else {
                return call.reject("billing unavailable", "unavailable")
            }
            billingBusy = true
            var result: String
            do {
                switch call.getString("action") {
                case "purchase": result = try await performStoreAction(plus, uid, purchase: true)
                case "restore": result = try await performStoreAction(plus, uid, purchase: false)
                case "refresh": result = await reconcile(plus, uid, restoring: false, waiting: false)
                default: result = "failed"
                }
            } catch {
                switch (error as NSError).asErrorCode {
                case .purchaseCancelledError: result = "canceled"
                case .receiptAlreadyInUseError, .receiptInUseByOtherSubscriberError: result = "other"
                default: result = "failed"
                }
            }
            call.resolve(["result": uid == plus.currentUid() ? result : "canceled"])
            billingBusy = false
            await updateStoreIdentity(plus)
        }
    }

    @MainActor private func performStoreAction(_ plus: PlusManager, _ uid: String, purchase: Bool) async throws -> String {
        guard plus.allowsStoreAction(uid, purchase: purchase), let cfg = plus.storeBilling(),
              let store = try await syncStoreIdentity(plus), store.appUserID == uid, plus.storeBilling() == cfg,
              plus.allowsStoreAction(uid, purchase: purchase) else { return "failed" }
        if !purchase {
            let info = try await store.restorePurchases()
            return await reconcile(plus, uid, restoring: true, waiting: info.entitlements.active[cfg.entitlement] != nil)
        }
        let offerings = try await store.offerings()
        guard let pkg = offerings.offering(identifier: cfg.offering)?.availablePackages.first(where: {
            $0.storeProduct.productIdentifier == cfg.product
        }) else { return "failed" }
        guard store.appUserID == uid, plus.storeBilling() == cfg, plus.allowsStoreAction(uid, purchase: true) else { return "canceled" }
        do {
            let result = try await store.purchase(package: pkg)
            if !result.userCancelled { return await reconcile(plus, uid, restoring: false, waiting: true) }
        } catch {
            if (error as NSError).asErrorCode == .paymentPendingError {
                return await reconcile(plus, uid, restoring: false, waiting: false, pending: .reported)
            }
            _ = await reconcile(plus, uid, restoring: false, waiting: false, pending: .cleared)
            throw error
        }
        _ = await reconcile(plus, uid, restoring: false, waiting: false, pending: .cleared)
        return "canceled"
    }

    private func reconcile(_ plus: PlusManager, _ uid: String, restoring: Bool, waiting: Bool,
                           pending: PlusStorePending = .unchanged) async -> String {
        let state: String? = await withCheckedContinuation {
            next in plus.refreshBilling(uid, pending: pending) { next.resume(returning: $0) }
        }
        if uid != plus.currentUid() { return "canceled" }
        if state == "restored" { return restoring ? "restored" : "updated" }
        if state == "pending" { return "pending" }
        if waiting && (state == nil || state == "none") { return "waiting" }
        if state == nil { return "failed" }
        return restoring ? "noPurchase" : "updated"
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

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? UIWindow()
    }
}
