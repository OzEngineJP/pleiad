package dev.pleiad.app.remote

import java.net.URLDecoder
import java.nio.charset.Charset

object DownloadFileName {
    private val PARAMETER = Regex("""\s*(\S+?)\s*=\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|([^'"][^;\s]*))\s*;?""")

    fun fromContentDisposition(header: String?): String? {
        if (header.isNullOrBlank()) return null
        val parts = header.trim().split(";", limit = 2)
        if (parts.size < 2 || parts[0].trim().equals("inline", ignoreCase = true)) return null
        var filename: String? = null
        var filenameExt: String? = null
        for (match in PARAMETER.findAll(parts[1])) {
            val parameter = match.groupValues[1]
            val quoted = match.groups[2]?.value ?: match.groups[3]?.value
            val value = if (quoted != null) removeSlashEscapes(quoted) else match.groupValues[4]
            if (parameter.equals("filename*", ignoreCase = true)) filenameExt = parseExtValue(value)
            else if (parameter.equals("filename", ignoreCase = true)) filename = value
        }
        val selected = filenameExt ?: filename ?: return null
        return clean(selected)
    }

    private fun removeSlashEscapes(raw: String): String {
        val out = StringBuilder()
        var escaped = false
        for (c in raw) {
            if (escaped) {
                out.append(c)
                escaped = false
            } else if (c == '\\') escaped = true
            else out.append(c)
        }
        if (escaped) out.append('\\')
        return out.toString()
    }

    private fun parseExtValue(raw: String): String? {
        val first = raw.indexOf('\'')
        if (first < 0) return null
        val second = raw.indexOf('\'', first + 1)
        if (second < 0) return null
        val charset = try { Charset.forName(raw.substring(0, first)) } catch (_: RuntimeException) { return null }
        val encodedPlus = charset.encode("+").array().joinToString("") { byte ->
            "%" + (byte.toInt() and 0xff).toString(16).padStart(2, '0')
        }
        val value = raw.substring(second + 1).replace("+", encodedPlus)
        return try { URLDecoder.decode(value, charset.name()) } catch (_: RuntimeException) { null }
    }

    private fun clean(raw: String): String? {
        val out = StringBuilder(raw.length)
        for (c in raw) {
            out.append(if (c == '/' || c == '\\' || c < ' ' || c == '\u007f') '_' else c)
        }
        val name = out.toString()
        return if (name.isEmpty() || name == "." || name == "..") null else name
    }
}
