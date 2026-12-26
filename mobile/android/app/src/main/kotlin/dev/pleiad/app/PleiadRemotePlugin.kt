package dev.pleiad.app

import android.content.Intent
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.PermissionState
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import dev.pleiad.app.remote.LinkStatus
import dev.pleiad.app.remote.LocalNetwork
import dev.pleiad.app.remote.PairError
import dev.pleiad.app.remote.Pairing
import dev.pleiad.app.remote.PairingCodec
import dev.pleiad.app.remote.HostCreds
import dev.pleiad.app.remote.HostRoute
import dev.pleiad.app.plus.InitialHost
import dev.pleiad.app.plus.MobileCloudHost
import dev.pleiad.app.plus.PlusAdmission
import dev.pleiad.app.plus.PlusApiError
import dev.pleiad.app.plus.PlusHost
import dev.pleiad.app.plus.PlusHostList
import java.util.concurrent.Executors

/**
 * The host list's bridge to the device side (only the bundled shell page sees it; host pages never do).
 * Errors are rejected with a stable `code` (payload, relay-url, denied, expired, ticket, rate, host-offline, offline,
 * cancelled, aborted, timeout, handshake, bad-response, storage, unknown-host, plus-unpaired, plus-reapprove, plus-no-relay,
 * plus-paused, revoked);
 * the page translates them.
 * Events: `status` { hostId, state, ... }, `pairCode` { code } (admit() and boot()), `pairLink` {} (then call takePairLink()).
 */
@CapacitorPlugin(
    name = "PleiadRemote",
    permissions = [Permission(alias = "notifications", strings = [android.Manifest.permission.POST_NOTIFICATIONS])],
)
class PleiadRemotePlugin : Plugin() {
    companion object {
        private val worker = Executors.newCachedThreadPool { r -> Thread(r, "pleiad-plugin").also { it.isDaemon = true } }
        @Volatile private var instance: PleiadRemotePlugin? = null
        @Volatile private var pendingLink: String? = null
        @Volatile private var pendingOpenPair = false
        private const val OWN_FALLBACK_PROBE_MS = 2_500L
        private const val CLOUD_WAIT_DEADLINE_MS = 100_000L

        fun offerLink(payload: String) {
            pendingLink = payload
            instance?.notifyListeners("pairLink", JSObject())   // the page then calls takePairLink()
        }

        fun offerOpenPair() {
            pendingOpenPair = true
            instance?.notifyListeners("openPair", JSObject())
        }

        fun notifyHostClosed() {
            instance?.notifyListeners("hostClosed", JSObject())
        }
    }

    private val device get() = (context.applicationContext as PleiadApp).device

    /** Worker thread only: LocalNetwork may resolve the relay name (DNS). Every caller runs inside bg { }. */
    private fun ensureLocalNetworkIfNeeded(relayUrl: String?) {
        if (LocalNetwork.isLocalNetworkUrl(relayUrl)) {
            (activity as? MainActivity)?.ensureLocalNetworkAccessBeforeConnect()
        }
    }
    @Volatile private var pairing: Pairing? = null
    private var permissionCallback: ((Boolean) -> Unit)? = null
    private val statusListener: (String, LinkStatus) -> Unit = { hostId, s ->
        notifyListeners("status", JSObject(s.toJson().put("hostId", hostId).toString()))
    }

    override fun load() {
        instance = this
        device.onStatus(statusListener)
    }

    override fun handleOnDestroy() {
        device.offStatus(statusListener)
        if (instance === this) instance = null
    }

    private fun bg(call: PluginCall, fn: () -> Unit) = worker.execute {
        try { fn() } catch (e: PairError) {
            call.reject(e.message, e.code, JSObject().put("detail", e.detail).put("closeCode", e.closeCode))
        } catch (e: IllegalArgumentException) {
            call.reject(e.message, if (e.message == "unknown-host") "unknown-host" else "internal")
        } catch (e: java.security.GeneralSecurityException) {
            call.reject(e.message, "storage")
        } catch (e: Exception) {
            call.reject(e.message ?: e.toString(), "internal")
        }
    }

    @PluginMethod
    fun info(call: PluginCall) = bg(call) {
        call.resolve(
            JSObject()
                .put("deviceName", (context.applicationContext as PleiadApp).deviceName())
                .put("app", BuildConfig.VERSION_NAME)
                .put("encrypted", device.store.encrypted),
        )
    }

