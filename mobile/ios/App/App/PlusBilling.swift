// RevenueCat identity & store billing coordinator shared between PleiadPlusPlugin and live HostViewController.
import AuthenticationServices
import Foundation
import UIKit
import PleiadRemote
import RevenueCat

enum PlusBillingCoordinator {
    @MainActor private static var configuredKey: String?
    @MainActor private static var billingBusy = false
    @MainActor private static var authSession: ASWebAuthenticationSession?
    @MainActor private static var loginSeq = 0

    @MainActor
    static func startAuth(_ plus: PlusManager, anchor: ASPresentationAnchor, done: @escaping (Bool) -> Void) {
        let lang = NSLocale.preferredLanguages.first ?? "en"
        plus.login(lang: lang) { urlString in
            DispatchQueue.main.async {
                guard let urlString, let url = URL(string: urlString) else {
                    return done(false)
                }
                authSession?.cancel()
                loginSeq += 1
                let seq = loginSeq
                let provider = WindowAnchorProvider(anchor: anchor)
                let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "pleiad") { callback, error in
                    DispatchQueue.main.async {
                        guard loginSeq == seq else { return }
                        authSession = nil
                        _ = provider
                        if let callback {
                            plus.onAuthLink(callback.absoluteString)
                        } else if let err = error as? ASWebAuthenticationSessionError, err.code == .canceledLogin {
                            plus.cancelLogin()
                        } else if let error {
                            NSLog("Pleiad: auth session: %@", error.localizedDescription)
                            plus.onAuthLink("pleiad://auth?error=failed")
                        }
                    }
                }
                session.presentationContextProvider = provider
                session.prefersEphemeralWebBrowserSession = false
                authSession = session
                if session.start() {
                    done(true)
                } else {
                    authSession = nil
                    plus.cancelLogin()
                    done(false)
                }
            }
        }
    }

    @MainActor
    static func updateStoreIdentity(_ plus: PlusManager) async {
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

    @MainActor
    static func runAction(_ plus: PlusManager, uid: String, action: String) async throws -> String {
        guard uid == plus.currentUid(), !billingBusy else {
            throw NSError(domain: "PlusBilling", code: 1, userInfo: [NSLocalizedDescriptionKey: "unavailable"])
        }
        billingBusy = true
        defer {
            billingBusy = false
            Task { @MainActor in await updateStoreIdentity(plus) }
        }
        var result: String
        do {
            switch action {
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
        return uid == plus.currentUid() ? result : "canceled"
    }

    @MainActor
    private static func syncStoreIdentity(_ plus: PlusManager) async throws -> Purchases? {
        let cfg = plus.storeBilling()
        let uid = plus.currentUid()
        if let cfg, let uid, !Purchases.isConfigured {
            Purchases.configure(withAPIKey: cfg.key, appUserID: uid)
            configuredKey = cfg.key
        }
        guard Purchases.isConfigured else { return nil }
        let store = Purchases.shared
        if uid == nil || cfg == nil || cfg?.key != configuredKey || (!store.isAnonymous && store.appUserID != uid) {
            if !store.isAnonymous { _ = try await store.logOut() }
        }
        guard let uid, let cfg, cfg.key == configuredKey else { return nil }
        if store.appUserID != uid { _ = try await store.logIn(uid) }
        return !store.isAnonymous && store.appUserID == uid && plus.currentUid() == uid ? store : nil
    }

    @MainActor
    private static func performStoreAction(_ plus: PlusManager, _ uid: String, purchase: Bool) async throws -> String {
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

    private static func reconcile(_ plus: PlusManager, _ uid: String, restoring: Bool, waiting: Bool,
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
}

private final class WindowAnchorProvider: NSObject, ASWebAuthenticationPresentationContextProviding {
    private let anchor: ASPresentationAnchor
    init(anchor: ASPresentationAnchor) { self.anchor = anchor }
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { anchor }
}
