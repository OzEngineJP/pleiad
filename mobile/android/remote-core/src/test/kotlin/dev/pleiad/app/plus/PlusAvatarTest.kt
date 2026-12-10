package dev.pleiad.app.plus

import com.sun.net.httpserver.HttpServer
import dev.pleiad.app.remote.Http
import java.io.IOException
import java.net.InetSocketAddress
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

// The profile image on the phone: the same rules as the desktop's core/plus/avatar.mjs and web/plus-avatar.mjs.

private class BytesApi {
    data class Hit(val method: String, val path: String, val query: String?, val type: String?, val body: ByteArray,
                   val auth: String?, val client: String?, val admission: String?)

    val hits = CopyOnWriteArrayList<Hit>()
    var respond: (Hit) -> Pair<Int, ByteArray> = { 200 to "{}".toByteArray() }
    private val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
    val url: String get() = "http://127.0.0.1:${server.address.port}"

    init {
        server.createContext("/") { ex ->
            val h = ex.requestHeaders
            val hit = Hit(ex.requestMethod, ex.requestURI.path, ex.requestURI.rawQuery, h.getFirst("Content-Type"),
                ex.requestBody.readBytes(), h.getFirst("Authorization"), h.getFirst("X-Pleiad-Client"), h.getFirst(PlusApi.ADMISSION_HEADER))
            hits.add(hit)
            val (status, bytes) = respond(hit)
            ex.sendResponseHeaders(status, if (bytes.isEmpty()) -1 else bytes.size.toLong())
            if (bytes.isNotEmpty()) ex.responseBody.use { it.write(bytes) }
            ex.close()
        }
        server.start()
    }

    fun stop() = server.stop(0)
}

private const val TAG = "android/0.1.0-test"

private fun webp(size: Int = 64): ByteArray =
    "RIFF".toByteArray() + byteArrayOf(0, 0, 0, 0) + "WEBP".toByteArray() + ByteArray(size - 12)
private fun jpeg(size: Int = 64): ByteArray = byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte()) + ByteArray(size - 3)
private fun png(size: Int = 64): ByteArray =
    byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) + ByteArray(size - 8)
private fun b64(b: ByteArray) = Base64.getEncoder().encodeToString(b)
private fun jwt(uid: String): String {
    val payload = Base64.getUrlEncoder().withoutPadding().encodeToString("""{"sub":"$uid"}""".toByteArray(Charsets.UTF_8))
    return "eyJhbGciOiJSUzI1NiJ9.$payload.sig"
}

private fun memoryStore() = object : PlusSession.SessionStore {
    var record: SessionRecord? = null
    override fun load() = record
    override fun save(r: SessionRecord) { record = r }
    override fun clear() { record = null }
}

private fun tokenBundle(uid: String, expiresAtMs: Long = 1_000_000L + 3600_000) =
    TokenBundle(jwt(uid), "refresh-$uid", expiresAtMs, uid = uid, email = "$uid@example.com",
        tokenProjectId = "test-project", apiKey = "test-api-key")

class PlusAvatarTest {
    private val api = BytesApi()

    @After fun stop() = api.stop()

    @Test fun `avatarVersion is known only when the account says it`() {
        assertEquals(false to null, PlusAvatar.versionOf(JSONObject("""{"email":"a@example.com"}""")))
        assertEquals(true to null, PlusAvatar.versionOf(JSONObject("""{"avatarVersion":null}""")))
        assertEquals(true to 1733900000000L, PlusAvatar.versionOf(JSONObject("""{"avatarVersion":1733900000000}""")))
        assertEquals(true to 3L, PlusAvatar.versionOf(JSONObject("""{"avatarVersion":3}""")))
        for (bad in listOf("0", "-1", "1.5", "\"3\"", "true", "9007199254740992")) {
            assertEquals(bad, false to null, PlusAvatar.versionOf(JSONObject("""{"avatarVersion":$bad}""")))
        }
        assertNull(PlusAvatar.savedVersion(JSONObject("""{"avatarVersion":null}""")))
        assertEquals(9L, PlusAvatar.savedVersion(JSONObject("""{"avatarVersion":9}""")))
    }

    @Test fun `the account carries the image fields`() {
        val a = PlusAccount.fromJson(JSONObject("""{"email":"a@example.com","avatarVersion":5,"googlePhoto":true}"""))
        assertTrue(a.avatarKnown); assertEquals(5L, a.avatarVersion); assertTrue(a.googlePhoto)
        val old = PlusAccount.fromJson(JSONObject("""{"email":"a@example.com"}"""))
        assertFalse(old.avatarKnown); assertNull(old.avatarVersion); assertFalse(old.googlePhoto)
    }

