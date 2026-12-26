package dev.pleiad.app.remote

import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The rows stores of a host window (Rows.kt): which stores each window gets, what is sent to them, and the HTTP calls.
// The same calls against the real relay are in InteropTest.
class RowsTest {
    private val hostA = "a".repeat(26)
    private val hostB = "b".repeat(26)
    private val hostC = "c".repeat(26)
    private val plusApi = "https://api.example/"

    private fun creds(hostId: String, relayUrl: String) =
        HostCreds(hostId, ByteArray(32), relayUrl, "d-${hostId[0]}", "token-${hostId[0]}", "pc", "own")

    private fun window(hostId: String, relayUrl: String, via: String, uid: String? = null) =
        HostRecord(hostId, "pc", "", relayUrl, "", "d", 0, null, null, null, via, uid)

    private val own = listOf(creds(hostB, "https://relay.one"), creds(hostA, "https://relay.one"), creds(hostC, "wss://relay.two"))

    private fun stores(window: HostRecord?, route: String, uid: String? = "user-1", plusUsable: Boolean = true) =
        Rows.stores(window, route, own, plusApi, uid, plusUsable)

    @Test fun aPlusWindowOfTheSignedInAccountGetsEveryStore() {
        val all = stores(window(hostA, "https://relay.plus", "plus", "user-1"), "plus")
        assertEquals(listOf(false, false, true), all.map { it.plus })
        assertEquals("user-1", all.last().uid)
        assertEquals(listOf(false, false, true), all.map { it.matches("plus:user-1") })
        assertEquals(listOf(false, true, false), all.map { it.matches("server:wss://relay.two") })
        assertTrue(all.none { it.matches("plus:user-2") || it.matches(null) })
        assertEquals("https://api.example/v1/rows/list", all.last().url("/v1/rows/list"))
        assertEquals(mapOf("authorization" to "Bearer id-token"), all.last().headers("id-token"))
        assertEquals("https://relay.one/v1/rows/list", all[0].url("/v1/rows/list"))
        assertEquals("https://relay.two/v1/rows/events", all[1].url("/v1/rows/events"))
        assertEquals(
            mapOf("authorization" to "Bearer token-a,token-b", "x-pleiad-host" to "$hostA,$hostB", "x-pleiad-device" to "d-a,d-b"),
            all[0].headers(),
        )
        assertEquals("Plus off: the own relays stay", 2, stores(window(hostA, "r", "plus", "user-1"), "plus", plusUsable = false).size)
    }

    @Test fun anOwnRelayWindowGetsOnlyTheRelayItIsOn() {
        val got = stores(window(hostC, "wss://relay.two", "own"), "own")
        assertEquals(1, got.size)
        assertFalse(got[0].plus)
        assertEquals("Bearer token-c", got[0].headers()["authorization"])
    }

    @Test fun otherWindowsGetNothing() {
        assertTrue("a Plus record of another account", stores(window(hostA, "r", "plus", "user-2"), "plus").isEmpty())
        assertTrue("signed out", stores(window(hostA, "r", "plus", "user-1"), "plus", uid = null).isEmpty())
        assertTrue("no record", stores(null, "own").isEmpty())
        assertTrue("no record on Plus", stores(null, "plus").isEmpty())
    }

    @Test fun theKeyStaysTheSameAndTellsNothing() {
        val window = window(hostA, "r", "plus", "user-1")
        val keys = stores(window, "plus").map { it.key }
        assertEquals(keys, stores(window, "plus").map { it.key })
        assertEquals("distinct", 3, keys.toSet().size)
        assertTrue(keys.all { it.matches(Regex("[A-Za-z0-9_-]{43}")) })
        val other = Rows.stores(window(hostA, "r", "plus", "user-2"), "plus", own, plusApi, "user-2", true).last().key
        assertFalse("another account has another key", other == keys.last())
    }

    @Test fun onlyTheRowsPathsPass() {
        assertTrue(listOf("/v1/rows/list", "/v1/rows/changes", "/v1/rows/read", "/v1/items/read", "/v1/items/write").all(Rows::postPath))
        assertTrue(listOf(null, "", "/v1/items/put", "/v1/items/remove", "/v1/items/write?x", "/v1/items/read/../write", "/v1/rows/put", "/v1/rows/remove", "/v1/rows/events", "/v1/rows/list/../put", "/v1/hosts").none(Rows::postPath))
        assertEquals(30_002L, Rows.timeoutMs(101))
        assertEquals(701_089L, Rows.timeoutMs(Rows.WRITE_BYTES))
        assertFalse(Rows.eventsPath("/v1/items/events"))
        assertTrue(Rows.eventsPath("/v1/rows/events"))
        assertFalse(Rows.eventsPath("/v1/rows/list"))
    }

