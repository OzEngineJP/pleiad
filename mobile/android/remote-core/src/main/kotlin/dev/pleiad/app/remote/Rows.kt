package dev.pleiad.app.remote

// The phone side of the rows stores (/v1/rows/*, relay/rows/contract.mjs): which stores a host window may read, and the
// HTTP calls to them. Credentials are added here and never go to the page (the app's RowsBridge).

import java.io.Closeable
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.TimeUnit
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

object Rows {
    const val EVENTS_PATH = "/v1/rows/events"
    private val POST_PATHS = setOf("/v1/rows/list", "/v1/rows/changes", "/v1/rows/read", "/v1/items/read", "/v1/items/write")

    // relay/items/contract.mjs and client.mjs: UTF-8 bytes for the cap, UTF-16 units for upload time.
    const val WRITE_BYTES = 64 * 1024 * 1024
    fun timeoutMs(length: Int) = 30_000L + (length + 99L) / 100

    fun postPath(path: String?): Boolean = path in POST_PATHS
    fun eventsPath(path: String?): Boolean = path == EVENTS_PATH

    /** One rows store: the Plus account ([uid] set), or one own relay with the hosts this device is paired with there. */
    class Store internal constructor(val key: String, val uid: String?, private val baseUrl: String, private val hosts: List<HostCreds>) {
        val plus: Boolean get() = uid != null

        fun matches(target: String?): Boolean = target == (uid?.let { "plus:$it" } ?: "server:$baseUrl")

        fun url(path: String): String = if (plus) baseUrl.trimEnd('/') + path else httpUrl(baseUrl, path)

        /** [plusToken] is the ID token for the Plus store; an own relay takes the device tokens. */
        fun headers(plusToken: String? = null): Map<String, String> =
            if (plus) mapOf("authorization" to "Bearer ${plusToken.orEmpty()}")
            else mapOf(
                "authorization" to "Bearer ${hosts.joinToString(",") { it.token }}",
                "x-pleiad-host" to hosts.joinToString(",") { it.hostId },
                "x-pleiad-device" to hosts.joinToString(",") { it.deviceId },
            )
    }

    /**
     * The stores a host window may read. The window's page comes from the host it is connected to, so the line is the same
     * as for the account (HostActivity.accountState): a host connected via Plus with the signed-in account is the user's
     * own PC and gets every store; any other host may be someone else's PC and gets only the own relay it is on.
     *
     * [window] is the record of the window's host on [route]; [own] the credentials of the via="own" records;
     * [uid] the signed-in account and [plusUsable] whether Plus is on for it.
     */
    fun stores(window: HostRecord?, route: String, own: List<HostCreds>, plusApi: String, uid: String?, plusUsable: Boolean): List<Store> {
        val mine = route == "plus" && uid != null && window?.uid == uid
        val readable = when {
            mine -> own
            route == "own" && window != null -> own.filter { it.relayUrl == window.relayUrl }
            else -> emptyList()
        }
        val relays = readable.groupBy { it.relayUrl }.map { (relayUrl, list) ->
            val hosts = list.sortedBy { it.hostId }
            Store(key("own", relayUrl, *hosts.map { it.hostId }.toTypedArray()), null, relayUrl, hosts)
        }
        return if (mine && plusUsable) relays + Store(key("plus", plusApi, uid!!), uid, plusApi, emptyList()) else relays
    }

    /** What the page holds instead of the address and the credentials: it only has to stay the same for the same store. */
    private fun key(vararg parts: String): String = Base64.getUrlEncoder().withoutPadding()
        .encodeToString(MessageDigest.getInstance("SHA-256").digest(parts.joinToString("\n").toByteArray(Charsets.UTF_8)))

    /** The rows endpoints are HTTP on the same relay origin as the device's WebSocket route. */
    fun httpUrl(relayUrl: String, path: String): String {
        val ws = PairingCodec.relayWsUrl(relayUrl, path)
        return when {
            ws.startsWith("wss://") -> "https://" + ws.removePrefix("wss://")
            ws.startsWith("ws://") -> "http://" + ws.removePrefix("ws://")
            else -> throw PairError("relay-url", "invalid")
        }
    }
}

/** Incremental SSE parser for the rows nudge stream. Only whether each complete event has data matters here. */
class RowsEventParser {
    private var rest = ""

    /** One entry per event [text] completed: true for a data event, false for a comment (the keepalive). */
    fun feed(text: String): List<Boolean> {
        rest += text
        val events = mutableListOf<Boolean>()
        while (true) {
            val end = rest.indexOf("\n\n")
            if (end < 0) return events
            events.add(rest.substring(0, end).lineSequence().any { it.startsWith("data:") })
            rest = rest.substring(end + 2)
        }
    }
}

data class RowsReply(val status: Int, val body: String)

/** HTTP on the shared client: no automatic redirects, so the credentials go only to the address above. */
class RowsHttp(client: OkHttpClient = Http.client) {
    private val json = "application/json; charset=utf-8".toMediaType()
    private val calls = client.newBuilder().readTimeout(30, TimeUnit.SECONDS).callTimeout(35, TimeUnit.SECONDS).build()

    // The store sends a comment line every 25 seconds; a line that stays silent this long is dead.
    private val streams = client.newBuilder().readTimeout(75, TimeUnit.SECONDS).build()

    /** POST and return the status and body even for a refusal (the page maps the status to the rows error code). */
    fun post(url: String, headers: Map<String, String>, body: String): RowsReply {
        val content = body.toRequestBody(json)
        val client = if (url.endsWith("/v1/items/write")) {
            if (content.contentLength() > Rows.WRITE_BYTES) return RowsReply(413, "{\"error\":\"TOO_LARGE\"}")
            val ms = Rows.timeoutMs(body.length)
            calls.newBuilder().writeTimeout(ms, TimeUnit.MILLISECONDS).callTimeout(ms, TimeUnit.MILLISECONDS).build()
        } else calls
        val req = request(url, headers).post(content).build()
        client.newCall(req).execute().use { res -> return RowsReply(res.code, res.body?.string().orEmpty()) }
    }

    /**
     * Open an event stream on its own thread. onOpen receives the HTTP status; onEvent is called once per SSE event, true
     * for a data event and false for a keepalive (the text is not passed on). onClose receives the failure, or null for
     * an end or a close().
     */
    fun events(url: String, headers: Map<String, String>, onOpen: (Int) -> Unit, onEvent: (Boolean) -> Unit, onClose: (Exception?) -> Unit): Closeable {
        val call = streams.newCall(request(url, headers).header("accept", "text/event-stream").get().build())
        val thread = Thread({
            try {
                call.execute().use { res ->
                    onOpen(res.code)
                    val source = res.body?.source()
                    if (res.isSuccessful && source != null) {
                        val parser = RowsEventParser()
                        while (true) {
                            val line = source.readUtf8Line() ?: break
                            parser.feed(line + "\n").forEach(onEvent)
                        }
                    }
                }
                onClose(null)
            } catch (e: Exception) {
                onClose(if (call.isCanceled()) null else e)
            }
        }, "rows-events")
        thread.isDaemon = true
        thread.start()
        return Closeable { call.cancel() }
    }

    private fun request(url: String, headers: Map<String, String>): Request.Builder {
        val req = Request.Builder().url(url)
        for ((name, value) in headers) req.header(name, value)
        return req
    }
}
