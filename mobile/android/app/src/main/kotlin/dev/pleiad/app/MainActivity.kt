package dev.pleiad.app

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.webkit.ValueCallback
import android.webkit.WebView
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import com.getcapacitor.BridgeActivity
import com.getcapacitor.BridgeWebChromeClient
import com.getcapacitor.BridgeWebViewClient

/**
 * The shell: the bundled host list (mobile/www) in Capacitor's WebView. Only this WebView has the Capacitor bridge;
 * host pages open in HostActivity's plain WebView (docs/specs/remote-relay.md).
 */
class MainActivity : BridgeActivity() {
    companion object {
        const val EXTRA_OPEN_PAIR = "openPair"

        /** Local network addresses the shell can recognize before connecting (private DNS names cannot be resolved here). */
        fun isLocalNetworkUrl(raw: String?): Boolean {
            val host = try {
                java.net.URI(raw ?: return false).host?.lowercase() ?: return false
            } catch (e: Exception) {
                return false
            }
            // Loopback never leaves the device, so it needs no local-network access.
            if (host == "localhost" || host == "[::1]" || host.startsWith("127.")) return false
            if (host.endsWith(".local")) return true
            if (!host.contains('.') && !host.contains(':')) return true
            if (host.contains(':')) {
                val compact = host.removePrefix("[").substringBefore('%')
                return compact.startsWith("fe80") || compact.startsWith("fc") || compact.startsWith("fd")
            }
            val parts = host.split('.')
            if (parts.size != 4 || parts.any { it.toIntOrNull() == null }) return false
            val a = parts[0].toInt()
            val b = parts[1].toInt()
            return a == 10 || (a == 169 && b == 254) || (a == 172 && b in 16..31) || (a == 192 && b == 168)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(PleiadRemotePlugin::class.java)
        registerPlugin(PleiadPlusPlugin::class.java)
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        keepFirstPageListeners()
        pickPhotosWithSystemPicker()
        takeOpenLink(intent)
        takePairLink(intent)
        takeOpenPair(intent)
        takeAuthLink(intent)
        takePlusLink(intent)
        NotifyService.sync(this)
    }

    /**
     * Capacitor clears every plugin's listeners in onPageStarted (bridge.reset), meant for a navigation away from an old page.
     * The WebView posts that callback to the main thread, while the page's addListener calls arrive on the plugin thread, so
     * on a busy start the first page's reset can land after the list registered its listeners and wipe them (Plus "state",
     * so the list never re-lists hosts after sign-in). This bridge's first page start has no older page whose listeners
     * could be stale, so it skips the reset; later starts (reload, error page) reset as before. Capacitor's own
     * onPageStarted WebViewListener hook is skipped once too: no installed plugin uses it (SystemBars uses onPageCommitVisible).
     */
    private fun keepFirstPageListeners() {
        bridge.setWebViewClient(object : BridgeWebViewClient(bridge) {
            private var first = true

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                if (first) {
                    first = false
                    return
                }
                super.onPageStarted(view, url, favicon)
            }
        })
    }

