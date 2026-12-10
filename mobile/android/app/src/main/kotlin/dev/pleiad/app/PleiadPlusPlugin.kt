package dev.pleiad.app

// The shell's bridge to Pleiad Plus. Only the bundled shell page sees it.
// Methods: state() · login() (starts the Custom Tab; the result arrives as the `state` event) · logout() ·
// openAccount(). Event: `state` (same shape as state()). The ID token remains native-only via PlusManager.

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import dev.pleiad.app.plus.PlusAvatar
import java.util.concurrent.Executors
import org.json.JSONObject

@CapacitorPlugin(name = "PleiadPlus")
class PleiadPlusPlugin : Plugin() {
    private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "plus-plugin").also { it.isDaemon = true } }
    private val plus get() = (context.applicationContext as PleiadApp).plus

    override fun load() {
        plus.onChanged = {
            notifyListeners("state", JSObject(plus.stateJson().toString()))
            PlusStoreBilling.updateIdentity(context, plus)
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

    @PluginMethod
    fun billingAction(call: PluginCall) {
        val uid = call.getString("uid")
        val action = call.getString("action")
        val a = activity
        if (uid == null || a == null) return call.reject("billing unavailable", "unavailable")
        PlusStoreBilling.runAction(a, plus, uid, action) { r ->
            r.onSuccess { result -> call.resolve(JSObject().put("result", result)) }
                .onFailure { call.reject("billing unavailable", "unavailable") }
        }
    }

    @PluginMethod
    fun openBilling(call: PluginCall) {
        val url = if (call.getString("uid") == plus.currentUid()) plus.billingLink(call.getInt("index")) else null
        if (url == null) call.reject("billing unavailable", "unavailable") else openTab(url, call)
    }

    // The profile image (the same Plus calls as the desktop). Each answers { avatarVersion } (null: no image) or
    // { status } (the Plus api's HTTP status; 0 when it could not be reached) — the page maps the status to its message.

    @PluginMethod
    fun avatarSet(call: PluginCall) {
        val uid = call.getString("uid")
        val image = call.getString("image")
        avatarCall(call) { plus.avatarSet(uid, image) }
    }

    @PluginMethod
    fun avatarGoogle(call: PluginCall) {
        val uid = call.getString("uid")
        avatarCall(call) { plus.avatarGoogle(uid) }
    }

    @PluginMethod
    fun avatarDelete(call: PluginCall) {
        val uid = call.getString("uid")
        avatarCall(call) { plus.avatarDelete(uid) }
    }

    /** { src }: the image as a data: URL, or null (the page keeps the initial). */
    @PluginMethod
    fun avatarImage(call: PluginCall) {
        val uid = call.getString("uid")
        val version = (call.data.opt("version") as? Number)?.toLong() ?: 0L
        worker.execute { call.resolve(JSObject().put("src", plus.avatarImage(uid, version) ?: JSONObject.NULL)) }
    }

    private fun avatarCall(call: PluginCall, run: () -> Long?) {
        worker.execute { call.resolve(JSObject(PlusAvatar.result(run).toString())) }
    }

    private fun openTab(url: String, call: PluginCall) {
        val a = activity ?: run {
            call.reject("no activity", "internal")
            return
        }
        PlusStoreBilling.openTab(a, url) { r ->
            r.onSuccess { call.resolve() }
                .onFailure { e -> call.reject(e.message ?: "couldn't open the browser", "unreachable") }
        }
    }
}
