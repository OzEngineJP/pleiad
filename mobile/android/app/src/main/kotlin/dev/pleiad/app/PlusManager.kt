package dev.pleiad.app

// Pleiad Plus sign-in for the shell. Holds the config (fetched at start and every 5 min
// while the app is in front, last-good otherwise), the sealed pending/session, and the login flow
// (Custom Tab + PKCE, back through the App Link or pleiad://auth). The page sees only state(); the ID token
// stays in Kotlin (currentIdToken() is the seam the official-relay work uses).

import android.content.Context
import dev.pleiad.app.plus.PlusAccount
import dev.pleiad.app.plus.PlusApi
import dev.pleiad.app.plus.PlusApiError
import dev.pleiad.app.plus.PlusAuth
import dev.pleiad.app.plus.PlusAvatar
import dev.pleiad.app.plus.PlusConfig
import dev.pleiad.app.plus.PlusTenant
import dev.pleiad.app.plus.InitialHost
import dev.pleiad.app.plus.PlusProfile
import dev.pleiad.app.plus.PlusSession
import dev.pleiad.app.plus.PlusStorePending
import dev.pleiad.app.plus.PlusTicket
import dev.pleiad.app.plus.PlusTicketIssuer
import dev.pleiad.app.plus.PlusTickets
import dev.pleiad.app.plus.PlusVersion
import dev.pleiad.app.plus.PlusHost
import dev.pleiad.app.remote.Http
import dev.pleiad.app.remote.KeyPair
import dev.pleiad.app.remote.PairError
import dev.pleiad.app.remote.PairingCodec
import java.security.SecureRandom
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import org.json.JSONObject

class PlusManager(context: Context, private val log: (String) -> Unit = {}) {
    private val store = PlusStore(context)
    private val session = PlusSession(store.sessionStore(), log = log)
    private val random = SecureRandom()
    private val clientTag = "android/${BuildConfig.VERSION_NAME}"
    private val apiBase = BuildConfig.PLUS_API

