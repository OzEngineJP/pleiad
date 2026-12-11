package dev.pleiad.app.plus

// The Pleiad Plus session: only the refresh token is kept (sealed by the app); the ID token lives in memory and is
// refreshed 5 minutes before it expires. Concurrent asks share one refresh (single-flight).

import dev.pleiad.app.remote.Http
import java.io.IOException
import java.util.Base64
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject

/** What the app persists (sealed). The ID token is deliberately not part of it. */
data class SessionRecord(
    val refreshToken: String,
    val uid: String,
    val email: String,
    val tokenProjectId: String,
    val apiKey: String,
    val savedAt: Long,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("refreshToken", refreshToken)
        .put("uid", uid)
        .put("email", email)
        .put("tokenProjectId", tokenProjectId)
        .put("apiKey", apiKey)
        .put("savedAt", savedAt)

    companion object {
        fun fromJson(o: JSONObject): SessionRecord = SessionRecord(
            o.getString("refreshToken"),
            o.getString("uid"),
            o.optString("email"),
            o.optString("tokenProjectId"),
            o.optString("apiKey"),
            o.optLong("savedAt"),
        )

        fun parse(text: String): SessionRecord? = try {
            fromJson(JSONObject(text))
        } catch (_: Exception) {
            null
        }
    }
}

/**
 * [avatarKnown]: this Plus tells the profile image (an older one doesn't; the page then keeps the initial).
 * [avatarVersion]: the image's version, null when there is none. [googlePhoto]: the Google photo can be copied.
 * [displayName]: the name shown to people (null: an older Plus or a bad value; the page falls back to the email before
 * the @). [displayNameEditable]: this Plus takes PATCH /v1/account/profile (an older one doesn't; no name field then).
 */
data class PlusAccount(val email: String, val provider: String?, val status: String?, val devicesPerHost: Int?,
    val billing: JSONObject? = null, val plan: JSONObject? = null, val limits: JSONObject? = null,
    val avatarKnown: Boolean = false, val avatarVersion: Long? = null, val googlePhoto: Boolean = false,
    val displayName: String? = null, val displayNameEditable: Boolean = false) {
    companion object {
        fun fromJson(o: JSONObject): PlusAccount {
            val limits = o.optJSONObject("limits")
            val (avatarKnown, avatarVersion) = PlusAvatar.versionOf(o)
            val (displayName, displayNameEditable) = PlusProfile.of(o)
            return PlusAccount(
                o.optString("email"),
                o.optString("provider").ifEmpty { null },
                o.optString("status").ifEmpty { null },
                limits?.let { if (it.has("devicesPerHost")) it.optInt("devicesPerHost") else null },
                o.optJSONObject("billing"), o.optJSONObject("plan"), limits,
                avatarKnown, avatarVersion, o.optBoolean("googlePhoto", false),
                displayName, displayNameEditable,
            )
        }
    }
}

/** The login code exchanged for tokens (POST /v1/auth/token). */
data class TokenBundle(
    val idToken: String,
    val refreshToken: String,
    val expiresAtMs: Long,
    val uid: String,
    val email: String,
    val tokenProjectId: String,
    val apiKey: String,
)

internal object PlusIdToken {
    fun uid(token: String): String? {
        val payload = token.split('.').takeIf { it.size >= 2 }?.get(1) ?: return null
        return try {
            JSONObject(String(Base64.getUrlDecoder().decode(payload), Charsets.UTF_8)).optString("sub").ifEmpty { null }
        } catch (_: Exception) {
            null
        }
    }
}

/** An HTTP error from the api (or the token refresh endpoint); `error.message`/`error.code` and parsed body when present. */
class PlusApiError(val status: Int, val code: String, val detail: String = "", val body: JSONObject? = null) : Exception("http $status $code")

enum class PlusStorePending {
    UNCHANGED, REPORTED, CLEARED;

    fun payload(): JSONObject = when (this) {
        UNCHANGED -> JSONObject()
        REPORTED -> JSONObject().put("storePending", JSONObject().put("source", "android"))
        CLEARED -> JSONObject().put("storePending", JSONObject.NULL)
    }
}

object PlusApi {
    // The admission mark: every request to the Plus api says this client takes tickets.
    // Not sent to the token refresh endpoint (not the Plus api).
    const val ADMISSION_HEADER = "X-Pleiad-Admission"
    const val ADMISSION_MARK = "2"
    private val JSON = "application/json; charset=utf-8".toMediaType()
    private val FORM = "application/x-www-form-urlencoded".toMediaType()

    private fun body(o: JSONObject) = o.toString().toRequestBody(JSON)

