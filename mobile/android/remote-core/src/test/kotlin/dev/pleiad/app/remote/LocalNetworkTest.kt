package dev.pleiad.app.remote

import java.net.InetAddress
import java.net.UnknownHostException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// Android 17 asks for local-network access just before a connection into the LAN (not at startup, not for Plus).
class LocalNetworkTest {
    private fun ip(s: String) = InetAddress.getByName(s)
    private fun resolvesTo(vararg ips: String): (String) -> List<InetAddress> = { ips.map(::ip) }
    private val noLookup: (String) -> List<InetAddress> = { error("must not resolve $it") }

    @Test fun ipLiteralsAreJudgedByRange() {
        for (u in listOf("https://10.0.0.5", "https://172.16.0.1:8443", "https://172.31.255.1", "https://192.168.1.10",
            "https://169.254.1.1", "https://[fe80::1]", "https://[fd12:3456::1]", "https://[fc00::1]")) {
            assertTrue(u, LocalNetwork.isLocalNetworkUrl(u, noLookup))
        }
        for (u in listOf("https://8.8.8.8", "https://172.32.0.1", "https://172.15.0.1", "https://192.169.0.1", "https://[2001:db8::1]",
            "http://127.0.0.1:8080", "http://localhost:8080", "https://[::1]")) {
            assertFalse(u, LocalNetwork.isLocalNetworkUrl(u, noLookup))
        }
    }

    @Test fun localAndDotlessNamesAreLocalWithoutResolving() {
        assertTrue(LocalNetwork.isLocalNetworkUrl("https://my-pc.local", noLookup))
        assertTrue(LocalNetwork.isLocalNetworkUrl("https://my-pc", noLookup))
    }

    @Test fun aDomainNameThatResolvesIntoTheLanIsLocal() {
        assertTrue(LocalNetwork.isLocalNetworkUrl("https://relay.example.net", resolvesTo("192.168.1.10")))
        assertTrue(LocalNetwork.isLocalNetworkUrl("https://relay.example.net", resolvesTo("203.0.113.7", "10.1.2.3")))
        assertTrue(LocalNetwork.isLocalNetworkUrl("https://relay.example.net", resolvesTo("fd00::5")))
    }

    @Test fun aDomainNameThatResolvesOnlyOutsideTheLanOrToLoopbackIsNotLocal() {
        assertFalse(LocalNetwork.isLocalNetworkUrl("https://relay.example.net", resolvesTo("203.0.113.7")))
        assertFalse(LocalNetwork.isLocalNetworkUrl("https://relay.example.net", resolvesTo("127.0.0.1")))
    }

    @Test fun aFailedLookupFallsBackToTheNameShape() {
        assertFalse(LocalNetwork.isLocalNetworkUrl("https://relay.example.net") { throw UnknownHostException(it) })
    }

    @Test fun unparsableInputIsNotLocal() {
        assertFalse(LocalNetwork.isLocalNetworkUrl(null, noLookup))
        assertFalse(LocalNetwork.isLocalNetworkUrl("not a url", noLookup))
        assertEquals(false, LocalNetwork.isLocalNetworkUrl("", noLookup))
    }
}