    private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "plus-worker").also { it.isDaemon = true } }
    private val ticker = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "plus-tick").also { it.isDaemon = true } }

    @Volatile private var config: PlusConfig? = store.config()
    @Volatile private var started = false
    @Volatile private var foreground = false
    @Volatile private var lastAccountAt = 0L
    @Volatile private var flowError: String? = null
    @Volatile private var hosts: List<PlusHost> = emptyList()
    @Volatile var deviceIdProvider: () -> String? = { null }

    fun cloudPhoneTicketsEnabled(): Boolean = config?.cloudPhoneTickets == true
    @Volatile private var hostsError: String? = null
    @Volatile var onChanged: (() -> Unit)? = null
    private val changedListeners = java.util.concurrent.CopyOnWriteArrayList<() -> Unit>()

    fun addChangedListener(fn: () -> Unit) {
        changedListeners.addIfAbsent(fn)
    }

    fun removeChangedListener(fn: () -> Unit) {
        changedListeners.remove(fn)
    }

    /** Called when the plugin loads (the shell page exists by then); the WebView can reload, so it's idempotent. */
    fun start() {
        if (started) {
            emit()
            return
        }
        started = true
        ticker.scheduleWithFixedDelay({ if (foreground) tick() }, TICK_MS, TICK_MS, TimeUnit.MILLISECONDS)
        worker.execute {
            refreshConfig()
            if (session.signedIn()) fetchAccount()
            emit()
        }
    }

    fun setForeground(on: Boolean) {
        if (on == foreground) return
        foreground = on
        if (on) {
            worker.execute {
                refreshConfig()
                // re-read the account when the app comes back, at most once a minute
                if (session.signedIn() && (session.account?.billing != null || now() - lastAccountAt > ACCOUNT_MIN_INTERVAL_MS)) fetchAccount()
                emit()
            }
        }
    }

    private fun tick() {
        try {
            refreshConfig()
            if (session.signedIn()) {
                session.idToken(config?.refreshUrl) // keeps the ID token fresh while the app is in front
                if (now() - lastAccountAt > ACCOUNT_MIN_INTERVAL_MS) fetchAccount()
            }
        } catch (e: Exception) {
            log("tick: ${e.javaClass.simpleName}")
        }
        emit()
    }

    private fun refreshConfig() {
        val fetched = try {
            PlusApi.fetchConfig(Http.client, apiBase, clientTag)
        } catch (e: Exception) {
            log("config: ${e.javaClass.simpleName}")
            null
        }
        config = PlusConfig.choose(fetched, config)
        fetched?.let(store::saveConfig)
        session.onConfig(config) // a different token project retires the sealed session (relogin)
    }

    private fun fetchAccount() {
        lastAccountAt = now()
        session.fetchAccount(apiBase, config?.refreshUrl, clientTag)
    }

    // ── login ──

    /** Start a login attempt and return the Custom Tab URL (the plugin opens it). Null when there is no config yet. */
    fun login(lang: String): String? {
        val cfg = config?.takeIf { it.loginUrl.isNotEmpty() } ?: return null
        // a second tap while one is in flight replaces the pending attempt
        val pending = PlusAuth.Pending(PlusAuth.randomToken(random), PlusAuth.randomToken(random), now())
        store.savePending(pending)
        flowError = null
        emit()
        return PlusAuth.loginUrl(cfg.loginUrl, pending.state, PlusAuth.challenge(pending.verifier), lang)
    }

    /** The App Link or pleiad://auth return. Runs on the worker; safe to call before the page exists. */
    fun onAuthLink(url: String) {
        worker.execute {
            val cb = PlusAuth.parseCallback(url) ?: return@execute
            val pending = store.pending()
            fun fail(error: String) {
                flowError = error
                store.clearPending()
                emit()
            }
            val code = cb.code
            when {
                cb.error != null -> fail("failed")
                pending == null || !pending.fresh(now()) -> fail("failed")
                !PlusAuth.stateMatches(pending.state, cb.state) -> fail("failed")
                code == null -> fail("failed")
                else -> try {
                    val t = PlusApi.exchangeCode(Http.client, apiBase, code, pending.verifier, PlusAuth.CALLBACK_URL, clientTag)
                    store.clearPending()
                    flowError = null
                    synchronized(this@PlusManager) {
                        if (currentUid() != t.uid) { hosts = emptyList(); hostsError = null }
                        session.signIn(t)
                    }
                    emit()
                    fetchAccount()
                    emit()
                } catch (e: PlusApiError) {
                    log("token: http ${e.status} ${e.code}")
                    fail(if (e.status == 400) "failed" else "unreachable")
                } catch (e: Exception) {
                    log("token: ${e.javaClass.simpleName}")
                    fail("unreachable")
                }
            }
        }
    }

    fun logout() {
        worker.execute {
            synchronized(this@PlusManager) {
                session.signOut()
                hosts = emptyList()
                hostsError = null
            }
            store.clearPending()
            flowError = null
            emit()
        }
    }

    data class StoreBilling(val key: String, val offering: String, val product: String, val entitlement: String)

    fun storeBilling(): StoreBilling? {
        val rc = config?.billing?.optJSONObject("revenuecat") ?: return null
        val key = rc.optJSONObject("android")?.opt("apiKey") as? String ?: return null
        val offering = rc.opt("offering") as? String ?: return null
        val product = rc.optJSONObject("products")?.opt("android") as? String ?: return null
        val entitlement = rc.opt("entitlement") as? String ?: return null
        return StoreBilling(key, offering, product, entitlement).takeIf {
            listOf(key, offering, product, entitlement).all(String::isNotBlank)
        }
    }

    fun allowsStoreAction(uid: String, purchase: Boolean): Boolean {
        val account = session.account ?: return false
        val billing = account.billing ?: return false
        val state = stateJson()
        return uid == currentUid() && state.optString("plus") == "on" && state.optString("login") == "in" &&
            account.status != "disabled" && account.plan?.optString("id") != "internal" &&
            billing.optString("state") != "invited" && storeBilling() != null &&
            (!purchase || billing.optJSONObject("canPurchase")?.opt("store") == true)
    }

    fun refreshBilling(uid: String, pending: PlusStorePending, done: (String?) -> Unit) {
        worker.execute {
            if (uid != currentUid()) return@execute done(null)
            val result = runCatching {
                val token = idToken() ?: return@runCatching null
                try {
                    PlusApi.postAuthed(Http.client, apiBase, token, clientTag, "/v1/billing/refresh", pending.payload())
                } catch (e: PlusApiError) {
                    if (e.status != 401) throw e
                    val again = currentIdToken() ?: return@runCatching null
                    if (uid != currentUid()) return@runCatching null
                    PlusApi.postAuthed(Http.client, apiBase, again, clientTag, "/v1/billing/refresh", pending.payload())
                }
                fetchAccount()
                if (uid != currentUid() || session.error == "unreachable") return@runCatching null
                val billing = session.account?.billing ?: return@runCatching null
                val contracts = billing.optJSONArray("contracts")
                if (contracts != null && (0 until contracts.length()).any {
                        val contract = contracts.optJSONObject(it)
                        contract != null && contract.optString("source") == "android" &&
                            contract.optString("state") in setOf("active", "canceling", "past_due")
                    }) "restored" else billing.optString("state")
            }
            emit()
            done(result.getOrNull())
        }
    }

    fun refreshAccount() {
        worker.execute { if (session.signedIn()) { fetchAccount(); emit() } }
    }

    fun billingLink(index: Int?): String? {
        if (!session.signedIn()) return null
        val cfg = config ?: return null
        val account = session.account ?: return null
        val billing = account.billing ?: return null
        val contract = index?.let { billing.optJSONArray("contracts")?.optJSONObject(it) }
        val manage = contract?.optJSONObject("manage")
        val raw = if (index == null) cfg.billing?.opt("supportUrl") as? String else manage?.opt("url") as? String
        val url = raw?.let { runCatching { java.net.URI(it) }.getOrNull() } ?: return null
        if (url.scheme != "https" || url.userInfo != null || url.host == null) return null
        if (index == null) return raw
        if (account.plan?.optString("id") == "internal" || billing.optString("state") == "invited") return null
        val allowed = when (contract?.optString("source")) {
            "web" -> {
                val site = runCatching { java.net.URI(cfg.accountUrl) }.getOrNull()
                manage?.optString("kind") == "stripe_portal" && site?.scheme == "https" &&
                    site.host == url.host && site.port == url.port && url.path == "/billing/manage"
            }
            "ios" -> manage?.optString("kind") == "app_store" && url.host == "apps.apple.com" &&
                url.port == -1 && url.path == "/account/subscriptions"
            "android" -> manage?.optString("kind") == "google_play" && url.host == "play.google.com" &&
                url.port == -1 && url.path == "/store/account/subscriptions"
            else -> false
        }
        return raw.takeIf { allowed }
    }

    fun profileUrl(): String? = config?.profileUrl?.ifEmpty { null }

    /** The ID token for Kotlin callers (the official relay). Never exposed to the shell page. */
    fun currentIdToken(): String? = session.idToken(config?.refreshUrl, force = true)

    /** The ID token it has, refreshed only near its expiry: for calls the screen waits on (a 401 then asks currentIdToken). */
    fun idToken(): String? = session.idToken(config?.refreshUrl)

    fun idTokenForUid(uid: String, force: Boolean = false): String? =
        session.idTokenForUid(config?.refreshUrl, uid, force)

    // Tickets for the relay and the host. The ID token is refreshed only near its expiry here
    // (one connection asks for a ticket each time); a 401 refreshes it and asks once more.
    private val tickets = PlusTicketIssuer(
        post = { path, body ->
            val first = session.idToken(config?.refreshUrl) ?: throw PairError("plus-signed-out")
            try { PlusApi.postAuthed(Http.client, apiBase, first, clientTag, path, body) }
            catch (e: PlusApiError) {
                if (e.status != 401 || e.code == "reauth_required") throw e
                val again = currentIdToken() ?: throw PairError("plus-signed-out")
                PlusApi.postAuthed(Http.client, apiBase, again, clientTag, path, body)
            }
        },
        admission = { config?.admission },
    )

    /**
     * The relay ticket and the admission ticket for connecting to hostId with this device key. Null when the api has
     * no tickets yet (use the ID token). Throws PlusApiError (426: update the app) or PairError("plus-signed-out").
     * Blocking: call from a worker.
     */
    fun deviceTicket(hostId: String, keyPair: KeyPair): PlusTicket? = try {
        tickets.issue(PlusTickets.PURPOSE_DEVICE, keyPair, hostId)
    } catch (e: PlusApiError) {
        if (e.status == 403 && (e.code == "not_plus" || e.code == "account_disabled")) refreshAccount()
        throw e
    }


    /** GET an authenticated Plus api path, refreshing the ID token once on a 401. Blocking: call from a worker. */
    private fun getPlus(path: String): JSONObject {
        val first = idToken() ?: throw PairError("plus-signed-out")
        return try { PlusApi.getAuthed(Http.client, apiBase, first, clientTag, path) }
        catch (e: PlusApiError) {
            if (e.status != 401 || e.code == "reauth_required") throw e
            val again = currentIdToken() ?: throw PairError("plus-signed-out")
            PlusApi.getAuthed(Http.client, apiBase, again, clientTag, path)
        }
    }

    /** POST an authenticated Plus api path, refreshing the ID token once on a 401. Blocking: call from a worker. */
    private fun postPlus(path: String, body: JSONObject): JSONObject {
        val first = idToken() ?: throw PairError("plus-signed-out")
        return try { PlusApi.postAuthed(Http.client, apiBase, first, clientTag, path, body) }
        catch (e: PlusApiError) {
            if (e.status != 401 || e.code == "reauth_required") throw e
            val again = currentIdToken() ?: throw PairError("plus-signed-out")
            PlusApi.postAuthed(Http.client, apiBase, again, clientTag, path, body)
        }
    }

    /** Run an authenticated Plus call, refreshing the ID token once on a 401 (as getPlus / postPlus). Blocking: call from a worker. */
    private fun <T> withToken(expectedUid: String? = null, call: (String) -> T): T {
        fun token(force: Boolean): String {
            val value = if (expectedUid == null) {
                if (force) currentIdToken() else idToken()
            } else {
                idTokenForUid(expectedUid, force)
            }
            return value ?: throw PairError("plus-signed-out")
        }
        return try { call(token(force = false)) }
        catch (e: PlusApiError) {
            if (e.status != 401 || e.code == "reauth_required") throw e
            call(token(force = true))
        }
    }

    // ── the profile image: the same Plus calls as the desktop (core/plus/avatar.mjs) ──

    @Volatile private var avatarCache: Pair<String, String>? = null

    /** Make the base64 image (the page cropped and encoded it) [uid]'s image. Returns the new version. Throws PlusApiError. */
    fun avatarSet(uid: String?, base64: String?): Long? {
        val bytes = PlusAvatar.bytes(base64) ?: throw PlusApiError(400, "bad_request")
        return avatarSend(uid, "PUT", "/v1/account/avatar", bytes, "application/octet-stream")
    }

    /** Copy the Google photo once (409 when there is none). */
    fun avatarGoogle(uid: String?): Long? = avatarSend(uid, "POST", "/v1/account/avatar/google", "{}".toByteArray(), "application/json; charset=utf-8")

    fun avatarDelete(uid: String?): Long? = avatarSend(uid, "DELETE", "/v1/account/avatar", null, "application/octet-stream")

    private fun avatarSend(uid: String?, method: String, path: String, bytes: ByteArray?, type: String): Long? {
        if (uid == null || uid != currentUid()) throw PlusApiError(401, "unauthenticated")
        val o = try {
            withToken(uid) { t -> PlusApi.sendAuthed(Http.client, apiBase, t, clientTag, method, path, bytes, type) }
        } catch (_: PairError) {
            throw PlusApiError(401, "unauthenticated")
        }
        val version = PlusAvatar.savedVersion(o)
        session.noteAvatar(uid, version)
        emit()
        return version
    }

    // ── the display name: the same Plus call as the desktop (core/plus/profile.mjs) ──

    /**
     * Make [typed] (trimmed) [uid]'s display name; blank or null goes back to the default. Returns the name Plus now
     * shows. Throws PlusApiError (400 for a name over 40 characters, which is never sent).
     */
    fun profileSet(uid: String?, typed: String?): String? {
        if (uid == null || uid != currentUid()) throw PlusApiError(401, "unauthenticated")
        val body = PlusProfile.body(typed).toString().toByteArray(Charsets.UTF_8)
        val o = try {
            withToken(uid) { t -> PlusApi.sendAuthed(Http.client, apiBase, t, clientTag, "PATCH", PlusProfile.PATH, body, "application/json; charset=utf-8") }
        } catch (_: PairError) {
            throw PlusApiError(401, "unauthenticated")
        }
        val name = PlusProfile.valid(o.opt("displayName"))
        session.noteProfile(uid, name)
        emit()
        return name
    }

    /**
     * The signed-in [uid]'s image at [version] as a data: URL (the last one read is kept), or null when it can't be
     * shown (none, signed out, another account, the network) — the page keeps the initial then.
     */
    fun avatarImage(uid: String?, version: Long): String? {
        if (!PlusAvatar.validUid(uid) || uid != currentUid() || version < 1) return null
        val key = "$uid:$version"
        avatarCache?.let { if (it.first == key) return it.second }
        return try {
            val bytes = withToken { t -> PlusApi.getBytesAuthed(Http.client, apiBase, t, clientTag, PlusAvatar.path(uid!!, version), PlusAvatar.MAX_BYTES) }
            PlusAvatar.dataUrl(bytes)?.also { avatarCache = key to it }
        } catch (e: PlusApiError) {
            log("avatar: http ${e.status} ${e.code}".trim())
            null
        } catch (e: Exception) {
            log("avatar: ${e.javaClass.simpleName}")
            null
        }
    }

    /** The caller's own personal workspace (the cloud host a phone boots into lives there). */
    fun personalTenantId(): String? {
        val rows = getPlus("/v1/tenants").optJSONArray("tenants") ?: return null
        for (i in 0 until rows.length()) {
            val row = rows.optJSONObject(i) ?: continue
            if (row.optBoolean("own")) return row.optString("id").ifEmpty { null }
        }
        return null
    }

    fun cloudTenants(): List<PlusTenant> {
        val rows = getPlus("/v1/tenants").optJSONArray("tenants") ?: return emptyList()
        val parsed = mutableListOf<PlusTenant>()
        for (i in 0 until rows.length()) {
            val row = rows.optJSONObject(i) ?: continue
            parsed += PlusTenant(row.optString("id"), row.optString("name"), row.optString("kind"), row.optString("role"), row.optBoolean("own"))
        }
        return InitialHost.cloudTicketTenants(parsed)
    }

    fun cloudInspect(tenantId: String): JSONObject = getPlus("/v1/tenants/$tenantId/cloud-host")

    fun cloudWake(tenantId: String): JSONObject = postPlus("/v1/tenants/$tenantId/cloud-host/wake", JSONObject())

    private fun cloudTicketExchange(path: String, hostId: String, keyPair: KeyPair, sendKindInExchange: Boolean): JSONObject {
        val publicKey = PairingCodec.b64urlEncode(keyPair.publicKey)
        val deviceId = deviceIdProvider()?.takeIf { it.isNotEmpty() }
        val req = JSONObject().put("publicKey", publicKey).put("deviceKind", "phone")
        if (deviceId != null) req.put("deviceId", deviceId)
        val ch = postPlus("$path/challenge", req)
        val proof = PlusTickets.proof(keyPair.privateKey, hostId, ch.optString("nonce"), ch.optString("serverPublicKey"), PlusTickets.PURPOSE_DEVICE)
        val ex = JSONObject().put("challengeId", ch.optString("challengeId")).put("proof", proof)
        if (sendKindInExchange) {
            ex.put("deviceKind", "phone")
            if (deviceId != null) ex.put("deviceId", deviceId)
        }
        return postPlus(path, ex)
    }

    /** The cloud-host pairing ticket for a phone. Sends deviceKind=phone and deviceId. */
    fun cloudTicket(tenantId: String, hostId: String, keyPair: KeyPair): PlusTicket {
        val o = cloudTicketExchange("/v1/tenants/$tenantId/hosts/$hostId/cloud-ticket", hostId, keyPair, sendKindInExchange = true)
        val relay = o.optString("relay").ifEmpty { throw PlusApiError(502, "bad_response") }
        return PlusTicket(relay, o.optString("admission").ifEmpty { null })
    }

    /** Relay-only ticket for subsequent connections to an already-paired cloud host. */
    fun cloudRelayTicket(tenantId: String, hostId: String, keyPair: KeyPair): String {
        val o = cloudTicketExchange("/v1/tenants/$tenantId/hosts/$hostId/cloud-relay-ticket", hostId, keyPair, sendKindInExchange = false)
        return o.optString("relay").ifEmpty { throw PlusApiError(502, "bad_response") }
    }

    /** [read]: [hosts] is the ledger read just now, not the last known list (PlusHostList.combine's ledgerRead). */
    data class HostsResult(val hosts: List<PlusHost>, val error: String? = null, val read: Boolean = false)

    private fun expiredHosts(): HostsResult {
        if (session.signedIn() && session.error == "unreachable") return HostsResult(hosts, "unreachable")
        session.signOut()
        hostsError = "signed-out"
        flowError = "relogin"
        emit()
        return HostsResult(hosts, hostsError)
    }

    /** Refresh the account host list. On transient failures, return the last successful list. */
    @Synchronized
    fun fetchHosts(): HostsResult {
        val account = session.account
        if (hostsError == "signed-out" && !session.signedIn()) return cachedHosts()
        if (config?.state != "on" || account?.status != "plus") {
            hosts = emptyList()
            hostsError = null
            return HostsResult(emptyList())
        }
        return try {
            var token = idToken() ?: return expiredHosts()
            val latest = try {
                PlusApi.fetchHosts(Http.client, apiBase, token, clientTag)
            } catch (e: PlusApiError) {
                if (e.status != 401) throw e
                token = currentIdToken() ?: return expiredHosts()
                try { PlusApi.fetchHosts(Http.client, apiBase, token, clientTag) }
                catch (e2: PlusApiError) { if (e2.status == 401) return expiredHosts(); throw e2 }
            }
            hosts = latest
            hostsError = null
            HostsResult(latest, read = true)
        } catch (e: PlusApiError) {
            if (e.status == 403 && e.code in setOf("not_plus", "account_disabled")) {
                hosts = emptyList()
                hostsError = "no-relay"
                HostsResult(emptyList(), "no-relay")
            } else {
                log("hosts: http ${e.status} ${e.code}".trim())
                hostsError = "unreachable"
                HostsResult(hosts, "unreachable")
            }
        } catch (e: Exception) {
            log("hosts: ${e.javaClass.simpleName}")
            hostsError = "unreachable"
            HostsResult(hosts, "unreachable")
        }
    }

    @Synchronized
    fun cachedHosts(): HostsResult {
        if (!session.signedIn() && hosts.isNotEmpty() && hostsError != "signed-out") return expiredHosts()
        return HostsResult(hosts, hostsError)
    }
    fun currentRelayUrl(): String? = config?.relayUrl?.ifEmpty { null }
    fun currentUid(): String? = session.record()?.uid

    /** pleiad://plus/enable|disable: set this device's mark and re-emit the state */
    fun setEntrance(on: Boolean) {
        if (store.entrance() == on) return
        store.saveEntrance(on)
        emit()
    }

    // ── state for the page ──

    fun stateJson(): JSONObject {
        val cfg = config
        val minClient = cfg?.minClientAndroid
        // While visibility is optin, the entrance stays hidden until this device
        // has the mark (set by the pleiad://plus/enable link).
        val visible = cfg?.visibility == "public" || store.entrance()
        val plus = when {
            cfg == null -> if (visible) "unknown" else "off"
            cfg.state == "off" || !visible -> "off"
            cfg.state == "maintenance" -> "maintenance"
            minClient != null && PlusVersion.isOlder(BuildConfig.VERSION_NAME, minClient) -> "update"
            else -> "on"
        }
        val pending = store.pending()
        val login = when {
            pending != null && pending.fresh(now()) -> "pending"
            session.signedIn() -> "in"
            else -> "out"
        }
        val account: PlusAccount? = session.account
        val o = JSONObject()
            .put("plus", plus)
            .put("login", login)
            .put("uid", session.record()?.uid ?: JSONObject.NULL)
            .put("billing", account?.billing ?: JSONObject.NULL)
            .put("plan", account?.plan ?: JSONObject.NULL)
            .put("limits", account?.limits ?: cfg?.billing?.optJSONObject("plan")?.optJSONObject("limits") ?: JSONObject.NULL)
            .put("price", cfg?.billing?.optJSONObject("plan")?.optJSONObject("price") ?: JSONObject.NULL)
            .put("storeConfigured", storeBilling() != null)
            .put("billingSupport", billingLink(null) != null)
            .put("profileAvailable", profileUrl() != null)
            .put("status", account?.status ?: JSONObject.NULL)
            .put("email", account?.email ?: session.record()?.email ?: JSONObject.NULL)
            .put("provider", account?.provider ?: JSONObject.NULL)
            .put("error", flowError ?: session.error ?: JSONObject.NULL)
        // The profile image: only when this Plus tells it (an older one leaves both out; the page keeps the initial)
        if (account?.avatarKnown == true) {
            o.put("avatarVersion", account.avatarVersion ?: JSONObject.NULL).put("googlePhoto", account.googlePhoto)
        }
        // The display name and whether it can be changed: only when this Plus tells them (else the page uses the email before the @)
        account?.displayName?.let { o.put("displayName", it) }
        if (account?.displayNameEditable == true) o.put("displayNameEditable", true)
        return o
    }

    private fun emit() {
        onChanged?.invoke()
        for (fn in changedListeners) try { fn() } catch (_: Exception) {}
    }

    private fun now() = System.currentTimeMillis()

    companion object {
        private const val TICK_MS = 5 * 60 * 1000L
        private const val ACCOUNT_MIN_INTERVAL_MS = 60 * 1000L
    }
}