    private fun errorFrom(r: okhttp3.Response): PlusApiError {
        val text = r.body?.string().orEmpty()
        val o = try { if (text.isEmpty()) null else JSONObject(text) } catch (_: Exception) { null }
        val e = o?.optJSONObject("error")
        return PlusApiError(r.code, e?.optString("code") ?: "", e?.optString("message") ?: "", o)
    }

    private fun getJson(client: OkHttpClient, url: String, headers: Map<String, String> = emptyMap()): JSONObject {
        val req = Request.Builder().url(url).apply { for ((k, v) in headers) header(k, v) }.header(ADMISSION_HEADER, ADMISSION_MARK).build()
        client.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw errorFrom(r)
            return JSONObject(r.body?.string().orEmpty().ifEmpty { "{}" })
        }
    }

    private fun postJson(client: OkHttpClient, url: String, payload: JSONObject, headers: Map<String, String> = emptyMap()): JSONObject {
        val req = Request.Builder().url(url).post(body(payload)).apply { for ((k, v) in headers) header(k, v) }.header(ADMISSION_HEADER, ADMISSION_MARK).build()
        client.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw errorFrom(r)
            return JSONObject(r.body?.string().orEmpty().ifEmpty { "{}" })
        }
    }

    /** GET /v1/auth/config — no auth. Returns null on a body that is not a config; HTTP errors throw. */
    fun fetchConfig(client: OkHttpClient, apiBase: String, clientTag: String): PlusConfig {
        val o = getJson(client, "$apiBase/v1/auth/config", mapOf("X-Pleiad-Client" to clientTag))
        return PlusConfig.fromJson(o)
    }

    /** POST /v1/auth/token — the login code + PKCE verifier for tokens. Throws PlusApiError (e.g. 400 invalid_grant). */
    fun exchangeCode(client: OkHttpClient, apiBase: String, code: String, codeVerifier: String, redirectUri: String, clientTag: String): TokenBundle {
        val o = postJson(
            client,
            "$apiBase/v1/auth/token",
            JSONObject().put("code", code).put("codeVerifier", codeVerifier).put("redirectUri", redirectUri),
            mapOf("X-Pleiad-Client" to clientTag),
        )
        return TokenBundle(
            idToken = o.getString("idToken"),
            refreshToken = o.getString("refreshToken"),
            expiresAtMs = o.getLong("expiresAt"),
            uid = o.getString("uid"),
            email = o.optString("email"),
            tokenProjectId = o.optString("tokenProjectId"),
            apiKey = o.optString("apiKey"),
        )
    }

    data class RefreshResult(val idToken: String, val refreshToken: String?, val expiresInSec: Long)

    /** POST <urls.refresh>?key=<apiKey> — grant_type=refresh_token form (the token endpoint from the config). */
    fun refresh(client: OkHttpClient, refreshUrl: String, apiKey: String, refreshToken: String): RefreshResult {
        val sep = if (refreshUrl.contains('?')) "&" else "?"
        val body = "grant_type=refresh_token&refresh_token=${java.net.URLEncoder.encode(refreshToken, "UTF-8")}"
            .toRequestBody(FORM)
        val req = Request.Builder().url("$refreshUrl${sep}key=${java.net.URLEncoder.encode(apiKey, "UTF-8")}").post(body).build()
        client.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw errorFrom(r)
            val o = JSONObject(r.body?.string().orEmpty().ifEmpty { "{}" })
            return RefreshResult(
                idToken = o.getString("id_token"),
                refreshToken = o.optString("refresh_token").ifEmpty { null },
                expiresInSec = o.optLong("expires_in"),
            )
        }
    }

    /** GET /v1/account with the ID token. */
    fun fetchAccount(client: OkHttpClient, apiBase: String, idToken: String, clientTag: String): PlusAccount {
        val o = getJson(
            client,
            "$apiBase/v1/account",
            mapOf("Authorization" to "Bearer $idToken", "X-Pleiad-Client" to clientTag),
        )
        return PlusAccount.fromJson(o)
    }

    /** POST <apiBase><path> with the ID token (the ticket calls). Throws PlusApiError. */
    fun postAuthed(client: OkHttpClient, apiBase: String, idToken: String, clientTag: String, path: String, payload: JSONObject): JSONObject =
        postJson(client, "$apiBase$path", payload, mapOf("Authorization" to "Bearer $idToken", "X-Pleiad-Client" to clientTag))

    /** GET <apiBase><path> with the ID token (workspace and cloud-host calls). Throws PlusApiError. */
    fun getAuthed(client: OkHttpClient, apiBase: String, idToken: String, clientTag: String, path: String): JSONObject =
        getJson(client, "$apiBase$path", mapOf("Authorization" to "Bearer $idToken", "X-Pleiad-Client" to clientTag))

    /**
     * [method] <apiBase><path> with the ID token and a raw body (or none). The profile image calls:
     * PUT /v1/account/avatar (the image bytes), POST /v1/account/avatar/google ({}), DELETE /v1/account/avatar.
     * Throws PlusApiError.
     */
    fun sendAuthed(client: OkHttpClient, apiBase: String, idToken: String, clientTag: String, method: String, path: String,
        bytes: ByteArray?, contentType: String = "application/octet-stream"): JSONObject {
        val body = bytes?.toRequestBody(contentType.toMediaType())
        val req = Request.Builder().url("$apiBase$path").method(method, body)
            .header("Authorization", "Bearer $idToken").header("X-Pleiad-Client", clientTag)
            .header(ADMISSION_HEADER, ADMISSION_MARK).build()
        client.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw errorFrom(r)
            return JSONObject(r.body?.string().orEmpty().ifEmpty { "{}" })
        }
    }

    /** GET <apiBase><path> with the ID token for bytes (the profile image); more than [maxBytes] is a 413. Throws PlusApiError. */
    fun getBytesAuthed(client: OkHttpClient, apiBase: String, idToken: String, clientTag: String, path: String, maxBytes: Int): ByteArray {
        val req = Request.Builder().url("$apiBase$path")
            .header("Authorization", "Bearer $idToken").header("X-Pleiad-Client", clientTag)
            .header(ADMISSION_HEADER, ADMISSION_MARK).build()
        client.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw errorFrom(r)
            val source = r.body?.source() ?: return ByteArray(0)
            // read one byte past the limit so a larger body is told apart without reading all of it
            source.request(maxBytes + 1L)
            val have = source.buffer.size
            if (have > maxBytes) throw PlusApiError(413, "too_large")
            return source.buffer.readByteArray()
        }
    }

    /** GET /v1/hosts with the current account token. */
    fun fetchHosts(client: OkHttpClient, apiBase: String, idToken: String, clientTag: String): List<PlusHost> {
        val o = getJson(client, "$apiBase/v1/hosts", mapOf("Authorization" to "Bearer $idToken", "X-Pleiad-Client" to clientTag))
        val rows = o.optJSONArray("hosts") ?: return emptyList()
        return (0 until rows.length()).mapNotNull { i ->
            val h = rows.optJSONObject(i) ?: return@mapNotNull null
            val hostId = h.optString("hostId")
            val publicKey = h.optString("publicKey")
            if (hostId.isEmpty() || publicKey.isEmpty()) return@mapNotNull null
            fun instant(name: String): Long? = try { java.time.Instant.parse(h.optString(name)).toEpochMilli() } catch (_: Exception) { null }
            PlusHost(hostId, publicKey, h.optString("name"), h.optString("platform"), h.optBoolean("online"), instant("lastSeenAt"), instant("createdAt"))
        }
    }
}