    @PluginMethod
    fun list(call: PluginCall) = bg(call) {
        val app = context.applicationContext as PleiadApp
        val plusState = app.plus.stateJson()
        val usePlus = plusState.optString("plus") == "on" && plusState.optString("login") == "in" && plusState.optString("status") == "plus"
        val fetched = if (usePlus) app.plus.fetchHosts() else app.plus.cachedHosts()
        app.plus.currentRelayUrl()?.let {
            device.updatePlusRelay(it)
            app.notifyHub.plusRelayChanged()
        }
        // A PC gone from the Plus ledger read just now is forgotten here too (not when the read failed). Its own-relay pairing stays.
        val ledgerRead = usePlus && fetched.read
        if (ledgerRead) {
            val gone = PlusHostList.gone(device.store.hosts(), fetched.hosts)
            for (rec in gone) {
                device.remove(rec.hostId, "plus")
            }
            if (gone.isNotEmpty()) app.notifyHub.hostsChanged()
        }
        // One row per host; `via` is the route a tap opens with (PlusHostList.combine), `both` that the device is paired each way.
        val rows = PlusHostList.combine(device.store.hosts(), fetched.hosts, (usePlus && fetched.error != "no-relay") || fetched.error == "signed-out", device.connectedVia(), ledgerRead)
        val arr = JSArray()
        for (row in rows) {
            val h = row.record
            val plusHost = row.plus
            val hostId = h?.hostId ?: plusHost?.hostId ?: continue
            val other = if (row.both) device.store.host(hostId, if (row.via == "own") "plus" else "own") else null
            val o = JSObject((h?.toPublicJson() ?: org.json.JSONObject()).toString())
            o.put("hostId", hostId)
            o.put("hostName", h?.label?.takeIf { it.isNotEmpty() }
                ?: other?.label?.takeIf { it.isNotEmpty() }
                ?: device.store.host(hostId, "own")?.label?.takeIf { it.isNotEmpty() }
                ?: plusHost?.name ?: h?.hostName.orEmpty())
            o.put("via", row.via)
            o.put("both", row.both)
            o.put("lastConnectedAt", listOfNotNull(h?.lastConnectedAt, other?.lastConnectedAt).maxOrNull() ?: org.json.JSONObject.NULL)
            if (row.online != null) o.put("online", row.online)
            // Only a proxy on the row's route speaks for it: an own window's state must not show on a Plus row, nor the reverse.
            val st = device.proxy(hostId)?.takeIf { it.creds.via == row.via }?.link?.status
            // A Plus row the host has not allowed yet ("unpaired") or wants allowed again ("reapprove"):
            // tapping it asks on the host's screen (admit()) instead of opening.
            val plusRec = if (row.via == "plus") device.store.host(hostId, "plus") else null
            val idle = when {
                row.via == "plus" && plusRec?.reapproveAt != null -> "reapprove"
                h?.revokedAt != null && h.via == row.via -> "revoked"
                row.via == "plus" && device.store.credentials(hostId, "plus") == null -> "unpaired"
                else -> "closed"
            }
            o.put("state", st?.state ?: idle)
            o.put("open", st != null)
            arr.put(o)
        }
        call.resolve(JSObject().put("hosts", arr).put("plusError", if (usePlus) fetched.error ?: org.json.JSONObject.NULL else org.json.JSONObject.NULL))
    }

    /** Check a pasted / scanned payload before pairing (for the confirmation step). */
    @PluginMethod
    fun parse(call: PluginCall) = bg(call) {
        val o = PairingCodec.parse(call.getString("payload"))
        val known = device.store.host(o.hostId) != null
        call.resolve(JSObject().put("hostId", o.hostId).put("hostName", PairingCodec.cleanLabel(o.hostName)).put("relayUrl", o.relayUrl).put("known", known))
    }

    /** Resolves when the host approved. `pairCode` is emitted as soon as the confirmation code is known. */
    @PluginMethod(returnType = PluginMethod.RETURN_PROMISE)
    fun pair(call: PluginCall) {
        val payload = call.getString("payload") ?: return call.reject("payload", "payload")
        val handle = Pairing()
        pairing?.cancel()
        pairing = handle
        bg(call) {
            try {
                ensureLocalNetworkIfNeeded(PairingCodec.parse(payload).relayUrl)
                val rec = device.pair(payload, { code -> notifyListeners("pairCode", JSObject().put("code", code)) }, handle)
                (context.applicationContext as PleiadApp).notifyHub.hostsChanged()
                call.resolve(JSObject().put("host", JSObject(rec.toPublicJson().toString())))
            } finally {
                if (pairing === handle) pairing = null
            }
        }
    }

