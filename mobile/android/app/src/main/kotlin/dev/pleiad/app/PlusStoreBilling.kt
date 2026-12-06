package dev.pleiad.app

import android.app.Activity
import android.content.Context
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import com.revenuecat.purchases.PurchaseParams
import com.revenuecat.purchases.Purchases
import com.revenuecat.purchases.PurchasesConfiguration
import com.revenuecat.purchases.PurchasesErrorCode
import com.revenuecat.purchases.PurchasesException
import com.revenuecat.purchases.PurchasesTransactionException
import com.revenuecat.purchases.awaitLogIn
import com.revenuecat.purchases.awaitLogOut
import com.revenuecat.purchases.awaitOfferings
import com.revenuecat.purchases.awaitPurchase
import com.revenuecat.purchases.awaitRestore
import com.revenuecat.purchases.models.GoogleStoreProduct
import dev.pleiad.app.plus.PlusStorePending
import kotlin.coroutines.resume
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine

/**
 * Process-wide coordinator for RevenueCat store identity & billing actions, shared by the
 * Capacitor shell plugin (PleiadPlusPlugin) and live chat windows (HostActivity).
 */
object PlusStoreBilling {
    private val scope = CoroutineScope(Dispatchers.Main)
    private var configuredKey: String? = null
    private var busy = false

    fun openTab(activity: Activity, url: String, onDone: ((Result<Unit>) -> Unit)? = null) {
        activity.runOnUiThread {
            try {
                CustomTabsIntent.Builder().build().launchUrl(activity, Uri.parse(url))
                onDone?.invoke(Result.success(Unit))
            } catch (e: Exception) {
                onDone?.invoke(Result.failure(e))
            }
        }
    }

    private suspend fun syncStoreIdentity(appContext: Context, plus: PlusManager): Purchases? {
        val cfg = plus.storeBilling()
        val uid = plus.currentUid()
        if (cfg != null && uid != null && !Purchases.isConfigured) {
            Purchases.configure(PurchasesConfiguration.Builder(appContext, cfg.key).appUserID(uid).build())
            configuredKey = cfg.key
        }
        if (!Purchases.isConfigured) return null
        val store = Purchases.sharedInstance
        if (uid == null || cfg == null || cfg.key != configuredKey || (!store.isAnonymous && store.appUserID != uid)) {
            if (!store.isAnonymous) store.awaitLogOut()
        }
        if (uid == null || cfg == null || cfg.key != configuredKey) return null
        if (store.appUserID != uid) store.awaitLogIn(uid)
        return store.takeIf { !it.isAnonymous && it.appUserID == uid && plus.currentUid() == uid }
    }

    fun updateIdentity(appContext: Context, plus: PlusManager) {
        scope.launch {
            if (busy) return@launch
            busy = true
            try {
                do {
                    val identity = plus.currentUid() to plus.storeBilling()
                    syncStoreIdentity(appContext.applicationContext, plus)
                } while (identity != (plus.currentUid() to plus.storeBilling()))
            } catch (_: PurchasesException) {
                // Retried on the next account update or store action.
            } finally {
                busy = false
            }
        }
    }

    fun runAction(activity: Activity, plus: PlusManager, uid: String, action: String?, done: (Result<String>) -> Unit) {
        scope.launch {
            if (uid != plus.currentUid() || busy) {
                done(Result.failure(IllegalStateException("unavailable")))
                return@launch
            }
            busy = true
            try {
                val result = when (action) {
                    "purchase", "restore" -> performStoreAction(activity, plus, uid, action == "purchase")
                    "refresh" -> reconcile(plus, uid, false, false)
                    else -> "failed"
                }
                done(Result.success(if (uid == plus.currentUid()) result else "canceled"))
            } catch (e: PurchasesException) {
                val result = when {
                    uid != plus.currentUid() -> "canceled"
                    e is PurchasesTransactionException && e.userCancelled -> "canceled"
                    e.error.code == PurchasesErrorCode.PurchaseCancelledError -> "canceled"
                    e.error.code == PurchasesErrorCode.ReceiptAlreadyInUseError -> "other"
                    else -> "failed"
                }
                done(Result.success(result))
            } catch (_: Exception) {
                done(Result.success("failed"))
            } finally {
                busy = false
                updateIdentity(activity.applicationContext, plus)
            }
        }
    }

    private suspend fun performStoreAction(activity: Activity, plus: PlusManager, uid: String, purchase: Boolean): String {
        if (!plus.allowsStoreAction(uid, purchase)) return "failed"
        val cfg = plus.storeBilling() ?: return "failed"
        val store = syncStoreIdentity(activity.applicationContext, plus) ?: return "failed"
        if (store.appUserID != uid || plus.storeBilling() != cfg || !plus.allowsStoreAction(uid, purchase)) return "canceled"
        if (!purchase) {
            val restored = store.awaitRestore().entitlements.active.containsKey(cfg.entitlement)
            return reconcile(plus, uid, true, restored)
        }
        val offering = store.awaitOfferings()[cfg.offering] ?: return "failed"
        val pkg = offering.availablePackages.firstOrNull {
            val product = it.product as? GoogleStoreProduct
            product?.basePlanId != null && "${product.productId}:${product.basePlanId}" == cfg.product
        } ?: return "failed"
        if (store.appUserID != uid || plus.storeBilling() != cfg || !plus.allowsStoreAction(uid, true)) return "canceled"
        try {
            store.awaitPurchase(PurchaseParams.Builder(activity, pkg).build())
        } catch (e: PurchasesException) {
            if (e.error.code == PurchasesErrorCode.PaymentPendingError) {
                return reconcile(plus, uid, false, false, PlusStorePending.REPORTED)
            }
            reconcile(plus, uid, false, false, PlusStorePending.CLEARED)
            throw e
        }
        return reconcile(plus, uid, false, true)
    }

    private suspend fun reconcile(
        plus: PlusManager, restoring: Boolean, waiting: Boolean, pending: PlusStorePending = PlusStorePending.UNCHANGED,
    ): String {
        val uid = plus.currentUid() ?: return "canceled"
        return reconcile(plus, uid, restoring, waiting, pending)
    }

    private suspend fun reconcile(
        plus: PlusManager, uid: String, restoring: Boolean, waiting: Boolean, pending: PlusStorePending = PlusStorePending.UNCHANGED,
    ): String {
        val state = suspendCancellableCoroutine<String?> { next -> plus.refreshBilling(uid, pending) { next.resume(it) } }
        if (uid != plus.currentUid()) return "canceled"
        return when {
            state == "restored" -> if (restoring) "restored" else "updated"
            state == "pending" -> "pending"
            waiting && (state == null || state == "none") -> "waiting"
            state == null -> "failed"
            restoring -> "noPurchase"
            else -> "updated"
        }
    }
}
