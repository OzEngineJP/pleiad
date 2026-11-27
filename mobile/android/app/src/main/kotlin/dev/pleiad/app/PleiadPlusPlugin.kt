package dev.pleiad.app

// The shell's bridge to Pleiad Plus (docs/plus.md "Android"). Only the bundled shell page sees it.
// Methods: state() · login() (starts the Custom Tab; the result arrives as the `state` event) · logout() ·
// openAccount(). Event: `state` (same shape as state()). The ID token remains native-only via PlusManager.

import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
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
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import java.util.concurrent.Executors

@CapacitorPlugin(name = "PleiadPlus")
class PleiadPlusPlugin : Plugin() {
    private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "plus-plugin").also { it.isDaemon = true } }
    private val plus get() = (context.applicationContext as PleiadApp).plus

    override fun load() {
        plus.onChanged = {
            notifyListeners("state", JSObject(plus.stateJson().toString()))
            updateStoreIdentity()
            // emit() can run on the caller's thread — load() is called on the main thread (a WebView reload
            // re-runs start() → emit() there). The proxy-table snapshot must not run on the main thread.
            worker.execute { (context.applicationContext as PleiadApp).device.retryPausedPlus() }
        }
        plus.start()
    }

    @PluginMethod
    fun state(call: PluginCall) {
        call.resolve(JSObject(plus.stateJson().toString()))
    }

    @PluginMethod
    fun login(call: PluginCall) {
        worker.execute {
            val lang = context.resources.configuration.locales[0]?.language ?: "en"
            val url = plus.login(lang) ?: run {
                call.reject("plus is unavailable", "unavailable")
                return@execute
            }
            openTab(url, call)
        }
    }

    @PluginMethod
    fun logout(call: PluginCall) {
        worker.execute {
            plus.logout()
            call.resolve()
        }
    }

    @PluginMethod
    fun openAccount(call: PluginCall) {
        worker.execute {
            val url = plus.profileUrl() ?: run {
                call.reject("plus is unavailable", "unavailable")
                return@execute
            }
            openTab(url, call)
        }
    }

    // RevenueCat identity and store actions are serialized on the activity's main thread.
    private val billingScope = CoroutineScope(Dispatchers.Main)
    private var billingBusy = false

    private suspend fun syncStoreIdentity(): Purchases? {
        val cfg = plus.storeBilling()
        val uid = plus.currentUid()
        if (cfg != null && uid != null && !Purchases.isConfigured) {
            Purchases.configure(PurchasesConfiguration.Builder(context.applicationContext, cfg.key).appUserID(uid).build())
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

    private fun updateStoreIdentity() {
        billingScope.launch {
            if (billingBusy) return@launch
            billingBusy = true
            try {
                do {
                    val identity = plus.currentUid() to plus.storeBilling()
                    syncStoreIdentity()
                } while (identity != (plus.currentUid() to plus.storeBilling()))
            }
            catch (_: PurchasesException) { /* The next account update or store action retries. */ }
            finally { billingBusy = false }
        }
    }

    @PluginMethod
    fun billingAction(call: PluginCall) {
        billingScope.launch {
            val uid = call.getString("uid")
            val action = call.getString("action")
            if (uid == null || uid != plus.currentUid() || billingBusy) {
                return@launch call.reject("billing unavailable", "unavailable")
            }
            billingBusy = true
            try {
                val result = when (action) {
                    "purchase", "restore" -> performStoreAction(uid, action == "purchase")
                    "refresh" -> reconcile(uid, false, false)
                    else -> "failed"
                }
                call.resolve(JSObject().put("result", if (uid == plus.currentUid()) result else "canceled"))
            } catch (e: PurchasesException) {
                val result = when {
                    uid != plus.currentUid() -> "canceled"
                    e is PurchasesTransactionException && e.userCancelled -> "canceled"
                    e.error.code == PurchasesErrorCode.PurchaseCancelledError -> "canceled"
                    e.error.code == PurchasesErrorCode.ReceiptAlreadyInUseError -> "other"
                    else -> "failed"
                }
                call.resolve(JSObject().put("result", result))
            } catch (_: Exception) {
                call.resolve(JSObject().put("result", "failed"))
            } finally {
                billingBusy = false
                updateStoreIdentity()
            }
        }
    }

    private suspend fun performStoreAction(uid: String, purchase: Boolean): String {
        if (!plus.allowsStoreAction(uid, purchase)) return "failed"
        val cfg = plus.storeBilling() ?: return "failed"
        val store = syncStoreIdentity() ?: return "failed"
        if (store.appUserID != uid || plus.storeBilling() != cfg || !plus.allowsStoreAction(uid, purchase)) return "canceled"
        if (!purchase) {
            val restored = store.awaitRestore().entitlements.active.containsKey(cfg.entitlement)
            return reconcile(uid, true, restored)
        }
        val offering = store.awaitOfferings()[cfg.offering] ?: return "failed"
        val pkg = offering.availablePackages.firstOrNull {
            val product = it.product as? GoogleStoreProduct
            product?.basePlanId != null && "${product.productId}:${product.basePlanId}" == cfg.product
        } ?: return "failed"
        val host = activity ?: return "failed"
        if (store.appUserID != uid || plus.storeBilling() != cfg || !plus.allowsStoreAction(uid, true)) return "canceled"
        try {
            store.awaitPurchase(PurchaseParams.Builder(host, pkg).build())
        } catch (e: PurchasesException) {
            if (e.error.code == PurchasesErrorCode.PaymentPendingError) {
                return reconcile(uid, false, false, PlusStorePending.REPORTED)
            }
            reconcile(uid, false, false, PlusStorePending.CLEARED)
            throw e
        }
        return reconcile(uid, false, true)
    }

    private suspend fun reconcile(
        uid: String, restoring: Boolean, waiting: Boolean, pending: PlusStorePending = PlusStorePending.UNCHANGED,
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

    @PluginMethod
    fun openBilling(call: PluginCall) {
        val url = if (call.getString("uid") == plus.currentUid()) plus.billingLink(call.getInt("index")) else null
        if (url == null) call.reject("billing unavailable", "unavailable") else openTab(url, call)
    }

    private companion object {
        var configuredKey: String? = null
    }

    private fun openTab(url: String, call: PluginCall) {
        val a = activity ?: run {
            call.reject("no activity", "internal")
            return
        }
        a.runOnUiThread {
            try {
                CustomTabsIntent.Builder().build().launchUrl(a, Uri.parse(url))
                call.resolve()
            } catch (e: Exception) {
                call.reject(e.message ?: "couldn't open the browser", "unreachable")
            }
        }
    }
}