    /**
     * Ask a Plus host to allow this device: the host shows its approval window with the same confirmation code,
     * emitted here as `pairCode`. Resolves when the person on the host's screen allowed it; cancelPair() aborts.
     */
    @PluginMethod(returnType = PluginMethod.RETURN_PROMISE)
    fun admit(call: PluginCall) {
        val hostId = call.getString("hostId") ?: return call.reject("hostId", "unknown-host")
        val handle = Pairing()
        pairing?.cancel()
        pairing = handle
        bg(call) {
            try {
                val app = context.applicationContext as PleiadApp
                val host = app.plus.cachedHosts().hosts.find { it.hostId == hostId } ?: throw IllegalArgumentException("unknown-host")
                // the ticket call refreshes the ID token itself on a 401; the person is waiting, so no forced refresh first
                val token = app.plus.idToken() ?: throw PairError("plus-signed-out")
                val relay = app.plus.currentRelayUrl() ?: throw PairError("unreachable")
                val uid = app.plus.currentUid()
                val rec = device.admitPlus(hostId, PlusAdmission.MODE_PAIR, uid) { kp ->
                    PlusAdmission.admit(host, relay, token, kp, app.deviceName(), BuildConfig.VERSION_NAME, mode = PlusAdmission.MODE_PAIR,
                        onCode = { code -> notifyListeners("pairCode", JSObject().put("code", code)) }, handle = handle,
                        ticket = { app.plus.deviceTicket(hostId, kp) }).copy(uid = uid)
                }
                app.notifyHub.hostsChanged()
                call.resolve(JSObject().put("host", JSObject(rec.toPublicJson().toString())))
            } finally {
                if (pairing === handle) pairing = null
            }
        }
    }

    @PluginMethod
    fun cancelPair(call: PluginCall) {
        pairing?.cancel()
        pairing = null
        call.resolve()
    }


    /** Open hostId in the host WebView. Returns the route used. Blocking: call from the worker. */
    private fun openHostNow(hostId: String, requested: String? = null): String {
        val app = context.applicationContext as PleiadApp
        val state = app.plus.stateJson()
        val listed = app.plus.cachedHosts().hosts.find { it.hostId == hostId }
        val plusVisible = state.optString("plus") == "on" && state.optString("login") == "in" && state.optString("status") == "plus"
        val hasOwn = device.store.credentials(hostId, "own") != null
        val hasPlus = plusVisible && (device.store.host(hostId, "plus") != null || listed != null)
        val via = requested?.takeIf { (it == "own" && hasOwn) || (it == "plus" && hasPlus) }
            ?: HostRoute.choose(hasOwn, hasPlus, listed?.online, device.connectedVia()[hostId])
            ?: throw IllegalArgumentException("unknown-host")
        val current = device.proxy(hostId)?.link?.status
        if (via == "plus" && current?.state == "signed-out") throw PairError("plus-signed-out")
        if (via == "plus" && current?.state == "blocked") throw PairError("plus-no-relay")
        if (via == "plus" && current?.state == "limit") throw PairError("plus-limit")
        if (via == "plus" && current?.state == "update") throw PairError("plus-update")
        if (via == "plus" && current?.state == "removed") throw PairError("plus-removed")
        val creds = device.store.credentials(hostId, via) ?: throw IllegalArgumentException("unknown-host")
        if (via == "own") ensureLocalNetworkIfNeeded(creds.relayUrl)
        device.open(hostId, via)
        startHost(hostId, via)
        return via
    }

    private fun startHost(hostId: String, via: String) {
        val app = context.applicationContext as PleiadApp
        app.lastOpenedHost = hostId to via
        val i = Intent(context, HostActivity::class.java).putExtra(HostActivity.EXTRA_HOST_ID, hostId).putExtra(HostActivity.EXTRA_VIA, via)
        activity.runOnUiThread { activity.startActivity(i) }
    }

