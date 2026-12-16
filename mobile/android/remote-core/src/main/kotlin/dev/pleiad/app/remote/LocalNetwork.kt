package dev.pleiad.app.remote

import java.net.InetAddress
import java.net.URI

/**
 * Whether a relay URL points into the local network. Android 17 blocks local-network connections until the
 * ACCESS_LOCAL_NETWORK permission is granted, so the shell asks just before the first connection that needs it.
 * Pure, so the ranges are unit-tested.
 *
 * - Loopback never leaves the device: never local.
 * - An IP literal is judged by its address; `.local` and dotless names are local by their shape.
 * - Any other name is resolved, and is local when any address it resolves to is. Resolution blocks (DNS), so call
 *   from a worker thread, never the main thread. If it fails the name's shape decides (not local) and the
 *   connection is simply attempted, so the usual connection failure shows.
 */
object LocalNetwork {
    private val ipv4Literal = Regex("""\d{1,3}(\.\d{1,3}){3}""")

    fun isLocalNetworkUrl(
        raw: String?,
        resolve: (String) -> List<InetAddress> = { InetAddress.getAllByName(it).toList() },
    ): Boolean {
        val host = try {
            URI(raw ?: return false).host?.lowercase() ?: return false
        } catch (e: Exception) {
            return false
        }
        if (host == "localhost") return false
        if (host.contains(':') || ipv4Literal.matches(host)) {
            return try {
                // An IP literal parses without any lookup.
                isLocalAddress(InetAddress.getByName(host.removePrefix("[").removeSuffix("]").substringBefore('%')))
            } catch (e: Exception) {
                false
            }
        }
        if (host.endsWith(".local") || !host.contains('.')) return true
        return try {
            resolve(host).any { isLocalAddress(it) }
        } catch (e: Exception) {
            false
        }
    }

    /** 10/8, 172.16/12, 192.168/16, 169.254/16, fe80::/10 and fc00::/7. The only table of ranges. */
    fun isLocalAddress(address: InetAddress): Boolean {
        if (address.isLoopbackAddress) return false
        val b = address.address
        return when (b.size) {
            4 -> {
                val a = b[0].toInt() and 0xFF
                val c = b[1].toInt() and 0xFF
                a == 10 || (a == 172 && c in 16..31) || (a == 192 && c == 168) || (a == 169 && c == 254)
            }
            16 -> {
                val a = b[0].toInt() and 0xFF
                val c = b[1].toInt() and 0xFF
                (a and 0xFE) == 0xFC || (a == 0xFE && (c and 0xC0) == 0x80)
            }
            else -> false
        }
    }
}