    @Test fun `only WebP JPEG and PNG up to 100 KB are sent`() {
        assertEquals("image/webp", PlusAvatar.type(webp()))
        assertEquals("image/jpeg", PlusAvatar.type(jpeg()))
        assertEquals("image/png", PlusAvatar.type(png()))
        assertNull(PlusAvatar.type("GIF89a......".toByteArray()))
        assertNull(PlusAvatar.type(jpeg(11)))

        assertArrayEquals(webp(), PlusAvatar.bytes(b64(webp())))
        assertArrayEquals(jpeg(PlusAvatar.MAX_BYTES), PlusAvatar.bytes(b64(jpeg(PlusAvatar.MAX_BYTES))))
        assertNull(PlusAvatar.bytes(b64(jpeg(PlusAvatar.MAX_BYTES + 1))))
        assertNull(PlusAvatar.bytes(b64("GIF89a......".toByteArray())))
        assertNull(PlusAvatar.bytes("data:image/webp;base64," + b64(webp())))
        assertNull(PlusAvatar.bytes(""))
        assertNull(PlusAvatar.bytes(null))
    }

    @Test fun `the page gets a data URL`() {
        assertEquals("data:image/jpeg;base64," + b64(jpeg()), PlusAvatar.dataUrl(jpeg()))
        assertNull(PlusAvatar.dataUrl("not an image".toByteArray()))
        assertNull(PlusAvatar.dataUrl(png(PlusAvatar.MAX_BYTES + 1)))
    }

    @Test fun `results are a version or a status`() {
        assertEquals(7L, PlusAvatar.result { 7L }.getLong("avatarVersion"))
        assertTrue(PlusAvatar.result { null }.let { it.has("avatarVersion") && it.isNull("avatarVersion") })
        assertEquals(409, PlusAvatar.result { throw PlusApiError(409, "no_google_photo") }.getInt("status"))
        assertEquals(0, PlusAvatar.result { throw IOException("down") }.getInt("status"))
    }

    @Test fun `uid and path`() {
        assertTrue(PlusAvatar.validUid("u_1-A"))
        assertFalse(PlusAvatar.validUid("../x"))
        assertFalse(PlusAvatar.validUid(""))
        assertFalse(PlusAvatar.validUid(null))
        assertEquals("/v1/avatars/u1?v=5", PlusAvatar.path("u1", 5))
    }

    @Test fun `the image goes up as raw bytes with the token`() {
        api.respond = { 200 to """{"avatarVersion":12}""".toByteArray() }
        val o = PlusApi.sendAuthed(Http.client, api.url, "id-1", TAG, "PUT", "/v1/account/avatar", webp())
        assertEquals(12L, PlusAvatar.savedVersion(o))
        val hit = api.hits.single()
        assertEquals("PUT", hit.method)
        assertEquals("/v1/account/avatar", hit.path)
        assertEquals("application/octet-stream", hit.type)
        assertArrayEquals(webp(), hit.body)
        assertEquals("Bearer id-1", hit.auth)
        assertEquals(TAG, hit.client)
        assertEquals(PlusApi.ADMISSION_MARK, hit.admission)
    }

    @Test fun `delete sends no body and errors carry the status`() {
        api.respond = { 200 to """{"avatarVersion":null}""".toByteArray() }
        assertNull(PlusAvatar.savedVersion(PlusApi.sendAuthed(Http.client, api.url, "id-1", TAG, "DELETE", "/v1/account/avatar", null)))
        assertEquals("DELETE", api.hits.single().method)
        assertEquals(0, api.hits.single().body.size)

        api.respond = { 413 to """{"error":{"code":"too_large"}}""".toByteArray() }
        try {
            PlusApi.sendAuthed(Http.client, api.url, "id-1", TAG, "PUT", "/v1/account/avatar", webp())
            fail("413 should throw")
        } catch (e: PlusApiError) {
            assertEquals(413, e.status)
        }
    }

    @Test fun `reading the image stops past the limit`() {
        api.respond = { 200 to jpeg(2048) }
        assertArrayEquals(jpeg(2048), PlusApi.getBytesAuthed(Http.client, api.url, "id-1", TAG, "/v1/avatars/u1", 4096))
        val hit = api.hits.single()
        assertEquals("GET", hit.method)
        assertEquals("/v1/avatars/u1", hit.path)
        assertEquals("Bearer id-1", hit.auth)

        api.respond = { 200 to jpeg(4097) }
        try {
            PlusApi.getBytesAuthed(Http.client, api.url, "id-1", TAG, "/v1/avatars/u1", 4096)
            fail("a body past the limit should throw")
        } catch (e: PlusApiError) {
            assertEquals(413, e.status)
        }

        api.respond = { 404 to """{"error":{"code":"not_found"}}""".toByteArray() }
        try {
            PlusApi.getBytesAuthed(Http.client, api.url, "id-1", TAG, "/v1/avatars/u1", 4096)
            fail("404 should throw")
        } catch (e: PlusApiError) {
            assertEquals(404, e.status)
        }
    }