    /** Admit this device to a PC on the Plus ledger, showing the same approval code. Cancellable via cancelPair(). */
    private fun admitPc(host: PlusHost) {
        val app = context.applicationContext as PleiadApp
        val token = app.plus.idToken() ?: throw PairError("plus-signed-out")
        val relay = app.plus.currentRelayUrl() ?: throw PairError("unreachable")
        val uid = app.plus.currentUid()
        val handle = Pairing()
        pairing?.cancel()
        pairing = handle
        try {
            device.admitPlus(host.hostId, PlusAdmission.MODE_PAIR, uid) { kp ->
                PlusAdmission.admit(host, relay, token, kp, app.deviceName(), BuildConfig.VERSION_NAME, mode = PlusAdmission.MODE_PAIR,
                    onCode = { code -> notifyListeners("pairCode", JSObject().put("code", code)) }, handle = handle,
                    ticket = { app.plus.deviceTicket(host.hostId, kp) }).copy(uid = uid)
            }
        } finally {
            if (pairing === handle) pairing = null
        }
    }

    /** Wait briefly for an own-relay proxy to connect before falling through to cloud. */
    private fun probeOwnProxy(hostId: String): Boolean {
        val px = device.proxy(hostId) ?: return false
        val stopAt = System.currentTimeMillis() + OWN_FALLBACK_PROBE_MS
        while (System.currentTimeMillis() < stopAt) {
            val st = px.link.status.state
            if (st == "connected") return true
            if (st == "revoked") return false
            Thread.sleep(100)
        }
        return px.link.status.state == "connected"
    }

    /** The first usable PC, otherwise the personal workspace's cloud host. Blocking; no-op while a host window is already open. */
    @PluginMethod(returnType = PluginMethod.RETURN_PROMISE)
    fun boot(call: PluginCall) {
        val app = context.applicationContext as PleiadApp
        val wakeCloud = call.getBoolean("wakeCloud") == true
        if (app.hostWindowOpen) {
            call.resolve(JSObject().put("status", "opened"))
            return
        }
        bg(call) {
            if (app.hostWindowOpen) {
                call.resolve(JSObject().put("status", "opened"))
                return@bg
            }
            val state = app.plus.stateJson()
            val plusVisible = state.optString("plus") == "on" && state.optString("login") == "in" && state.optString("status") == "plus"
            val fetched = if (plusVisible) app.plus.fetchHosts() else app.plus.cachedHosts()
            app.plus.currentRelayUrl()?.let { device.updatePlusRelay(it) }
            val cloudEligible = plusVisible && app.plus.cloudPhoneTicketsEnabled()
            val skip = mutableSetOf<String>()
            var fallbackOwn: String? = null
            while (true) {
                val target = InitialHost.choose(device.store.hosts(), fetched.hosts, skip) ?: break
                if (target.via == "plus") {
                    val host = fetched.hosts.find { it.hostId == target.hostId } ?: run { skip.add(target.hostId); continue }
                    val rec = device.store.host(target.hostId, "plus")
                    val currentState = device.proxy(target.hostId)?.link?.status?.state
                    if (currentState == "revoked" || device.store.credentials(target.hostId, "plus") == null ||
                        rec?.revokedAt != null || rec?.reapproveAt != null) {
                        admitPc(host)
                    }
                    openHostNow(target.hostId, "plus")
                    call.resolve(JSObject().put("status", "opened"))
                    return@bg
                }
                // Own-relay candidate: if cloud is not eligible open immediately; if cloud IS eligible verify briefly so a dead own host doesn't hide cloud.
                val currentState = device.proxy(target.hostId)?.link?.status?.state
                if (currentState == "revoked") {
                    skip.add(target.hostId)
                    continue
                }
                if (!cloudEligible) {
                    openHostNow(target.hostId, "own")
                    call.resolve(JSObject().put("status", "opened"))
                    return@bg
                }
                if (device.store.credentials(target.hostId, "own") == null) {
                    skip.add(target.hostId)
                    continue
                }
                val ownCreds = device.store.credentials(target.hostId, "own")
                if (ownCreds != null) ensureLocalNetworkIfNeeded(ownCreds.relayUrl)
                device.open(target.hostId, "own")
                if (probeOwnProxy(target.hostId)) {
                    startHost(target.hostId, "own")
                    call.resolve(JSObject().put("status", "opened"))
                    return@bg
                }
                val afterState = device.proxy(target.hostId)?.link?.status?.state
                if (afterState == "revoked") {
                    device.close(target.hostId)
                    skip.add(target.hostId)
                    continue
                }
                if (fallbackOwn == null) fallbackOwn = target.hostId
                skip.add(target.hostId)
            }
            if (state.optString("login") != "in") {
                if (fallbackOwn != null) {
                    startHost(fallbackOwn, "own")
                    call.resolve(JSObject().put("status", "opened"))
                    return@bg
                }
                call.resolve(JSObject().put("status", "signed-out"))
                return@bg
            }
            if (!cloudEligible) {
                if (fallbackOwn != null) {
                    startHost(fallbackOwn, "own")
                    call.resolve(JSObject().put("status", "opened"))
                    return@bg
                }
                call.resolve(JSObject().put("status", "no-host"))
                return@bg
            }
            val tenant = try {
                app.plus.personalTenantId()
            } catch (e: PlusApiError) {
                if (fallbackOwn != null) {
                    startHost(fallbackOwn, "own")
                    call.resolve(JSObject().put("status", "opened"))
                    return@bg
                }
                if ((e.status == 401 || e.status == 403) && e.code == "reauth_required") {
                    call.resolve(JSObject().put("status", "reauth-required"))
                    return@bg
                }
                call.resolve(JSObject().put("status", "unavailable").put("code", e.code.ifEmpty { "unavailable" }))
                return@bg
            }
            if (tenant == null) {
                if (fallbackOwn != null) {
                    startHost(fallbackOwn, "own")
                    call.resolve(JSObject().put("status", "opened"))
                    return@bg
                }
                call.resolve(JSObject().put("status", "no-host"))
                return@bg
            }
            val cloudResult = bootCloud(tenant, wakeCloud)
            if (cloudResult.optString("status") == "opened") {
                if (fallbackOwn != null) device.close(fallbackOwn)
                call.resolve(cloudResult)
                return@bg
            }
            if (fallbackOwn != null) {
                startHost(fallbackOwn, "own")
                call.resolve(JSObject().put("status", "opened"))
                return@bg
            }
            call.resolve(cloudResult)
        }
    }

