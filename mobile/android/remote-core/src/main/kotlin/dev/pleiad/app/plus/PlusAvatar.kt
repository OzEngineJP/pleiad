package dev.pleiad.app.plus

// The Plus account's profile image on the phone. The same rules as the desktop's core/plus/avatar.mjs: the page
// crops and encodes (256×256 WebP, else JPEG, at most 100 KB) and hands the bytes over as base64; here we only check
// the shape and the size before the bytes go to Plus. Reading gives a data: URL the page shows as it is.

import java.util.Base64
import org.json.JSONObject

object PlusAvatar {
    /** Plus's limit (services/api/src/avatar.mjs AVATAR_MAX_BYTES; core/plus/avatar.mjs). */
    const val MAX_BYTES = 100 * 1024
    private const val MAX_SAFE = 9007199254740991L
    private val UID = Regex("^[A-Za-z0-9_-]{1,128}$")
    private val BASE64 = Regex("^[A-Za-z0-9+/]*={0,2}$")
    private val PNG = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)

    /**
     * avatarVersion of GET /v1/account, read like web/plus-avatar.mjs avatarVersionOf: (known, version).
     * Absent or not a positive integer → not known (an older Plus: the page keeps the initial and offers nothing);
     * null → known, no image.
     */
    fun versionOf(o: JSONObject): Pair<Boolean, Long?> {
        if (!o.has("avatarVersion")) return false to null
        if (o.isNull("avatarVersion")) return true to null
        val n = when (val v = o.opt("avatarVersion")) {
            is Int -> v.toLong()
            is Long -> v
            else -> return false to null
        }
        return if (n in 1..MAX_SAFE) true to n else false to null
    }

    /** The response's avatarVersion (PUT / POST google / DELETE): a positive integer, else null (no image). */
    fun savedVersion(o: JSONObject): Long? = versionOf(o).second

    /** The image's type from its first bytes (WebP, JPEG, PNG; anything else null). core/plus/avatar.mjs avatarType. */
    fun type(b: ByteArray): String? {
        if (b.size < 12) return null
        if (String(b, 0, 4, Charsets.ISO_8859_1) == "RIFF" && String(b, 8, 4, Charsets.ISO_8859_1) == "WEBP") return "image/webp"
        if (b[0] == 0xff.toByte() && b[1] == 0xd8.toByte() && b[2] == 0xff.toByte()) return "image/jpeg"
        if (b.copyOfRange(0, 8).contentEquals(PNG)) return "image/png"
        return null
    }

    /** The page's base64 image as bytes, or null when it can't be sent (too large, not base64, not an image). */
    fun bytes(base64: String?): ByteArray? {
        if (base64 == null || base64.length > (MAX_BYTES + 2) / 3 * 4 || !BASE64.matches(base64)) return null
        val b = try { Base64.getDecoder().decode(base64) } catch (_: IllegalArgumentException) { return null }
        if (b.isEmpty() || b.size > MAX_BYTES || type(b) == null) return null
        return b
    }

    fun validUid(uid: String?): Boolean = uid != null && UID.matches(uid)

    /** GET /v1/avatars/{uid}?v= — the path to read [uid]'s image at [version]. */
    fun path(uid: String, version: Long): String = "/v1/avatars/$uid?v=$version"

    /**
     * What the page gets for a change / copy / removal: { avatarVersion } (null: no image) or { status } — the Plus
     * api's HTTP status, 0 when it could not be reached. web/plus-avatar.mjs avatarFailure maps it to the message.
     */
    fun result(run: () -> Long?): JSONObject = try {
        JSONObject().put("avatarVersion", run() ?: JSONObject.NULL)
    } catch (e: PlusApiError) {
        JSONObject().put("status", e.status)
    } catch (_: Exception) {
        JSONObject().put("status", 0)
    }

    /** What the page shows: a data: URL, or null when the bytes aren't an image we accept. */
    fun dataUrl(b: ByteArray): String? {
        val t = type(b) ?: return null
        if (b.size > MAX_BYTES) return null
        return "data:$t;base64," + Base64.getEncoder().encodeToString(b)
    }
}