/**
 * Keeps the sealed session record and the in-memory ID token. All blocking calls run on the caller's thread
 * (the plugin's worker); `idToken()` is synchronized so concurrent asks share one refresh.
 * A refresh is one request per call: the gap between retries is a time to wait for, never a sleep while the
 * session is held (the screen's calls queue on the same lock).
 */
class PlusSession(
    private val store: SessionStore,
    private val client: OkHttpClient = Http.client,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val log: (String) -> Unit = {},
) {
    interface SessionStore {
        fun load(): SessionRecord?
        fun save(r: SessionRecord)
        fun clear()
    }

    companion object {
        const val EXPIRY_MARGIN_MS = 5 * 60 * 1000L      // refresh this long before the ID token expires
        const val RETRY_DELAY_MS = 60 * 1000L            // between refresh retries on network errors / 5xx
        const val MAX_ATTEMPTS = 5                       // total tries before giving up until the next screen poke
        val FATAL_REFRESH_ERRORS = setOf("TOKEN_EXPIRED", "USER_DISABLED", "USER_NOT_FOUND", "INVALID_REFRESH_TOKEN")
    }

    @Volatile private var idToken: String? = null
    @Volatile private var idTokenExpiresAt: Long = 0
    @Volatile var account: PlusAccount? = null
        private set

    /** "failed" (the login itself failed) | "unreachable" | "relogin" | null. */
    @Volatile var error: String? = null
        private set

    /** Failed refreshes in a row; at [MAX_ATTEMPTS] only a UI poke (force) tries again. */
    @Volatile private var failures = 0
    /** A background ask does not refresh again before this time (the gap after a failure). */
    @Volatile private var retryAt = 0L

    fun record(): SessionRecord? = store.load()

    fun signedIn(): Boolean = store.load() != null

    /**
     * Called whenever the (fresh or last-good) config is applied: a session sealed under a different token project is
     * dropped once and the user is asked to sign in again.
     */
    fun onConfig(config: PlusConfig?) {
        val s = store.load() ?: return
        val pid = config?.tokenProjectId ?: return
        if (pid != s.tokenProjectId) {
            signOut()
            error = "relogin"
        }
    }

    fun signIn(t: TokenBundle) {
        store.save(SessionRecord(t.refreshToken, t.uid, t.email, t.tokenProjectId, t.apiKey, nowMs()))
        idToken = t.idToken
        idTokenExpiresAt = t.expiresAtMs
        error = null
        failures = 0
        retryAt = 0
    }

    /**
     * The image was changed or removed just now (the version the api gave back): the next state shows it without
     * reading /v1/account again. Only for the signed-in [uid] (a sign-out or another account in between drops it).
     */
    @Synchronized
    fun noteAvatar(uid: String, version: Long?) {
        if (store.load()?.uid != uid) return
        val a = account ?: return
        account = a.copy(avatarKnown = true, avatarVersion = version)
    }

    /** The name was changed just now (what the api gave back; null: none). Like [noteAvatar], only for the signed-in [uid]. */
    @Synchronized
    fun noteProfile(uid: String, displayName: String?) {
        if (store.load()?.uid != uid) return
        val a = account ?: return
        account = a.copy(displayName = PlusProfile.valid(displayName))
    }

    fun signOut() {
        store.clear()
        idToken = null
        idTokenExpiresAt = 0
        account = null
    }

    /**
     * The current ID token; refreshes when it expires within [EXPIRY_MARGIN_MS]. Null when signed out.
     * A failed refresh hands back the token it has. force (the screen asked): try now, once.
     */
    @Synchronized
    fun idToken(refreshUrl: String?, force: Boolean = false): String? {
        val s = store.load() ?: return null
        val t = idToken
        if (!force && t != null && idTokenExpiresAt - nowMs() > EXPIRY_MARGIN_MS) return t
        // after a failure, wait out the gap; with the budget spent, hand back what we have until a UI poke
        if (!force && (failures >= MAX_ATTEMPTS || nowMs() < retryAt)) return t
        val url = refreshUrl ?: return t
        refreshOnce(url, s)
        return idToken
    }

    @Synchronized
    fun idTokenForUid(refreshUrl: String?, uid: String, force: Boolean = false): String? {
        val token = idToken(refreshUrl, force)
        if (token != null && (store.load()?.uid != uid || PlusIdToken.uid(token) != uid)) throw PlusApiError(403, "forbidden")
        return token
    }

    private fun refreshOnce(refreshUrl: String, cur: SessionRecord) {
        try {
            val r = PlusApi.refresh(client, refreshUrl, cur.apiKey, cur.refreshToken)
            idToken = r.idToken
            idTokenExpiresAt = nowMs() + r.expiresInSec * 1000
            if (r.refreshToken != null && r.refreshToken != cur.refreshToken) store.save(cur.copy(refreshToken = r.refreshToken))
            error = null
            failures = 0
            retryAt = 0
            return
        } catch (e: PlusApiError) {
            if (e.status == 400 && e.detail in FATAL_REFRESH_ERRORS) {
                log("refresh: permanent error ${e.detail}; signed out")
                signOut()
                error = null // signed out, not an error banner
                return
            }
            log("refresh: http ${e.status} ${e.code}".trim())
        } catch (e: IOException) {
            log("refresh: network error")
        } catch (e: Exception) {
            log("refresh: ${e.javaClass.simpleName}")
        }
        error = "unreachable"
        failures = minOf(failures + 1, MAX_ATTEMPTS)
        retryAt = nowMs() + RETRY_DELAY_MS
    }

    /**
     * GET /v1/account. On 401 the ID token is refreshed once and the read retried; a second 401 signs out.
     * Call from the worker thread.
     */
    @Synchronized
    fun fetchAccount(apiBase: String, refreshUrl: String?, clientTag: String) {
        var t = idToken(refreshUrl) ?: run { account = null; return }
        try {
            account = PlusApi.fetchAccount(client, apiBase, t, clientTag)
            error = null
        } catch (e: PlusApiError) {
            if (e.status == 401) {
                t = idToken(refreshUrl, force = true) ?: run { signOut(); return }
                try {
                    account = PlusApi.fetchAccount(client, apiBase, t, clientTag)
                    error = null
                    return
                } catch (e2: PlusApiError) {
                    if (e2.status == 401) { signOut(); return }
                    log("account: http ${e2.status} ${e2.code}".trim())
                    error = "unreachable"
                    return
                } catch (e2: Exception) {
                    log("account: ${e2.javaClass.simpleName}")
                    error = "unreachable"
                    return
                }
            }
            log("account: http ${e.status} ${e.code}".trim())
            error = "unreachable"
        } catch (e: Exception) {
            log("account: ${e.javaClass.simpleName}")
            error = "unreachable"
        }
    }
}