    /** Cloud workspaces the phone may open. Inspecting rows never wakes their hosts. */
    @PluginMethod
    fun clouds(call: PluginCall) = bg(call) {
        val app = context.applicationContext as PleiadApp
        val state = app.plus.stateJson()
        val plusVisible = state.optString("plus") == "on" && state.optString("login") == "in" && state.optString("status") == "plus"
        val arr = JSArray()
        if (plusVisible && app.plus.cloudPhoneTicketsEnabled()) {
            for (tenant in app.plus.cloudTenants()) {
                val cloud = try {
                    InitialHost.cloudFromApi(200, app.plus.cloudInspect(tenant.tenantId))
                } catch (e: PlusApiError) {
                    val mapped = InitialHost.cloudFromApi(e.status, e.body)
                    if (mapped.pending || (e.status == 403 && e.code == "cloud_host_role")) continue
                    if (e.status != 404 && e.status != 429 && e.status != 503) {
                        MobileCloudHost("unknown", reason = e.code.ifEmpty { "unavailable" })
                    } else mapped
                }
                arr.put(InitialHost.cloudRow(tenant, cloud))
            }
        }
        call.resolve(JSObject().put("clouds", arr))
    }

    /** Open one cloud workspace. The row tap is the explicit action that may wake its stopped host. */
    @PluginMethod(returnType = PluginMethod.RETURN_PROMISE)
    fun openCloud(call: PluginCall) {
        val tenantId = call.getString("tenantId") ?: return call.reject("tenantId", "unknown-host")
        val wakeCloud = call.getBoolean("wakeCloud") == true
        val app = context.applicationContext as PleiadApp
        if (app.hostWindowOpen) {
            call.resolve(JSObject().put("status", "opened"))
            return
        }
        bg(call) {
            if (app.hostWindowOpen) {
                call.resolve(JSObject().put("status", "opened"))
                return@bg
            }
            val state = app.plus.stateJson()
            val plusVisible = state.optString("plus") == "on" && state.optString("login") == "in" && state.optString("status") == "plus"
            if (!plusVisible) {
                call.resolve(JSObject().put("status", if (state.optString("login") == "in") "no-host" else "signed-out"))
                return@bg
            }
            if (!app.plus.cloudPhoneTicketsEnabled()) {
                call.resolve(JSObject().put("status", "unavailable").put("code", "plus-no-relay"))
                return@bg
            }
            val tenant = try {
                app.plus.cloudTenants().find { it.tenantId == tenantId }
            } catch (e: PlusApiError) {
                if ((e.status == 401 || e.status == 403) && e.code == "reauth_required") {
                    call.resolve(JSObject().put("status", "reauth-required"))
                    return@bg
                }
                call.resolve(JSObject().put("status", "unavailable").put("code", e.code.ifEmpty { "unavailable" }))
                return@bg
            }
            if (tenant == null) {
                call.resolve(JSObject().put("status", "no-host"))
                return@bg
            }
            call.resolve(bootCloud(tenant.tenantId, wakeCloud))
        }
    }

