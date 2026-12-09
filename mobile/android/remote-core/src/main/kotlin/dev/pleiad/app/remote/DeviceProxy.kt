package dev.pleiad.app.remote

// Kotlin port of core/remote/device-proxy.mjs (docs/specs/remote-relay.md option A): one per host, listening on
// 127.0.0.1, carrying the WebView's HTTP, /ws and /voice-ws over the DeviceLink channel. The UI is the host's web/ unchanged.
//
// Auth is the same shape as the host's server (so web/ needs no change):
//   - the WebView opens http://127.0.0.1:<p>/?token=<proxy token>; a matching ?token= gets an HttpOnly SameSite=Strict
//     cookie back, later css/js/images pass by cookie. /ws and /voice-ws need ?token= (web/client.mjs and web/voice/link.mjs add it).
//   - Host header must be 127.0.0.1:<p> (DNS rebinding) -> 403; no/wrong token -> 401
//   - HTTP GET, HEAD and same-origin JSON POST to the workspace API; WebSocket only on /ws (the screen) and /voice-ws
//     (a call's audio; the host decides whether to take it, core/remote/forward.mjs). Apps with this advertise
//     plyRemote.voice = true (HostActivity.kt), so the web can tell an older app that 404s /voice-ws.
// The token is random per start and never sent to the host (?token= and the cookie are dropped here).
//
// Threads: one per local connection. It blocks on socket I/O and on a queue of events coming from the loop, so the
// loop never blocks. Credit (release) is returned after the bytes were written to the local socket (§4.3).
// The WebSocket's early host messages (WS_ACCEPT and `ready` arrive in the same read) are queued from the moment the
// stream is opened, so nothing is lost before the 101 is written (the ordering race from the desktop work).
// Every HTTP response is `Connection: close` (no keep-alive bookkeeping; loopback connections are cheap).
// With a staticCacheFile, the web/ shell is answered from the device's saved bundle once the host confirmed it on the
// page load (StaticCache.kt, docs/specs/remote-relay.md); auth, Host and method checks come first, as for any request.

import java.io.BufferedInputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

/** Strings the proxy shows (the app supplies them from its resources). */
interface ProxyTexts {
    fun locale(): String = "en"
    fun title(state: String): String
    fun body(state: String): String
    fun title(state: String, cloud: Boolean): String = title(state)
    fun body(state: String, cloud: Boolean): String = body(state)
    fun tokenRequired(): String
    fun lost(): String
    /** The notice page's back button (shown only where the app provides window.backToHosts). */
    fun backToHosts(): String
}

object DefaultTexts : ProxyTexts {
    override fun title(state: String) = when (state) {
        "revoked" -> "This device was revoked on the host"
        "reapprove" -> "This device needs to be allowed again on the host"
        "blocked" -> "This account can't use the official relay"
        "limit" -> "This account has reached its limit"
        "paused" -> "Pleiad Plus is temporarily unavailable"
        "signed-out" -> "Not signed in"
        "update" -> "Please update Pleiad"
        "removed" -> "This PC was removed from the Plus account"
        else -> "Can't reach the host"
    }
    override fun body(state: String) = when (state) {
        "revoked" -> "Pair this device again."
        "reapprove" -> "Allow this device on the host screen, then reopen the app."
        "host-offline" -> "Make sure Pleiad is running on the host. This page opens automatically once connected."
        "blocked" -> "This account can't use the official relay."
        "limit" -> "This account has reached its limit."
        "paused" -> "Pleiad Plus is temporarily unavailable. The connection will resume when it is available."
        "signed-out" -> "Sign in to Pleiad Plus to connect to this host."
        "update" -> "This version of Pleiad can't use the official relay. Please update Pleiad."
        "removed" -> "On that PC, select \"Register this PC again\" under Settings › Pleiad Plus to connect again."
        else -> "Can't reach the relay. Check your network. This page opens automatically once connected."
    }
    override fun title(state: String, cloud: Boolean) = when {
        cloud && state == "host-offline" -> "The cloud host is stopped or starting"
        cloud && state == "blocked" -> "This account can't use the cloud host"
        else -> title(state)
    }
    override fun body(state: String, cloud: Boolean) = when {
        cloud && state == "host-offline" -> "It will open automatically once connected. If it stays stopped, go back and tap \"Try again\"."
        cloud && state == "blocked" -> "Check your subscription, then go back and tap \"Try again\"."
        else -> body(state)
    }
    override fun tokenRequired() = "A token is required (open this from the app)"
    override fun lost() = "Lost the connection to the host"
    override fun backToHosts() = "Back"
}

