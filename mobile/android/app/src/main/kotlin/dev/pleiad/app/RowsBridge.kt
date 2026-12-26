package dev.pleiad.app

// The host window's rows-store bridge. Credentials stay here: the page sees only opaque store keys, HTTP statuses,
// JSON bodies and data-event nudges. Which stores a window gets and which paths pass are decided by remote-core's Rows.

import dev.pleiad.app.remote.Rows
import dev.pleiad.app.remote.RowsHttp
import dev.pleiad.app.remote.RowsReply
import java.io.Closeable
import org.json.JSONArray
import org.json.JSONObject

/** All calls block (network, the sealed files): call them off the main thread. */
class RowsBridge(private val app: PleiadApp, private val hostId: String, private val route: () -> String) {
    private val http = RowsHttp()

    /** The events endpoint refused the ID token: the next try takes a fresh one (the page reconnects by itself). */
    @Volatile private var staleToken = false

    private fun stores(): List<Rows.Store> {
        val (records, own) = app.device.store.hostsWithCredentials("own")
        val state = app.plus.stateJson()
        val usable = state.optString("plus") == "on" && state.optString("login") == "in" && state.optString("status") == "plus"
        val via = route()
        val window = records.find { it.hostId == hostId && it.via == via }
        return Rows.stores(window, via, own, BuildConfig.PLUS_API, app.plus.currentUid(), usable)
    }

    private fun store(key: String?): Rows.Store? = stores().firstOrNull { it.key == key }

    fun keys(): JSONArray {
        val out = JSONArray()
        for (store in stores()) out.put(JSONObject().put("key", store.key).put("plus", store.plus))
        return out
    }

    private fun plusReply(store: Rows.Store, path: String, body: String): RowsReply {
        val signedOut = RowsReply(401, "{\"error\":\"UNAUTHORIZED\"}")
        // another account signed in since the page took the key: never send as them
        if (app.plus.currentUid() != store.uid) return signedOut
        val reply = http.post(store.url(path), store.headers(app.plus.idToken() ?: return signedOut), body)
        if (reply.status != 401) return reply
        val again = app.plus.currentIdToken()
        if (again == null || app.plus.currentUid() != store.uid) return reply
        return http.post(store.url(path), store.headers(again), body)
    }

    /** POST one rows endpoint. The result is always { status, body }; a transport failure is status 0. */
    fun post(key: String?, path: String?, body: String?): JSONObject {
        val reply = try {
            val store = store(key)
            when {
                path == null || !Rows.postPath(path) -> RowsReply(404, "{\"error\":\"NOT_FOUND\"}")
                store == null -> RowsReply(501, "{\"error\":\"NO_STORAGE\"}")
                store.plus -> plusReply(store, path, body.orEmpty())
                else -> http.post(store.url(path), store.headers(), body.orEmpty())
            }
        } catch (_: Exception) {
            RowsReply(0, "")
        }
        return JSONObject().put("status", reply.status).put("body", reply.body)
    }

    /**
     * Open the events endpoint. emit receives the messages for the page: open { status }, data and alive (the store's
     * keepalive: the page gives up on a line that stays silent), then end or error.
     * The returned Closeable stops the request.
     */
    fun events(key: String?, path: String?, emit: (JSONObject) -> Unit): Closeable {
        fun message(event: String) = JSONObject().put("event", event)
        fun refuse(status: Int): Closeable {
            emit(message("open").put("status", status))
            emit(message("end"))
            return Closeable { }
        }
        return try {
            val store = store(key)
            when {
                path == null || !Rows.eventsPath(path) -> refuse(404)
                store == null -> refuse(501)
                else -> {
                    var token: String? = null
                    if (store.plus) {
                        if (app.plus.currentUid() != store.uid) return refuse(401)
                        token = (if (staleToken) app.plus.currentIdToken() else app.plus.idToken()) ?: return refuse(401)
                        staleToken = false
                    }
                    http.events(store.url(path), store.headers(token),
                        onOpen = { status ->
                            if (status == 401 && store.plus) staleToken = true
                            emit(message("open").put("status", status))
                        },
                        onEvent = { data -> emit(message(if (data) "data" else "alive")) },
                        onClose = { error -> emit(message(if (error == null) "end" else "error")) },
                    )
                }
            }
        } catch (_: Exception) {
            emit(message("error"))
            Closeable { }
        }
    }
}