    private fun hasCloudCreds(tenantId: String, hostId: String?): Boolean {
        if (hostId != null) {
            val rec = device.store.host(hostId, "plus")
            return device.store.credentials(hostId, "plus") != null && rec?.revokedAt == null && rec?.reapproveAt == null
        }
        return device.store.hosts().any {
            it.via == "plus" && it.cloudTenantId == tenantId &&
                device.store.credentials(it.hostId, "plus") != null && it.revokedAt == null && it.reapproveAt == null
        }
    }

    /** Inspect → (only when the person retried) wake → wait until the cloud host answers with relay credentials, then admit this phone and open it. */
    private fun bootCloud(tenantId: String, wakeCloud: Boolean): JSObject {
        val app = context.applicationContext as PleiadApp
        val deadline = System.currentTimeMillis() + CLOUD_WAIT_DEADLINE_MS
        var wakes = 0
        while (true) {
            val cloud = try {
                InitialHost.cloudFromApi(200, app.plus.cloudInspect(tenantId))
            } catch (e: PlusApiError) {
                if ((e.status == 401 || e.status == 403) && e.code == "reauth_required") {
                    return JSObject().put("status", "reauth-required")
                }
                val mapped = InitialHost.cloudFromApi(e.status, e.body)
                if (mapped.pending) return JSObject().put("status", "no-host")
                if (e.status == 403 && e.code.isNotEmpty()) {
                    return JSObject().put("status", "unavailable").put("code", "plus-no-relay")
                }
                if (e.status == 503 && mapped.retryAt != null && System.currentTimeMillis() < deadline) {
                    Thread.sleep(InitialHost.cloudDelayMs(mapped.retryAt))
                    continue
                }
                if (e.status == 404 || e.status == 429 || e.status == 503) mapped
                else return JSObject().put("status", "unavailable").put("code", e.code.ifEmpty { "unavailable" })
            }
            when (InitialHost.cloudAction(cloud, wakes, wakeCloud)) {
                "hide" -> return JSObject().put("status", "no-host")
                "cloud-stopped" -> return JSObject().put("status", "unavailable").put("code", "cloud-offline")
                "open" -> {
                    val host = PlusHost(cloud.relayHostId!!, cloud.relayHostKey!!, "クラウド", "cloud", true, null, null)
                    val rec = device.store.host(host.hostId, "plus")
                    if (device.store.credentials(host.hostId, "plus") == null || rec?.revokedAt != null || rec?.reapproveAt != null) {
                        val token = app.plus.idToken() ?: throw PairError("plus-signed-out")
                        val uid = app.plus.currentUid()
                        val handle = Pairing()
                        pairing?.cancel()
                        pairing = handle
                        val remaining = (deadline - System.currentTimeMillis()).coerceAtLeast(PlusAdmission.WAIT_MS)
                        try {
                            device.admitPlus(host.hostId, PlusAdmission.MODE_PAIR, uid) { kp ->
                                PlusAdmission.admit(host, cloud.relayUrl!!, token, kp, app.deviceName(), BuildConfig.VERSION_NAME,
                                    mode = PlusAdmission.MODE_PAIR,
                                    onCode = { code -> notifyListeners("pairCode", JSObject().put("code", code)) },
                                    handle = handle, pairTimeoutMs = remaining,
                                    ticket = { app.plus.cloudTicket(tenantId, host.hostId, kp) })
                                    .copy(uid = uid, cloudTenantId = tenantId)
                            }
                        } catch (e: PairError) {
                            if (e.code == "reauth-required") return JSObject().put("status", "reauth-required")
                            if (e.code == "host-offline") return JSObject().put("status", "unavailable").put("code", "cloud-offline")
                            throw e
                        } finally {
                            if (pairing === handle) pairing = null
                        }
                    } else if (rec?.cloudTenantId != tenantId) {
                        device.store.updateHost(host.hostId, "plus") { it.copy(cloudTenantId = tenantId) }
                    }
                    if (device.store.credentials(host.hostId, "plus") == null) throw IllegalArgumentException("unknown-host")
                    val px = device.open(host.hostId, "plus")
                    if (px.link.state in setOf("removed", "blocked", "offline", "host-offline")) px.retryNow()
                    startHost(host.hostId, "plus")
                    return JSObject().put("status", "opened")
                }
                "wake" -> {
                    if (!hasCloudCreds(tenantId, cloud.relayHostId) && !InitialHost.canWakeUnpaired(app.plus.idToken())) {
                        return JSObject().put("status", "reauth-required")
                    }
                    try {
                        app.plus.cloudWake(tenantId)
                        wakes++
                    } catch (e: PlusApiError) {
                        if ((e.status == 401 || e.status == 403) && e.code == "reauth_required") {
                            return JSObject().put("status", "reauth-required")
                        }
                        val mapped = InitialHost.cloudFromApi(e.status, e.body)
                        if (mapped.pending) return JSObject().put("status", "no-host")
                        if (e.status == 503 && mapped.retryAt != null && System.currentTimeMillis() < deadline) {
                            Thread.sleep(InitialHost.cloudDelayMs(mapped.retryAt))
                            continue
                        }
                        return JSObject().put("status", "unavailable").put("code", mapped.reason ?: e.code.ifEmpty { "unavailable" })
                    }
                }
                "wait" -> {
                    if (System.currentTimeMillis() >= deadline) return JSObject().put("status", "cloud-starting")
                    Thread.sleep(InitialHost.cloudDelayMs(cloud.retryAt))
                }
                else -> return JSObject().put("status", "unavailable").put("code", cloud.reason ?: "unavailable")
            }
        }
    }