class DeviceProxy(
    val loop: Loop,
    creds: HostCreds,
    keyPair: KeyPair,
    wantPort: Int = 0,
    app: String = "",
    name: String = "",
    shell: String = "mobile",
    backoff: Backoff = Backoff(),
    connectTimeoutMs: Long = 15_000,
    private val requestWaitMs: Long = 10_000,
    private val texts: ProxyTexts = DefaultTexts,
    private val log: (String) -> Unit = {},
    staticCacheFile: java.io.File? = null,
    plusIdToken: (() -> String?)? = null,
    plusReadmit: ((String) -> HostCreds?)? = null,
    plusTicket: ((String, KeyPair) -> String?)? = null,
) {
    companion object {
        private val WORKSPACE_DATA_PATH = Regex("/workspace-data/[a-z][a-zA-Z]+")
        /** The WebSocket paths carried to the host: the screen (/ws) and a call's audio (/voice-ws, web/voice/link.mjs). */
        val WS_PATHS = setOf("/ws", "/voice-ws")
        const val PROXY_COOKIE = "pleiad_remote_token"
        private const val STATIC_FETCH_MS = 120_000L
        private const val WS_PAUSE_ABOVE = 256 * 1024L
        private const val MAX_WS_MESSAGE = 64L * 1024 * 1024
        private const val MAX_HEAD = 32 * 1024
        private const val BIND_ATTEMPTS = 6
        private const val BIND_RETRY_MS = 250L
        /** How long close() waits for the accept loops to leave (see close()). */
        private const val ACCEPT_JOIN_NS = 1_000_000_000L
        internal fun normalizedPagePath(path: String): String? = try {
            val uri = java.net.URI(path).normalize()
            if (!path.startsWith("/") || uri.rawAuthority != null || uri.isAbsolute) null
            else java.net.URI(null, null, uri.path, null).normalize().path
        } catch (_: Exception) { null }

        internal fun isIsolatedPath(path: String): Boolean = normalizedPagePath(path)?.let {
            it.startsWith("/viz/") || it.startsWith("/f/")
        } ?: false

        /** Sec-Fetch-Site of a file-page request: absent, same-origin or none (core/page-auth.mjs fetchSiteOk). */
        internal fun fetchSiteOk(site: String?): Boolean = site == null || site == "same-origin" || site == "none"

        internal fun pageResponseLimit(path: String, isolated: Boolean = false): Long {
            if (isolated) return 32L * 1024 * 1024
            val p = normalizedPagePath(path) ?: return 0
            if (!p.startsWith("/_pleiad/")) return 0
            return (if (p.endsWith("/api/raw")) 32L else 8L) * 1024 * 1024
        }
        private val PASS_REQUEST = setOf(
            "accept", "accept-language", "accept-encoding", "cache-control", "pragma",
            "if-none-match", "if-modified-since", "if-range", "range", "user-agent",
        )
        private val DROP_RESPONSE = setOf(
            "set-cookie", "set-cookie2", "connection", "keep-alive", "transfer-encoding", "upgrade",
            "proxy-authenticate", "proxy-connection", "te", "trailer",
        )
        private val REASONS = mapOf(
            101 to "Switching Protocols", 200 to "OK", 204 to "No Content", 206 to "Partial Content", 301 to "Moved Permanently",
            302 to "Found", 304 to "Not Modified", 400 to "Bad Request", 401 to "Unauthorized", 403 to "Forbidden", 404 to "Not Found",
            405 to "Method Not Allowed", 416 to "Range Not Satisfiable", 500 to "Internal Server Error", 502 to "Bad Gateway",
            503 to "Service Unavailable",
        )
        private val pool = Executors.newCachedThreadPool { r -> Thread(r, "pleiad-proxy").also { it.isDaemon = true } }

        fun escapeHtml(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;")
    }

    val link = DeviceLink(loop, creds, keyPair, app, name, shell, backoff, connectTimeoutMs, log = log, plusIdToken = plusIdToken, plusReadmit = plusReadmit, plusTicket = plusTicket)
    private val wantPort = if (wantPort in 1024..65535) wantPort else 0
    @Volatile var port = 0; private set
    @Volatile var isolatedPort = 0; private set
    val token: String = PairingCodec.b64urlEncode(randomBytes(32))
    @Volatile var creds: HostCreds = creds; private set
    private var server: ServerSocket? = null
    private val isolatedServers = mutableListOf<ServerSocket>()
    private val sockets = ConcurrentHashMap.newKeySet<Socket>()
    /** The threads running acceptLoop (one per listener). close() waits for them, see below. */
    private val acceptors = ConcurrentHashMap.newKeySet<Thread>()
    @Volatile var closed = false; private set
    val staticCache = staticCacheFile?.let { StaticCache(it, log) }
    private class StaticCheck { val done = java.util.concurrent.CountDownLatch(1); @Volatile var bundle: StaticBundle? = null }
    private val staticLock = Any()
    private var staticCheck: StaticCheck? = null

    /** The URL the WebView opens (contains the token: never log it). */
    val url: String get() = "http://127.0.0.1:$port/?token=$token"

    fun onStatus(fn: (LinkStatus) -> Unit) = link.onStatus(fn)

    fun updateCredentials(next: HostCreds) {
        if (next == creds) return
        creds = next
        link.retryNow(next)
    }

    /** Listen and start connecting. Blocking (binds the socket); call off the main thread. */
    fun start(): DeviceProxy {
        val lo = InetAddress.getByName("127.0.0.1")
        val ss = bindListener(lo)
        server = ss
        port = ss.localPort
        startAcceptor(ss)
        try {
            val listeners = bindIsolatedListeners(lo)
            isolatedServers.addAll(listeners)
            isolatedPort = listeners.first().localPort
            for (listener in listeners) startAcceptor(listener, true)
        } catch (e: IOException) { log("remote proxy: isolated pages unavailable (${e.message})") }
        link.start()
        return this
    }

    private fun bindIsolatedListeners(lo: InetAddress): List<ServerSocket> {
        val v6 = InetAddress.getByName("::1")
        val hasIPv6 = NetworkInterface.getByInetAddress(v6) != null
        for (attempt in 0 until BIND_ATTEMPTS) {
            val v4 = ServerSocket(0, 64, lo)
            try {
                return if (hasIPv6) listOf(v4, ServerSocket(v4.localPort, 64, v6)) else listOf(v4)
            } catch (e: IOException) {
                v4.close()
                if (attempt == BIND_ATTEMPTS - 1) throw e
            }
        }
        throw IOException("page listeners unavailable")
    }

    /**
     * The WebView's origin is this port, and its localStorage (the open conversation) goes with it.
     * So the saved port is kept: SO_REUSEADDR lets us bind over the previous run's TIME_WAIT
     * connections, and a still-held port is retried briefly before falling back to a random one.
     */
    private fun bindListener(lo: InetAddress): ServerSocket {
        if (wantPort != 0) {
            var last: IOException? = null
            for (attempt in 0 until BIND_ATTEMPTS) {
                if (attempt > 0) {
                    try { Thread.sleep(BIND_RETRY_MS) } catch (_: InterruptedException) { break }
                }
                val ss = ServerSocket()
                try {
                    ss.reuseAddress = true
                    ss.bind(InetSocketAddress(lo, wantPort), 64)
                    return ss
                } catch (e: IOException) {
                    last = e
                    try { ss.close() } catch (_: IOException) {}
                }
            }
            log("remote proxy: port $wantPort unavailable (${last?.message})")
        }
        val ss = ServerSocket()
        ss.reuseAddress = true
        try {
            ss.bind(InetSocketAddress(lo, 0), 64)
        } catch (e: IOException) {
            try { ss.close() } catch (_: IOException) {}
            throw e
        }
        return ss
    }

    fun retryNow(newCreds: HostCreds? = null, newKeyPair: KeyPair? = null) {
        if (newCreds != null) creds = newCreds
        link.retryNow(newCreds, newKeyPair)
    }

    fun close() {
        if (closed) return
        closed = true
        link.stop()
        try { server?.close() } catch (_: IOException) {}
        for (ss in isolatedServers) try { ss.close() } catch (_: IOException) {}
        // A thread parked in accept() still holds the listening socket (the JDK's poll keeps the fd), so a
        // connection arriving just after close() can be accepted and the port stays open until that accept returns.
        // Wait for the accept loops to leave, so close() really released the ports before it returns. Bounded: a
        // stuck accept must not hold the caller (it is woken by the close above, or by the next connection).
        val deadline = System.nanoTime() + ACCEPT_JOIN_NS
        for (t in acceptors) {
            val leftMs = (deadline - System.nanoTime()) / 1_000_000
            if (leftMs <= 0) break
            try { t.join(leftMs) } catch (_: InterruptedException) { Thread.currentThread().interrupt(); break }
        }
        for (s in sockets) try { s.close() } catch (_: IOException) {}
        sockets.clear()
    }

    /** Run acceptLoop on the shared pool, remembering the thread so close() can wait for it. */
    private fun startAcceptor(ss: ServerSocket, isolated: Boolean = false) {
        pool.execute {
            val me = Thread.currentThread()
            acceptors.add(me)
            try { acceptLoop(ss, isolated) } finally { acceptors.remove(me) }
        }
    }

    private fun acceptLoop(ss: ServerSocket, isolated: Boolean = false) {
        while (!closed) {
            val s = try { ss.accept() } catch (_: IOException) { break }
            sockets.add(s)
            if (closed) { sockets.remove(s); s.close(); break }
            pool.execute {
                try { handle(s, isolated) } catch (_: Exception) {} finally {
                    sockets.remove(s)
                    try { s.close() } catch (_: IOException) {}
                }
            }
        }
    }

    // ── request parsing ──

    private class Request(val method: String, val target: String, val headers: Map<String, String>)

    private fun readHead(input: InputStream): Request? {
        val buf = java.io.ByteArrayOutputStream()
        var state = 0
        while (true) {
            val c = input.read()
            if (c < 0) return null
            buf.write(c)
            if (buf.size() > MAX_HEAD) return null
            state = when {
                c == '\r'.code && (state == 0 || state == 2) -> state + 1
                c == '\n'.code && (state == 1 || state == 3) -> state + 1
                else -> 0
            }
            if (state == 4) break
        }
        val lines = String(buf.toByteArray(), Charsets.ISO_8859_1).split("\r\n")
        val parts = lines[0].split(" ")
        if (parts.size < 3) return null
        val headers = LinkedHashMap<String, String>()
        for (line in lines.drop(1)) {
            if (line.isEmpty()) continue
            val i = line.indexOf(':')
            if (i <= 0) continue
            val k = line.substring(0, i).trim().lowercase()
            val v = line.substring(i + 1).trim()
            headers[k] = headers[k]?.let { if (k == "cookie") "$it; $v" else "$it, $v" } ?: v
        }
        return Request(parts[0].uppercase(), parts[1], headers)
    }

    private fun tokenEq(given: String?, token: String): Boolean {
        if (given == null) return false
        return MessageDigest.isEqual(given.toByteArray(Charsets.UTF_8), token.toByteArray(Charsets.UTF_8))
    }

    private fun tokenFromCookie(header: String?): String? {
        for (part in (header ?: "").split(';')) {
            val kv = part.trim()
            val i = kv.indexOf('=')
            if (i > 0 && kv.substring(0, i) == PROXY_COOKIE) return try { URLDecoder.decode(kv.substring(i + 1), "UTF-8") } catch (_: Exception) { null }
        }
        return null
    }

    /** Split the target into path and query params; returns (path, rawQuery without token, token). */
    private fun splitTarget(target: String): Triple<String, String, String?>? {
        if (!target.startsWith("/")) return null
        val q = target.indexOf('?')
        val path = if (q < 0) target else target.substring(0, q)
        val query = if (q < 0) "" else target.substring(q + 1)
        var token: String? = null
        val kept = mutableListOf<String>()
        for (p in query.split('&')) {
            if (p.isEmpty()) continue
            val i = p.indexOf('=')
            val k = try { URLDecoder.decode(if (i < 0) p else p.substring(0, i), "UTF-8") } catch (_: Exception) { return null }
            if (k == "token") {
                if (token == null) token = try { URLDecoder.decode(if (i < 0) "" else p.substring(i + 1), "UTF-8") } catch (_: Exception) { return null }
            } else kept.add(p)
        }
        return Triple(path, kept.joinToString("&"), token)
    }

    private fun writeSimple(out: OutputStream, status: Int, contentType: String?, body: ByteArray, extra: Map<String, String> = emptyMap()) {
        val sb = StringBuilder("HTTP/1.1 $status ${REASONS[status] ?: ""}\r\n")
        if (contentType != null) sb.append("Content-Type: $contentType\r\n")
        for ((k, v) in extra) sb.append("$k: $v\r\n")
        sb.append("Content-Length: ${body.size}\r\nConnection: close\r\n\r\n")
        out.write(sb.toString().toByteArray(Charsets.UTF_8))
        out.write(body)
        out.flush()
    }

    fun unavailablePage(state: String): String {
        // no automatic reload while the host refuses this device (revoked, or waiting to be allowed again), or the PC
        // was removed from the Plus account
        val revoked = state == "revoked" || state == "reapprove" || state == "removed"
        val cloud = creds.cloudTenantId != null
        val title = texts.title(state, cloud)
        val body = texts.body(state, cloud)
        val hostName = creds.hostName
        return """<!doctype html>
<html lang="${escapeHtml(texts.locale())}"><head><meta charset="utf-8">${if (revoked) "" else "<meta http-equiv=\"refresh\" content=\"5\">"}
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${escapeHtml(title)}</title>
<style>:root{--font:"Segoe UI",-apple-system,BlinkMacSystemFont,"Yu Gothic UI","Hiragino Sans","Noto Sans JP",system-ui,sans-serif}body{font:16px/1.6 var(--font);margin:0;display:grid;place-items:center;min-height:100vh;color:#333;background:#f6f6f4}
main{max-width:28rem;padding:24px}h1{font-size:18px;margin:0 0 8px}p{margin:0;color:#666}
button{margin-top:20px;padding:10px 16px;font:inherit;color:inherit;background:transparent;border:1px solid #9995;border-radius:8px}button[hidden]{display:none}
@media (prefers-color-scheme:dark){body{color:#ddd;background:#1c1c1c}p{color:#aaa}}</style></head>
<body><main data-remote-state="${escapeHtml(state)}"><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p>${if (hostName.isNotEmpty()) "<p>${escapeHtml(hostName)}</p>" else ""}<button type="button" id="back-to-hosts" hidden>${escapeHtml(texts.backToHosts())}</button></main>
<script>/* the app's host window injects window.backToHosts (HostActivity); without it (a plain browser) the button stays hidden */
var b=document.getElementById('back-to-hosts');if(typeof window.backToHosts==='function'){b.hidden=false;b.onclick=function(){window.backToHosts()}}</script></body></html>
"""
    }

    private fun unavailable(out: OutputStream, req: Request, state: String, message: String?) {
        val wantsHtml = req.method == "GET" && (req.headers["accept"] ?: "").contains("text/html")
        val extra = mapOf("Cache-Control" to "no-store", "X-Pleiad-Remote-State" to state)
        if (wantsHtml) writeSimple(out, 503, "text/html; charset=utf-8", unavailablePage(state).toByteArray(Charsets.UTF_8), extra)
        else writeSimple(out, 502, "text/plain; charset=utf-8", (message ?: texts.title("host-offline", creds.cloudTenantId != null)).toByteArray(Charsets.UTF_8), extra)
    }

    // ── connection ──

    internal sealed class Ev {
        class Ready(val ch: Channel?, val err: LinkUnavailable?) : Ev()
        class Opened(val stream: Stream?, val err: Exception?) : Ev()
        class Response(val head: JSONObject) : Ev()
        class Data(val chunk: ByteArray, val release: Release) : Ev()
        object End : Ev()
        class Reset(val code: Int) : Ev()
        object Accept : Ev()
        class Reject(val status: Int) : Ev()
        class Message(val data: ByteArray, val text: Boolean, val release: Release) : Ev()
        class Close(val code: Int, val reason: String) : Ev()
        class Pong(val payload: ByteArray) : Ev()
        class LocalClose(val code: Int, val reason: String) : Ev()
        object LocalGone : Ev()
    }

    private fun handle(s: Socket, isolated: Boolean = false) {
        s.tcpNoDelay = true
        s.soTimeout = 30_000
        val input = BufferedInputStream(s.getInputStream())
        val out = s.getOutputStream().buffered()
        val req = readHead(input) ?: return
        val expectedHost = if (isolated) "localhost:$isolatedPort" else "127.0.0.1:$port"
        if (req.headers["host"] != expectedHost) return writeSimple(out, 403, "text/plain; charset=utf-8", "forbidden".toByteArray())
        val (path, restQuery, qToken) = splitTarget(req.target) ?: return writeSimple(out, 400, null, ByteArray(0))
        if (normalizedPagePath(path) == null) return writeSimple(out, 400, null, ByteArray(0))
        val forwardPath = if (restQuery.isEmpty()) path else "$path?$restQuery"
        val isUpgrade = (req.headers["upgrade"] ?: "").equals("websocket", ignoreCase = true)
        if (isolated && (isUpgrade || !isIsolatedPath(path))) return writeSimple(out, 403, null, ByteArray(0))
        // File pages: same check as the host's page entrance (core/page-auth.mjs). Only same-origin or the address bar
        if (!isolated && !isUpgrade && pageResponseLimit(path) > 0 && !fetchSiteOk(req.headers["sec-fetch-site"])) {
            return writeSimple(out, 403, "text/plain; charset=utf-8", "forbidden".toByteArray())
        }
        if (isUpgrade) {
            if (path !in WS_PATHS) return writeSimple(out, 404, null, ByteArray(0))
            if (!tokenEq(qToken, token)) return writeSimple(out, 401, null, ByteArray(0))
            return handleWs(s, input, out, req, forwardPath)
        }
        val workspacePost = !isolated && req.method == "POST" && WORKSPACE_DATA_PATH.matches(path)
        val queryOk = !workspacePost && !isolated && pageResponseLimit(path) == 0L && tokenEq(qToken, token)
        if (!isolated && !queryOk && !tokenEq(tokenFromCookie(req.headers["cookie"]), token)) {
            return writeSimple(out, 401, "text/plain; charset=utf-8", texts.tokenRequired().toByteArray(Charsets.UTF_8))
        }
        var bodyLength: Long? = null
        if (workspacePost) {
            val origin = req.headers["origin"]
            if (!fetchSiteOk(req.headers["sec-fetch-site"]) || (origin != null && origin != "http://$expectedHost")) {
                return writeSimple(out, 403, null, ByteArray(0))
            }
            if (!req.headers["content-type"].orEmpty().substringBefore(';').trim().equals("application/json", ignoreCase = true)) {
                return writeSimple(out, 415, null, ByteArray(0))
            }
            bodyLength = req.headers["content-length"]?.toLongOrNull()
            if (bodyLength == null || bodyLength < 0 || "transfer-encoding" in req.headers) {
                return writeSimple(out, 400, null, ByteArray(0))
            }
        } else if (req.method != "GET" && req.method != "HEAD") {
            return writeSimple(out, 405, "text/plain; charset=utf-8", "method not allowed".toByteArray(), mapOf("Allow" to "GET, HEAD"))
        }
        handleHttp(s, input, out, req, path, restQuery, queryOk, isolated, bodyLength)
    }

    private fun sendBody(input: InputStream, stream: Stream, length: Long) {
        val buffer = ByteArray(64 * 1024)
        val written = LinkedBlockingQueue<Boolean>()
        var remaining = length
        while (remaining > 0) {
            val n = input.read(buffer, 0, minOf(remaining, buffer.size.toLong()).toInt())
            if (n < 0) throw IOException("incomplete request body")
            val chunk = buffer.copyOf(n)
            loop.post { stream.write(chunk) { error -> written.put(error == null) } }
            if (written.poll(30, TimeUnit.SECONDS) != true) throw IOException("request body disconnected")
            remaining -= n
        }
        loop.post { stream.end() }
    }

    private fun awaitChannel(q: LinkedBlockingQueue<Ev>): Ev.Ready {
        link.ready(requestWaitMs) { ch, err -> q.put(Ev.Ready(ch, err)) }
        return q.poll(requestWaitMs + 5_000, TimeUnit.MILLISECONDS) as? Ev.Ready ?: Ev.Ready(null, LinkUnavailable("offline"))
    }

    /** One GET over the channel, read whole (blocking; for the static bundle). */
    private fun fetchOver(ch: Channel, path: String, headers: Map<String, String>): StaticFetch {
        val q = LinkedBlockingQueue<Ev>()
        val head = JSONObject().put("method", "GET").put("path", path).put("headers", JSONObject(headers))
        loop.post {
            try {
                val st = ch.openHttp(head)
                st.listener = object : StreamListener {
                    override fun onResponse(head: JSONObject) { q.put(Ev.Response(head)) }
                    override fun onData(chunk: ByteArray, release: Release) { q.put(Ev.Data(chunk, release)) }
                    override fun onEnd() { q.put(Ev.End) }
                    override fun onReset(code: Int, remote: Boolean) { q.put(Ev.Reset(code)) }
                }
                st.end()
                q.put(Ev.Opened(st, null))
            } catch (e: Exception) {
                q.put(Ev.Opened(null, e))
            }
        }
        val end = System.currentTimeMillis() + STATIC_FETCH_MS
        val opened = q.poll(STATIC_FETCH_MS, TimeUnit.MILLISECONDS) as? Ev.Opened ?: throw IOException("static bundle: timeout")
        val stream = opened.stream ?: throw IOException("static bundle: ${opened.err?.message}")
        var status = 0
        val got = HashMap<String, String>()
        val body = java.io.ByteArrayOutputStream()
        try {
            while (true) {
                val ev = q.poll(maxOf(0L, end - System.currentTimeMillis()), TimeUnit.MILLISECONDS) ?: throw IOException("static bundle: timeout")
                when (ev) {
                    is Ev.Response -> {
                        status = ev.head.optInt("status", 0)
                        val hs = ev.head.optJSONObject("headers") ?: JSONObject()
                        for (k in hs.keys()) {
                            val v = hs.get(k)
                            got[k.lowercase()] = if (v is JSONArray) (0 until v.length()).joinToString(", ") { v.get(it).toString() } else v.toString()
                        }
                    }
                    is Ev.Data -> {
                        try {
                            if (body.size() + ev.chunk.size > StaticBundleCodec.MAX_BYTES) throw IOException("static bundle: too large")
                            body.write(ev.chunk)
                        } finally { ev.release() }
                    }
                    is Ev.End -> return StaticFetch(status, got, body.toByteArray())
                    is Ev.Reset -> throw IOException("static bundle: reset ${ev.code}")
                    else -> {}
                }
            }
        } catch (e: IOException) {
            loop.post { if (!stream.destroyed) stream.reset(ResetCode.CANCEL) }
            while (true) { val ev = q.poll() ?: break; if (ev is Ev.Data) ev.release() }
            throw e
        }
    }

    /** The bundle that may be served now, or null. A page load always asks the host again; other requests share the last answer. */
    private fun localBundle(cache: StaticCache, ch: Channel, pageLoad: Boolean): StaticBundle? {
        val check = synchronized(staticLock) {
            staticCheck?.takeIf { !pageLoad } ?: StaticCheck().also { c ->
                staticCheck = c
                pool.execute { try { c.bundle = cache.check { p, h -> fetchOver(ch, p, h) } } finally { c.done.countDown() } }
            }
        }
        check.done.await(STATIC_FETCH_MS + 5_000, TimeUnit.MILLISECONDS)
        return check.bundle
    }

    private fun writeLocal(out: OutputStream, req: Request, file: StaticFile, queryOk: Boolean) {
        val sb = StringBuilder("HTTP/1.1 200 OK\r\ncontent-type: ${file.type}\r\ncontent-length: ${file.body.size}\r\n")
        if (queryOk) sb.append("set-cookie: $PROXY_COOKIE=$token; HttpOnly; SameSite=Strict; Path=/\r\n")
        sb.append("connection: close\r\n\r\n")
        out.write(sb.toString().toByteArray(Charsets.UTF_8))
        if (req.method != "HEAD") out.write(file.body)
        out.flush()
    }

    private fun pagePorts() = JSONObject().put("main", port).put("pages", port).put("isolated", isolatedPort)

    private fun handleHttp(s: Socket, input: InputStream, out: OutputStream, req: Request, path: String, restQuery: String, queryOk: Boolean,
        isolated: Boolean, bodyLength: Long?) {
        val forwardPath = if (restQuery.isEmpty()) path else "$path?$restQuery"
        val q = LinkedBlockingQueue<Ev>()
        val ready = awaitChannel(q)
        val ch = ready.ch ?: return unavailable(out, req, ready.err?.state ?: "offline", null)
        val cache = staticCache
        if (bodyLength == null && !isolated && cache != null && restQuery.isEmpty()) {
            val pageLoad = path == "/" || path == "/index.html"
            val file = localBundle(cache, ch, pageLoad)?.files?.get(if (pageLoad) "/index.html" else path)
            if (file != null) return writeLocal(out, req, file, queryOk)
        }
        val headers = JSONObject()
        for ((k, v) in req.headers) if (k in PASS_REQUEST) headers.put(k, v)
        val limit = pageResponseLimit(path, isolated)
        if (limit > 0) headers.put("accept-encoding", "identity")
        // The host checks the same header, so pass it on page routes only
        if (!isolated && (limit > 0 || bodyLength != null)) req.headers["sec-fetch-site"]?.let { headers.put("sec-fetch-site", it) }
        if (bodyLength != null) headers.put("content-type", "application/json")
        val head = JSONObject().put("method", req.method).put("path", forwardPath).put("headers", headers).put("pagePorts", pagePorts())
        if (isolated) head.put("destination", "isolated")
        loop.post {
            try {
                val st = ch.openHttp(head)
                st.listener = object : StreamListener {
                    override fun onResponse(head: JSONObject) { q.put(Ev.Response(head)) }
                    override fun onData(chunk: ByteArray, release: Release) { q.put(Ev.Data(chunk, release)) }
                    override fun onEnd() { q.put(Ev.End) }
                    override fun onReset(code: Int, remote: Boolean) { q.put(Ev.Reset(code)) }
                }
                if (bodyLength == null) st.end()
                q.put(Ev.Opened(st, null))
            } catch (e: Exception) {
                q.put(Ev.Opened(null, e))
            }
        }
        val opened = q.take() as Ev.Opened
        val stream = opened.stream ?: return unavailable(out, req, "offline", opened.err?.message)
        var headersSent = false
        var received = 0L
        try {
            if (bodyLength != null) sendBody(input, stream, bodyLength)
            while (true) {
                val ev = q.poll(10, TimeUnit.MINUTES) ?: break
                when (ev) {
                    is Ev.Response -> {
                        val status = ev.head.optInt("status", 502).let { if (it in 100..599) it else 502 }
                        val sb = StringBuilder("HTTP/1.1 $status ${REASONS[status] ?: ""}\r\n")
                        val hs = ev.head.optJSONObject("headers") ?: JSONObject()
                        if (limit > 0 && req.method != "HEAD") {
                            for (k in hs.keys()) {
                                if (k.equals("content-length", true) && (hs.optString(k).toLongOrNull() ?: 0) > limit) throw IOException("page response too large")
                                if (k.equals("content-encoding", true) && hs.optString(k) != "identity") throw IOException("compressed page response")
                            }
                        }
                        for (k in hs.keys()) {
                            val key = k.lowercase()
                            if (key in DROP_RESPONSE || key.startsWith("proxy-")) continue
                            val v = hs.get(k)
                            val values = if (v is JSONArray) (0 until v.length()).map { v.get(it).toString() } else listOf(v.toString())
                            for (value in values) if (!value.contains('\r') && !value.contains('\n')) sb.append("$key: $value\r\n")
                        }
                        if (queryOk) sb.append("set-cookie: $PROXY_COOKIE=$token; HttpOnly; SameSite=Strict; Path=/\r\n")
                        sb.append("connection: close\r\n\r\n")
                        out.write(sb.toString().toByteArray(Charsets.UTF_8))
                        headersSent = true
                    }
                    is Ev.Data -> {
                        try {
                            received += ev.chunk.size
                            if (limit > 0 && received > limit) throw IOException("page response too large")
                            out.write(ev.chunk)
                            if (q.isEmpty()) out.flush()
                        } finally {
                            ev.release()
                        }
                    }
                    is Ev.End -> { out.flush(); return }
                    is Ev.Reset -> {
                        if (headersSent) { out.flush(); s.close(); return }
                        return when (ev.code) {
                            ResetCode.FORBIDDEN -> writeSimple(out, 403, "text/plain; charset=utf-8", "forbidden".toByteArray())
                            ResetCode.CHANNEL_CLOSED -> unavailable(out, req, if (link.state == "connected") "offline" else link.state, texts.lost())
                            else -> writeSimple(out, 502, "text/plain; charset=utf-8", "bad gateway".toByteArray())
                        }
                    }
                    else -> {}
                }
            }
        } catch (e: IOException) {
            // The WebView cancelled the load: drop the stream too
            val st = stream
            loop.post { if (!st.destroyed) st.reset(ResetCode.CANCEL) }
            if (!headersSent) try { writeSimple(out, 502, "text/plain; charset=utf-8", "bad gateway".toByteArray()) } catch (_: IOException) {}
            // Return the credit of anything still queued
            while (true) { val ev = q.poll() ?: break; if (ev is Ev.Data) ev.release() }
        }
    }

    private fun handleWs(s: Socket, input: InputStream, out: OutputStream, req: Request, forwardPath: String) {
        val key = req.headers["sec-websocket-key"]
        if (key == null || req.headers["sec-websocket-version"] != "13") return writeSimple(out, 400, null, ByteArray(0))
        val q = LinkedBlockingQueue<Ev>()
        val ready = awaitChannel(q)
        val ch = ready.ch ?: return writeSimple(out, 502, null, ByteArray(0))
        val protocols = (req.headers["sec-websocket-protocol"] ?: "").split(',').map { it.trim() }.filter { it.isNotEmpty() }
        val head = JSONObject().put("path", forwardPath).put("protocols", JSONArray(protocols)).put("pagePorts", pagePorts())
        loop.post {
            try {
                val st = ch.openWs(head)
                // From here on every host event is queued (early messages wait for the 101 below)
                st.listener = object : StreamListener {
                    override fun onAccept() { q.put(Ev.Accept) }
                    override fun onReject(status: Int) { q.put(Ev.Reject(status)) }
                    override fun onMessage(data: ByteArray, text: Boolean, release: Release) { q.put(Ev.Message(data, text, release)) }
                    override fun onClose(code: Int, reason: String) { q.put(Ev.Close(code, reason)) }
                    override fun onReset(code: Int, remote: Boolean) { q.put(Ev.Reset(code)) }
                }
                q.put(Ev.Opened(st, null))
            } catch (e: Exception) {
                q.put(Ev.Opened(null, e))
            }
        }
        val opened = q.take() as Ev.Opened
        val stream = opened.stream ?: return writeSimple(out, 502, null, ByteArray(0))
        // Wait for the host's answer; ignore (keep) messages until then
        val early = ArrayDeque<Ev>()
        var outcome: Int? = null
        while (outcome == null) {
            val ev = q.poll(requestWaitMs + 20_000, TimeUnit.MILLISECONDS)
            outcome = when (ev) {
                null -> 502
                is Ev.Accept -> 101
                is Ev.Reject -> ev.status
                is Ev.Reset -> if (ev.code == ResetCode.FORBIDDEN) 403 else 502
                else -> { early.addLast(ev); null }
            }
        }
        if (outcome != 101) {
            loop.post { if (!stream.destroyed) stream.reset(ResetCode.CANCEL) }
            for (ev in early) if (ev is Ev.Message) ev.release()
            return writeSimple(out, outcome, null, ByteArray(0))
        }
        val sb = StringBuilder("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n")
        sb.append("Sec-WebSocket-Accept: ${Ws.acceptKey(key)}\r\n")
        if (protocols.isNotEmpty()) sb.append("Sec-WebSocket-Protocol: ${protocols[0]}\r\n")
        sb.append("\r\n")
        try {
            out.write(sb.toString().toByteArray(Charsets.US_ASCII))
            out.flush()
        } catch (e: IOException) {
            loop.post { if (!stream.destroyed) stream.reset(ResetCode.CANCEL) }
            return
        }
        s.soTimeout = 0
        // Put the early events back in front of the queue
        if (early.isNotEmpty()) {
            val rest = ArrayList<Ev>()
            q.drainTo(rest)
            for (ev in early) q.put(ev)
            for (ev in rest) q.put(ev)
        }
        bridge(s, input, out, stream, q)
    }

    /** The local WebSocket <-> the stream. This thread writes; a second thread reads the WebView's frames. */
    private fun bridge(s: Socket, input: InputStream, out: OutputStream, stream: Stream, q: LinkedBlockingQueue<Ev>) {
        val inflightLock = Object()
        var inflight = 0L
        val localClosed = java.util.concurrent.atomic.AtomicBoolean(false)
        val reader = Thread({
            val parts = java.io.ByteArrayOutputStream()
            var msgOpcode = -1
            try {
                while (true) {
                    val f = Ws.readFrame(input, MAX_WS_MESSAGE)
                    when (f.opcode) {
                        Ws.OP_PING -> q.put(Ev.Pong(f.payload))
                        Ws.OP_PONG -> {}
                        Ws.OP_CLOSE -> {
                            val code = if (f.payload.size >= 2) ((f.payload[0].toInt() and 0xff) shl 8) or (f.payload[1].toInt() and 0xff) else 1005
                            val reason = if (f.payload.size > 2) String(f.payload, 2, f.payload.size - 2, Charsets.UTF_8) else ""
                            q.put(Ev.LocalClose(code, reason))
                            return@Thread
                        }
                        Ws.OP_TEXT, Ws.OP_BINARY, Ws.OP_CONT -> {
                            if (f.opcode == Ws.OP_CONT) { if (msgOpcode < 0) throw Ws.ProtocolError(1002, "unexpected continuation") }
                            else { if (msgOpcode >= 0) throw Ws.ProtocolError(1002, "expected continuation"); msgOpcode = f.opcode }
                            if (parts.size().toLong() + f.payload.size > MAX_WS_MESSAGE) throw Ws.ProtocolError(1009, "message too large")
                            parts.write(f.payload)
                            if (f.fin) {
                                val data = parts.toByteArray()
                                val text = msgOpcode == Ws.OP_TEXT
                                parts.reset()
                                msgOpcode = -1
                                synchronized(inflightLock) { inflight += data.size }
                                loop.post {
                                    val release = { synchronized(inflightLock) { inflight -= data.size; inflightLock.notifyAll() } }
                                    if (stream.destroyed || stream.localDone) { release(); return@post }
                                    stream.send(data, text) { err ->
                                        release()
                                        if (err != null) q.put(Ev.LocalGone)
                                    }
                                }
                                // Back-pressure: stop reading the WebView while too much is in flight to the host
                                synchronized(inflightLock) {
                                    while (inflight > WS_PAUSE_ABOVE && !localClosed.get()) inflightLock.wait(1000)
                                }
                            }
                        }
                        else -> throw Ws.ProtocolError(1002, "unknown opcode")
                    }
                }
            } catch (e: Ws.ProtocolError) {
                q.put(Ev.LocalClose(e.closeCode, ""))
            } catch (_: Exception) {
                q.put(Ev.LocalGone)
            }
        }, "pleiad-proxy-ws-read")
        reader.isDaemon = true
        reader.start()

        var sentClose = false
        try {
            loop@ while (true) {
                val ev = q.take()
                when (ev) {
                    is Ev.Message -> {
                        try {
                            if (!sentClose) {
                                Ws.writeFrame(out, if (ev.text) Ws.OP_TEXT else Ws.OP_BINARY, ev.data)
                                if (q.isEmpty()) out.flush()
                            }
                        } finally {
                            ev.release()
                        }
                    }
                    is Ev.Pong -> { if (!sentClose) { Ws.writeFrame(out, Ws.OP_PONG, ev.payload); out.flush() } }
                    is Ev.Close -> {
                        // The host closed: pass it on, answer the host, and end the local socket
                        val code = Ws.sendableCode(ev.code)
                        if (!sentClose) { Ws.writeFrame(out, Ws.OP_CLOSE, Ws.closePayload(code, ev.reason)); out.flush(); sentClose = true }
                        loop.post { if (!stream.destroyed) stream.close(code, ev.reason) }
                        break@loop
                    }
                    is Ev.LocalClose -> {
                        // The WebView closed (or broke the protocol): echo the close, then tell the host
                        val code = Ws.sendableCode(if (ev.code == 1005) 1000 else ev.code)
                        if (!sentClose) { try { Ws.writeFrame(out, Ws.OP_CLOSE, Ws.closePayload(code, "")); out.flush() } catch (_: IOException) {}; sentClose = true }
                        loop.post { if (!stream.destroyed) stream.close(code, ev.reason) }
                        break@loop
                    }
                    is Ev.Reset -> break@loop        // channel lost / host dropped it: 1006 to the WebView (no close frame)
                    is Ev.LocalGone -> {
                        loop.post { if (!stream.destroyed) stream.close(Ws.sendableCode(1006), "") }
                        break@loop
                    }
                    else -> {}
                }
            }
        } catch (_: IOException) {
            loop.post { if (!stream.destroyed && !stream.localDone) stream.close(1000, "") }
        } finally {
            localClosed.set(true)
            synchronized(inflightLock) { inflightLock.notifyAll() }
            try { s.close() } catch (_: IOException) {}
            // Credit for anything we'll never deliver
            releaseQueuedWsMessages(q)
            // Late host messages after this point: release immediately
            loop.post {
                if (!stream.destroyed) stream.listener = object : StreamListener {}
                // A callback already in flight can enqueue after the first drain but before listener replacement.
                // The stream callbacks run on the loop, so swapping the listener and this drain close that race.
                releaseQueuedWsMessages(q)
            }
        }
    }
}

internal fun releaseQueuedWsMessages(q: LinkedBlockingQueue<DeviceProxy.Ev>) {
    while (true) {
        val ev = q.poll() ?: return
        if (ev is DeviceProxy.Ev.Message) ev.release()
    }
}