    @Test fun `a uid-scoped send stops when the signed-in account has changed`() {
        val store = memoryStore()
        val session = PlusSession(store, nowMs = { 1_000_000L })
        session.signIn(tokenBundle("u1"))
        api.respond = { 200 to """{"avatarVersion":12}""".toByteArray() }
        val first = session.idTokenForUid(null, "u1")!!
        PlusApi.sendAuthed(Http.client, api.url, first, TAG, "PUT", "/v1/account/avatar", webp())
        assertEquals(1, api.hits.size)
        api.hits.clear()

        session.signIn(tokenBundle("u2"))
        try {
            val token = session.idTokenForUid(null, "u1") ?: throw PlusApiError(401, "unauthenticated")
            PlusApi.sendAuthed(Http.client, api.url, token, TAG, "PUT", "/v1/account/avatar", webp())
            fail("another account's token should not be sent")
        } catch (e: PlusApiError) {
            assertEquals(403, e.status)
            assertEquals("forbidden", e.code)
        }
        assertTrue(api.hits.isEmpty())
    }

    @Test fun `a uid-scoped send stops when a refresh returns another account`() {
        val store = memoryStore()
        val session = PlusSession(store, nowMs = { 1_000_000L })
        session.signIn(tokenBundle("u1", expiresAtMs = 1_000_000L + 4 * 60_000L))
        api.respond = { hit ->
            if (hit.path == "/") 200 to """{"id_token":"${jwt("u2")}","expires_in":3600}""".toByteArray()
            else 200 to """{"avatarVersion":12}""".toByteArray()
        }
        try {
            val token = session.idTokenForUid(api.url, "u1") ?: throw PlusApiError(401, "unauthenticated")
            PlusApi.sendAuthed(Http.client, api.url, token, TAG, "PUT", "/v1/account/avatar", webp())
            fail("a refreshed token for another account should not be sent")
        } catch (e: PlusApiError) {
            assertEquals(403, e.status)
            assertEquals("forbidden", e.code)
        }
        assertEquals(listOf("/"), api.hits.map { it.path })
    }

    @Test fun `a refreshed uid-scoped token for the same account can be sent`() {
        val store = memoryStore()
        val session = PlusSession(store, nowMs = { 1_000_000L })
        session.signIn(tokenBundle("u1", expiresAtMs = 1_000_000L + 4 * 60_000L))
        api.respond = { hit ->
            if (hit.path == "/") 200 to """{"id_token":"${jwt("u1")}","expires_in":3600}""".toByteArray()
            else 200 to """{"avatarVersion":12}""".toByteArray()
        }
        val token = session.idTokenForUid(api.url, "u1")!!
        PlusApi.sendAuthed(Http.client, api.url, token, TAG, "PUT", "/v1/account/avatar", webp())
        assertEquals(listOf("/", "/v1/account/avatar"), api.hits.map { it.path })
        assertEquals("Bearer ${jwt("u1")}", api.hits.last().auth)
    }

    @Test fun `a change shows at once for the signed-in account only`() {
        val store = object : PlusSession.SessionStore {
            var record: SessionRecord? = null
            override fun load() = record
            override fun save(r: SessionRecord) { record = r }
            override fun clear() { record = null }
        }
        val session = PlusSession(store, nowMs = { 1_000_000L })
        session.signIn(TokenBundle("id-1", "refresh-1", 1_000_000L + 3600_000, uid = "u1", email = "a@example.com",
            tokenProjectId = "test-project", apiKey = "test-api-key"))
        api.respond = { 200 to """{"email":"a@example.com","status":"plus","avatarVersion":null,"googlePhoto":false}""".toByteArray() }
        session.fetchAccount(api.url, null, TAG)
        assertTrue(session.account!!.avatarKnown)
        assertNull(session.account!!.avatarVersion)

        session.noteAvatar("someone-else", 5)
        assertNull(session.account!!.avatarVersion)
        session.noteAvatar("u1", 5)
        assertEquals(5L, session.account!!.avatarVersion)
        session.noteAvatar("u1", null)
        assertNull(session.account!!.avatarVersion)
        assertTrue(session.account!!.avatarKnown)
    }
}