    @PluginMethod
    fun open(call: PluginCall) {
        val hostId = call.getString("hostId") ?: return call.reject("hostId", "unknown-host")
        val requested = call.getString("via")?.takeIf { it == "own" || it == "plus" }
        bg(call) {
            val app = context.applicationContext as PleiadApp
            val state = app.plus.stateJson()
            val listed = app.plus.cachedHosts().hosts.find { it.hostId == hostId }
            val plusVisible = state.optString("plus") == "on" && state.optString("login") == "in" && state.optString("status") == "plus"
            val hasOwn = device.store.credentials(hostId, "own") != null
            val hasPlus = plusVisible && (device.store.host(hostId, "plus") != null || listed != null)
            // The row's route when the page gives one (the list chose it), else the same rule: a connected window keeps its route,
            // Plus while the PC is online on the Plus ledger, otherwise own. Not "Plus whenever the account can see the host".
            val via = requested?.takeIf { (it == "own" && hasOwn) || (it == "plus" && hasPlus) }
                ?: HostRoute.choose(hasOwn, hasPlus, listed?.online, device.connectedVia()[hostId])
                ?: throw IllegalArgumentException("unknown-host")
            val current = device.proxy(hostId)?.link?.status
            if (via == "plus" && current?.state == "signed-out") throw PairError("plus-signed-out")
            if (via == "plus" && current?.state == "blocked") throw PairError("plus-no-relay")
            if (via == "plus" && current?.state == "limit") throw PairError("plus-limit")
            if (via == "plus" && current?.state == "update") throw PairError("plus-update")
            if (via == "plus" && current?.state == "removed") throw PairError("plus-removed")
            // The account alone does not let this device in: the page first asks the host with admit().
            if (via == "plus" && device.store.host(hostId, "plus")?.reapproveAt != null) throw PairError("plus-reapprove")
            if (via == "plus" && device.store.credentials(hostId, "plus") == null) throw PairError("plus-unpaired")
            val creds = device.store.credentials(hostId, via) ?: throw IllegalArgumentException("unknown-host")
            if (via == "own") ensureLocalNetworkIfNeeded(creds.relayUrl)
            device.open(hostId, via)
            startHost(hostId, via)
            call.resolve()
        }
    }