    private val localNetworkPermissionLock = Any()
    private var localNetworkPermissionLatch: CountDownLatch? = null
    private val askLocalNetwork = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        synchronized(localNetworkPermissionLock) {
            val latch = localNetworkPermissionLatch
            localNetworkPermissionLatch = null
            latch?.countDown()
        }
    }

    /**
     * Android 17 blocks local-network connections for apps targeting API 37 until this runtime permission is granted.
     * Called on the plugin worker immediately before pairing with or opening a host whose relay address is local.
     * If access is denied, the connection is still attempted and the existing connection failure UI reports it.
     */
    fun ensureLocalNetworkAccessBeforeConnect() {
        if (Build.VERSION.SDK_INT < 37
            || ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED
        ) return

        val latch: CountDownLatch
        synchronized(localNetworkPermissionLock) {
            val waiting = localNetworkPermissionLatch
            if (waiting != null) {
                latch = waiting
            } else {
                latch = CountDownLatch(1)
                localNetworkPermissionLatch = latch
                runOnUiThread {
                    try {
                        askLocalNetwork.launch(Manifest.permission.ACCESS_LOCAL_NETWORK)
                    } catch (e: Exception) {
                        synchronized(localNetworkPermissionLock) {
                            if (localNetworkPermissionLatch === latch) localNetworkPermissionLatch = null
                        }
                        latch.countDown()
                    }
                }
            }
        }
        latch.await(2, TimeUnit.MINUTES)
    }

    private var photoCallback: ValueCallback<Array<Uri>>? = null
    private val pickPhoto = registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        photoCallback?.onReceiveValue(uri?.let { arrayOf(it) })
        photoCallback = null
    }

    /**
     * The shell's profile-picture input opens the system photo picker (PhotoPick); every other file input keeps
     * Capacitor's chooser. Capacitor sets its chrome client while building the bridge, so this replaces it with a
     * subclass that only takes over the image-only case.
     */
    private fun pickPhotosWithSystemPicker() {
        bridge.webView.webChromeClient = object : BridgeWebChromeClient(bridge) {
            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams,
            ): Boolean {
                if (!PhotoPick.wants(fileChooserParams)) return super.onShowFileChooser(webView, filePathCallback, fileChooserParams)
                photoCallback?.onReceiveValue(null)
                photoCallback = filePathCallback
                return try {
                    pickPhoto.launch(PhotoPick.request())
                    true
                } catch (_: Exception) {
                    photoCallback = null
                    false
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // BridgeActivity's onCreate replays the launch intent through onNewIntent — onCreate already handled it, and
        // acting on it again would open a second host window. Only a genuinely new intent (an ACTION_MAIN that lands
        // here on an existing task — the icon's tap is routed by LauncherActivity, docs/specs/remote-relay.md — or a link)
        // counts; by then the system has already finished whatever was on top, so treat it as a launcher start and
        // reopen the host the user was in (a system restore comes with FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY).
        if (intent === getIntent()) return
        takeOpenLink(intent)
        takePairLink(intent)
        takeOpenPair(intent)
        takeAuthLink(intent)
        takePlusLink(intent)
    }

    /** pleiad://pair?... from the OS camera / browser: offer the confirmation flow in the shell. */
    private fun takePairLink(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme?.lowercase() == "pleiad" && data.host?.lowercase() == "pair") {
            val raw = data.toString()
            intent.data = null
            PleiadRemotePlugin.offerLink(raw)
        }
    }

    private fun takeOpenPair(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_OPEN_PAIR, false) != true) return
        intent.removeExtra(EXTRA_OPEN_PAIR)
        PleiadRemotePlugin.offerOpenPair()
    }

    /**
     * The Pleiad Plus sign-in return: the verified App Link (https://account.pleiad.dev/app/callback) or the page's
     * pleiad://auth fallback on builds whose App Link is not verified. Handled once.
     */
    private fun takeAuthLink(intent: Intent?) {
        val data = intent?.data ?: return
        val url = data.toString()
        if (!dev.pleiad.app.plus.PlusAuth.isAuthCallback(url)) return
        intent.data = null
        (application as PleiadApp).plus.onAuthLink(url)
    }

    /**
     * pleiad://open?h=<hostId>&s=<sessionId> (a notification was tapped): open that host's window on that conversation.
     * The notification system forgets the tapped notification; the planner is told so a bundle can shrink or go.
     * No route is given: the host window keeps an open proxy's route, else takes own, else Plus (RemoteDevice.routeFor).
     */
    private fun takeOpenLink(intent: Intent?) {
        val (hostId, session, bundle) = NotifyControl.parseOpen(this, intent?.data) ?: return
        intent?.data = null   // handled once (a recreated activity must not open it again)
        (application as PleiadApp).notifyHub.opened(hostId, session.takeIf { it.isNotEmpty() }, bundle)
        startActivity(
            Intent(this, HostActivity::class.java).putExtra(HostActivity.EXTRA_HOST_ID, hostId)
                .apply { if (session.isNotEmpty()) putExtra(HostActivity.EXTRA_OPEN_SESSION, session) }
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
        )
    }

    /**
     * pleiad://plus/enable|disable: the Plus entrance mark on this device.
     * enable shows the entrance while the api says visibility is optin; disable clears it. Handled once.
     */
    private fun takePlusLink(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme != "pleiad" || data.host != "plus") return
        val on = when (data.path?.removeSuffix("/")) {
            "/enable" -> true
            "/disable" -> false
            else -> return   // other pleiad://plus/… links are ignored
        }
        intent.data = null
        (application as PleiadApp).plus.setEntrance(on)
    }
}