    @Test fun eachEventIsToldOnceWhereverTheBytesAreCut() {
        val parser = RowsEventParser()
        assertEquals(listOf(false), parser.feed(": keepalive\n\nda"))
        assertEquals(emptyList<Boolean>(), parser.feed("ta: {}\n"))
        assertEquals(listOf(true, true), parser.feed("\ndata: {}\n\n"))
    }

    // ── HTTP ──

    private val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    private val base = "http://127.0.0.1:${server.localPort}"
    private val seen = LinkedBlockingQueue<Pair<String, String>>() // request line, authorization

    init {
        Thread {
            while (!server.isClosed) {
                val s = try { server.accept() } catch (_: Exception) { break }
                Thread { try { serve(s) } catch (_: Exception) {} }.apply { isDaemon = true }.start()
            }
        }.apply { isDaemon = true }.start()
    }

    private fun serve(s: Socket) = s.use {
        val input = BufferedReader(InputStreamReader(s.getInputStream(), Charsets.ISO_8859_1))
        val out = s.getOutputStream()
        val line = input.readLine() ?: return
        var length = 0
        var auth = ""
        while (true) {
            val h = input.readLine() ?: return
            if (h.isEmpty()) break
            if (h.lowercase().startsWith("content-length:")) length = h.substringAfter(':').trim().toInt()
            if (h.lowercase().startsWith("authorization:")) auth = h.substringAfter(':').trim()
        }
        repeat(length) { input.read() }
        seen.put(line to auth)
        fun answer(head: String, body: String = "") {
            out.write("HTTP/1.1 $head\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray())
            out.flush()
        }
        when (line.split(" ")[1]) {
            "/refused" -> answer("401 Unauthorized", "{\"error\":\"UNAUTHORIZED\"}")
            "/moved" -> answer("302 Found\r\nLocation: $base/elsewhere")
            "/events", "/quiet" -> {
                out.write("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n: \n\ndata: {}\n\n".toByteArray())
                out.flush()
                if (line.contains("/quiet")) input.read() // until the client goes
            }
            else -> answer("200 OK", "{}")
        }
    }

    @After fun close() { server.close() }

    private val auth = mapOf("authorization" to "Bearer secret")

    @Test fun aRefusalComesBackWithItsStatus() {
        val reply = RowsHttp().post("$base/refused", auth, "{}")
        assertEquals(RowsReply(401, "{\"error\":\"UNAUTHORIZED\"}"), reply)
        assertEquals("POST /refused HTTP/1.1" to "Bearer secret", seen.take())
    }

    @Test fun aRedirectIsNotFollowed() {
        assertEquals(302, RowsHttp().post("$base/moved", auth, "{}").status)
        seen.take()
        assertNull("the credentials went nowhere else", seen.poll(300, TimeUnit.MILLISECONDS))
    }

    private fun listen(path: String): Pair<LinkedBlockingQueue<String>, java.io.Closeable> {
        val got = LinkedBlockingQueue<String>()
        val stream = RowsHttp().events("$base$path", auth, { got.put("open $it") }, { got.put(if (it) "data" else "alive") }, { got.put(if (it == null) "end" else "error") })
        return got to stream
    }

    private fun LinkedBlockingQueue<String>.next() = poll(10, TimeUnit.SECONDS)

    @Test fun aStreamTellsOpenEachEventAndItsEnd() {
        val (got, _) = listen("/events")
        assertEquals(listOf("open 200", "alive", "data", "end"), listOf(got.next(), got.next(), got.next(), got.next()))
    }

    @Test fun closingAStreamEndsIt() {
        val (got, stream) = listen("/quiet")
        assertEquals(listOf("open 200", "alive", "data"), listOf(got.next(), got.next(), got.next()))
        stream.close()
        assertEquals("end", got.next())
    }

    @Test fun aRefusedStreamTellsItsStatus() {
        val (got, _) = listen("/refused")
        assertEquals(listOf("open 401", "end"), listOf(got.next(), got.next()))
    }
}