    @PluginMethod
    fun rename(call: PluginCall) = bg(call) {
        val hostId = call.getString("hostId") ?: ""
        val via = call.getString("via") ?: "own"
        val label = call.getString("label") ?: ""
        val rec = if (via == "both") {
            // One row for a host paired both ways: both records carry the name, so whichever route opens shows it.
            (device.rename(hostId, label, "own") ?: throw IllegalArgumentException("unknown-host"))
                .also { if (device.store.host(hostId, "plus") != null) device.rename(hostId, label, "plus") }
        } else if (via == "plus" && device.store.host(hostId, "plus") == null) {
            val host = (context.applicationContext as PleiadApp).plus.cachedHosts().hosts.firstOrNull { it.hostId == hostId }
                ?: throw IllegalArgumentException("unknown-host")
            val app = context.applicationContext as PleiadApp
            val relay = app.plus.currentRelayUrl() ?: throw PairError("unreachable")
            device.store.savePlusLabel(hostId, host.publicKey, host.name, relay, app.plus.currentUid(), label)
            device.store.host(hostId, "plus")!!
        } else device.rename(hostId, label, via) ?: throw IllegalArgumentException("unknown-host")
        call.resolve(JSObject().put("host", JSObject(rec.toPublicJson().toString())))
    }

    @PluginMethod
    fun remove(call: PluginCall) = bg(call) {
        val hostId = call.getString("hostId") ?: ""
        device.remove(hostId, call.getString("via") ?: "own")
        (context.applicationContext as PleiadApp).notifyHub.hostsChanged()
        call.resolve()
    }

    // ── Notifications while away: the app's 通知 screen ──

    /** { settings, permission, enabled, dismissed, lines } */
    @PluginMethod
    fun notifyState(call: PluginCall) = bg(call) { call.resolve(JSObject(NotifyControl.state(context).toString())) }

    /** Change some settings (reply / failed / done / lockNames / skipPc, or enabled = false). Turning on goes through notifyEnable. */
    @PluginMethod
    fun notifyUpdate(call: PluginCall) = bg(call) {
        val patch = org.json.JSONObject(call.data.toString())
        patch.remove("enabled")?.let { if (it == false) patch.put("enabled", false) }   // only "off" is accepted here
        call.resolve(JSObject(NotifyControl.update(context, patch).toString()))
    }

    /** Ask for the permission if needed, turn notifications on, start the service, guide about battery optimization (once). */
    @PluginMethod
    fun notifyEnable(call: PluginCall) {
        NotifyControl.enable(activity, ask = { cb ->
            permissionCallback = cb
            requestPermissionForAlias("notifications", call, "notifyPermissionResult")
        }, done = { result -> call.resolve(JSObject(result.toString())) })
    }

    @PermissionCallback
    private fun notifyPermissionResult(call: PluginCall) {
        val cb = permissionCallback
        permissionCallback = null
        cb?.invoke(getPermissionState("notifications") == PermissionState.GRANTED)
    }

    /** The system's page for this app's notifications (after the permission was refused). */
    @PluginMethod
    fun notifyOpenSystemSettings(call: PluginCall) {
        NotifyControl.openSystemSettings(context)
        call.resolve()
    }

    /** A pleiad://pair link the app was opened with (once). */
    @PluginMethod
    fun takePairLink(call: PluginCall) {
        val p = pendingLink
        pendingLink = null
        call.resolve(JSObject().put("payload", p ?: org.json.JSONObject.NULL))
    }

    /** A pending request to open the QR / paste pairing view from Settings in chat. */
    @PluginMethod
    fun takeOpenPair(call: PluginCall) {
        val open = pendingOpenPair
        pendingOpenPair = false
        call.resolve(JSObject().put("open", open))
    }

    /** Return from cancelled/closed #pair view directly to the previously opened host window if one exists. */
    @PluginMethod
    fun restoreLastHost(call: PluginCall) {
        val app = context.applicationContext as PleiadApp
        val last = app.lastOpenedHost
        if (last == null) {
            call.resolve(JSObject().put("opened", false))
            return
        }
        bg(call) {
            val creds = device.store.credentials(last.first, last.second)
            if (creds == null) {
                call.resolve(JSObject().put("opened", false))
                return@bg
            }
            if (last.second == "own") ensureLocalNetworkIfNeeded(creds.relayUrl)
            device.open(last.first, last.second)
            startHost(last.first, last.second)
            call.resolve(JSObject().put("opened", true))
        }
    }
}
