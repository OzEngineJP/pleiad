package dev.pleiad.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.MimeTypeMap
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import dev.pleiad.app.plus.PlusAvatar
import dev.pleiad.app.plus.PlusProfile
import dev.pleiad.app.remote.DeviceProxy
import dev.pleiad.app.remote.DownloadFileName
import dev.pleiad.app.remote.HostPageUrl
import dev.pleiad.app.remote.LinkPolicy
import dev.pleiad.app.remote.LinkStatus
import dev.pleiad.app.remote.LinkTarget
import dev.pleiad.app.remote.PickedFiles
import org.json.JSONObject
import java.util.concurrent.Executors

/** Reads the page's raw saved-place values; HostPageUrl decides whether they are a conversation. */
private val SAVED_OPEN_SCRIPT = """
(() => {
  try {
    return JSON.stringify({
      view: localStorage.getItem('pleiad-view') || '',
      current: localStorage.getItem('pleiad-current') || ''
    });
  } catch (_) {
    return null;
  }
})()
""".trimIndent()

/**
 * One host's window: a plain WebView (no Capacitor bridge) on the in-app loopback proxy, http://127.0.0.1:<p>/?token=…
 * (docs/specs/remote-relay.md, §8.3 option A). Into the host page we inject only `window.pleiadRemote`
 * ({ hostId, hostName, shell: 'mobile', status, onStatus, retry, backToHosts, closeWindow, setTheme }; `window.plyRemote`
 * is the same frozen object for the screens written before the rename), and only for the proxy's origin and main frame
 * (plus `window.backToHosts`, the same function under a global name):
 * a document-start script plus a WebMessageListener whose messages are accepted only from the
 * main frame of that origin.
 *
 * Back button / edge swipe: first offered to the page as a cancelable `plyremote:back` event (so it can close a dialog,
 * a menu or the drawer, or move back). A loaded page always calls preventDefault(), even when there is nothing to close
 * or nowhere to go back to, so the app stays open. If the page does not answer, the app goes to the background like any
 * root screen. It does not go back to the host list (the host name under the title does that). Leaving the window drops its hold on the
 * host's proxy; the proxy closes when the last window holding it leaves (RemoteDevice's leases).
 *
 * Links (docs/specs/remote-relay.md): a new window the page asks for (target=_blank, window.open) becomes a bare WebView that is
 * never shown; its first navigation decides where it goes (LinkPolicy): a web page goes to the device's browser; localhost
 * is the host's PC, so it only shows a short notice; anything else does not open. The page itself stays where it is.
 */
class HostActivity : ComponentActivity() {
    companion object {
        const val EXTRA_HOST_ID = "hostId"
        const val EXTRA_VIA = "via"
        /** A conversation to open once the page is up (a tapped notification). */
        const val EXTRA_OPEN_SESSION = "open"
        /** Saved state: the notification still owed to the page, else the page's route. */
        private const val STATE_OPEN = "pleiad.open"
        private const val STATE_FRAGMENT = "pleiad.fragment"
        private const val BRIDGE = "plyRemoteBridge"
        private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "pleiad-host").also { it.isDaemon = true } }
        /** Main-frame failures where a proxy (re)open can help: the proxy stopped listening (ERR_EMPTY_RESPONSE,
         *  ERR_CONNECTION_REFUSED — both reported as ERROR_CONNECT — and the neighbouring transport errors). */
        private val RETRYABLE_ERRORS = setOf(
            WebViewClient.ERROR_UNKNOWN, WebViewClient.ERROR_HOST_LOOKUP, WebViewClient.ERROR_CONNECT,
            WebViewClient.ERROR_IO, WebViewClient.ERROR_TIMEOUT,
        )
        /** What the host's page may capture: the microphone (voice / channel call) and the camera (channel call). */
        private val CAPTURE_RESOURCES = setOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE, PermissionRequest.RESOURCE_VIDEO_CAPTURE)

        private fun mimeTypeForDownload(fileName: String, reported: String?): String? {
            if (reported?.equals("application/octet-stream", ignoreCase = true) != true) return reported
            val extension = fileName.substringAfterLast('.', "")
            if (extension.isEmpty()) return reported
            return MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension.lowercase()) ?: reported
        }
    }

    private val device get() = (application as PleiadApp).device
    private lateinit var hostId: String
    private var proxy: DeviceProxy? = null
    private var web: WebView? = null
    /** The window the page opened last, until its first navigation is routed (place). */
    private var popup: WebView? = null
    private lateinit var root: FrameLayout
    private lateinit var frame: FrameLayout
    private lateinit var topBand: View
    private lateinit var progress: ProgressBar
    @Volatile private var reply: JavaScriptReplyProxy? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    /** The conversation a tapped notification wants, until the page can be told. */
    private var pendingOpen: String? = null
    private var pendingCall: JSONObject? = null

    private fun takeCall(intent: Intent) {
        val ring = intent.getStringExtra("ringId") ?: return
        val action = intent.getStringExtra("action") ?: return
        if (action != "accept" && action != "decline") return
        intent.removeExtra("action")
        IncomingCalls.answered(this, hostId, ring)
        pendingCall = JSONObject().put("hostId", hostId).put("ringId", ring).put("action", action)
        web?.evaluateJavascript("window.dispatchEvent(new Event('plyremote:call'))", null)
    }
    /** The conversation still owed to the page (an &open= the first load carried but the page never received). */
    private var openParam: String? = null
    /** The page's route (#pleiad/…) to load again after the activity is re-created. */
    private var savedFragment: String? = null
    /** The route the window's proxy was opened with (a re-open after a load error keeps it). */
    private var route = "own"
    /** The proxy origin this WebView was set up for (a re-opened proxy can bind a new port). */
    @Volatile private var origin = ""
    /** The load-error retry has fired once already (no retry loops). */
    private var retried = false
    /** The in-flight main-frame load ended in a network error: the onPageFinished that follows belongs to the error
     *  page, not a delivered page, and must not clear what the retry still owes. */
    private var mainLoadFailed = false
    private var notifyPermissionCallback: ((Boolean) -> Unit)? = null
    private val askNotifyPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        notifyPermissionCallback?.invoke(granted)
        notifyPermissionCallback = null
    }
    /** The page's microphone / camera request (a voice call, a channel call) waits here for the system's answer. */
    private var mediaRequest: PermissionRequest? = null
    private val askMediaPermission = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { _ ->
        val req = mediaRequest ?: return@registerForActivityResult
        mediaRequest = null
        // Read the answer back from the system: a dismissed prompt returns an empty map, which is not a yes.
        if (missingMediaPermissions(req.resources).isEmpty()) req.grant(req.resources) else req.deny()
    }
    /** The system permissions a page's capture resources need that this app does not hold yet. */
    private fun missingMediaPermissions(resources: Array<String>): Array<String> = resources.map {
        if (it == PermissionRequest.RESOURCE_VIDEO_CAPTURE) Manifest.permission.CAMERA else Manifest.permission.RECORD_AUDIO
    }.distinct().filter {
        ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
    }.toTypedArray()
    private val plus get() = (application as PleiadApp).plus
    // The rows stores for this window. Calls go to their own threads, so a slow store does not hold up [worker];
    // the event streams are opened and closed on one thread, which keeps a close behind its open.
    private val rowsBridge by lazy { RowsBridge(application as PleiadApp, hostId) { route } }
    private val rowsCalls = Executors.newCachedThreadPool { r -> Thread(r, "rows-calls").also { it.isDaemon = true } }
    private val rowsStreams = Executors.newSingleThreadExecutor { r -> Thread(r, "rows-streams").also { it.isDaemon = true } }
    private val rowsEvents = HashMap<Int, java.io.Closeable>() // only on rowsStreams
    private val statusListener: (String, LinkStatus) -> Unit = { id, s -> if (id == hostId) runOnUiThread { pushStatus(s) } }
    private val plusListener: () -> Unit = { runOnUiThread { pushAccount() } }

    private val pickFiles = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        fileCallback?.onReceiveValue(pickedUris(r.resultCode, r.data)?.toTypedArray())
        fileCallback = null
    }
    private val pickPhoto = registerForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        fileCallback?.onReceiveValue(uri?.let { arrayOf(it) })
        fileCallback = null
    }

    /** The uris the picker answered with: a multiple choice arrives in the intent's ClipData, not its getData() (PickedFiles). */
    private fun pickedUris(resultCode: Int, data: Intent?): List<Uri>? {
        val clip = data?.clipData
        return PickedFiles.of(
            resultCode == Activity.RESULT_OK,
            clip?.let { c -> List(c.itemCount) { i -> c.getItemAt(i).uri } } ?: emptyList(),
            data?.data,
        )
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        hostId = intent.getStringExtra(EXTRA_HOST_ID) ?: return finish()
        val app = application as PleiadApp
        app.hostWindowOpen = true
        if (savedInstanceState == null) takeCall(intent)
        val initialRoute = intent.getStringExtra(EXTRA_VIA) ?: device.routeFor(hostId) ?: "own"
        app.lastOpenedHost = hostId to initialRoute
        plus.start()
        plus.addChangedListener(plusListener)
        // A re-created activity still carries the notification intent. Its conversation was already delivered
        // (unless it is still owed in the saved state), so it must not pull the window back again.
        if (savedInstanceState == null) {
            pendingOpen = intent.getStringExtra(EXTRA_OPEN_SESSION)
        } else {
            pendingOpen = savedInstanceState.getString(STATE_OPEN)
            savedFragment = HostPageUrl.frameFragment(savedInstanceState.getString(STATE_FRAGMENT))
        }
        intent.removeExtra(EXTRA_OPEN_SESSION)
        NotifyService.sync(this)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        // The system bars are colored, but nothing of the page is drawn under them (2026-09-24): the page sits in `frame`,
        // padded by the bars, the cutout and the keyboard. The bars show the page's colors instead (topBand for the status
        // bar, root for the navigation bar and the sides), and their icons follow the page's theme: the system's until the
        // page reports its own via pleiadRemote.setTheme (applyBars). The insets are consumed here, so the page's
        // env(safe-area-inset-*) is 0 and a resized viewport matches the page's interactive-widget=resizes-content.
        root = FrameLayout(this)
        topBand = View(this)
        frame = FrameLayout(this)
        progress = ProgressBar(this).apply { isIndeterminate = true }
        frame.addView(progress, FrameLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, android.view.Gravity.CENTER))
        root.addView(frame, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(topBand, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, android.view.Gravity.TOP))
        setContentView(root)
        val paper = if (isNight()) Color.rgb(0x1b, 0x1c, 0x23) else Color.WHITE   // --surface-paper (web/tokens.css)
        applyBars(isNight(), paper, paper)
        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            frame.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            topBand.layoutParams = topBand.layoutParams.apply { height = bars.top }
            root.post { pushGestureInsets() }
            WindowInsetsCompat.CONSUMED
        }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = offerBack()
        })
        device.onStatus(statusListener)
        worker.execute {
            try {
                // The route: the caller's (the host list chose it), else the open proxy's, else own, else Plus (HostRoute.reopen).
                // Never a fixed "own": a host paired only with Plus would not open, and a Plus window would be closed for own.
                val via = intent.getStringExtra(EXTRA_VIA) ?: device.routeFor(hostId) ?: "own"
                route = via
                // This window holds the proxy it is given: a window finishing after this must not close it under us
                val px = device.open(hostId, via, this@HostActivity)
                runOnUiThread { if (!isFinishing && !isDestroyed) showHost(px) }
            } catch (e: Exception) {
                runOnUiThread { showError(getString(R.string.host_open_failed)) }
            }
        }
    }

    /** The bars' colors (top: status bar; bottom: navigation bar and sides) and icons: dark page surface -> light icons. */
    private fun applyBars(dark: Boolean, top: Int, bottom: Int) {
        topBand.setBackgroundColor(top)
        root.setBackgroundColor(bottom)
        val bar = WindowCompat.getInsetsController(window, root)
        bar.isAppearanceLightStatusBars = !dark
        bar.isAppearanceLightNavigationBars = !dark
    }

    private fun isNight() = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES

    private fun showError(text: String) {
        progress.visibility = View.GONE
        frame.addView(TextView(this).apply { this.text = text; setPadding(48, 48, 48, 48) })
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun showHost(px: DeviceProxy) {
        proxy = px
        val origin = "http://127.0.0.1:${px.port}"
        this.origin = origin
        val w = WebView(this)
        web = w
        w.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            // New windows (target=_blank, window.open) come to onCreateWindow; only on a tap (isUserGesture)
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = false
            // The channel call plays each peer's voice from an <audio autoplay> fed a MediaStream that arrives after the
            // tap that joined. With a gesture required, Chromium keeps such an element paused (no exemption for streams),
            // so the other side was never heard. The page is the host's own; let it play.
            mediaPlaybackRequiresUserGesture = false
        }
        // The page never scrolls as a whole (only #log and the like inside it). With a fractional density the layout viewport
        // rounds up to whole CSS px, so the WebView's own scroll range can exceed its size by a physical px or two: the View's
        // native scroll bars showed on the right and bottom edges and the whole WebView could move. Turn those off (docs/specs/remote-relay.md).
        w.isVerticalScrollBarEnabled = false
        w.isHorizontalScrollBarEnabled = false
        w.overScrollMode = View.OVER_SCROLL_NEVER
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(w, false)
        injectRemote(w, origin, px)
        w.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val u = request.url
                if ("${u.scheme}://${u.authority}" == this@HostActivity.origin) return false
                if (!request.isForMainFrame && LinkPolicy.isIsolatedPage(u.scheme, u.host, u.port, u.path, u.userInfo != null, this@HostActivity.proxy?.isolatedPort ?: -1)) return false
                // Links out of the host UI (docs, OAuth pages to copy a code from) open in the browser
                if (request.isForMainFrame) openOutside(u)
                return true
            }

            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                // A real navigation begins: whatever the previous load ended in no longer applies. The error page
                // itself does not start a page — its only callback is onPageFinished.
                mainLoadFailed = false
            }

            override fun onPageFinished(view: WebView, url: String) {
                // A failed load finishes too — with the error page, and before our queued retry runs. That finish
                // must not clear the &open= the retry still owes nor reset `retried`; only a real page's finish does.
                if (!mainLoadFailed) {
                    openParam = null
                    savedFragment = null
                    retried = false
                }
                progress.visibility = View.GONE
            }

            // The proxy the load talked to can die under it (a window that finished while this one was opening —
            // before leases, the cause of ERR_EMPTY_RESPONSE on a notification tap; still possible via sign-out /
            // unpairing). Reopen (or reuse) the proxy and load it once more, re-sending the &open= the page never got.
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (!request.isForMainFrame) return
                mainLoadFailed = true
                if (retried || error.errorCode !in RETRYABLE_ERRORS) return
                retried = true
                val owed = openParam   // what this failed load was carrying: the retry resends it as its own &open=
                val fragment = HostPageUrl.frameFragment(request.url.encodedFragment)
                    ?: HostPageUrl.frameFragment(view.url?.let { Uri.parse(it).encodedFragment })
                    ?: savedFragment
                var restored: HostPageUrl.OpenTarget? = null
                var restoreRead = false
                if (owed == null) {
                    readSavedOpenTarget(view) { target ->
                        restored = target
                        restoreRead = true
                    }
                }
                worker.execute {
                    val px = try { device.open(hostId, route, this@HostActivity) } catch (_: Exception) { null } ?: return@execute
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        proxy = px
                        val newOrigin = "http://127.0.0.1:${px.port}"
                        if (newOrigin != this@HostActivity.origin) {
                            this@HostActivity.origin = newOrigin
                            injectRemote(view, newOrigin, px)
                        }
                        progress.visibility = View.VISIBLE
                        val target = owed?.let { HostPageUrl.OpenTarget(it) } ?: restored.takeIf { restoreRead }
                        view.loadUrl(HostPageUrl.of(px.url, target, fragment, Uri::encode))
                    }
                }
            }
        }
        w.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    if (PhotoPick.wants(params)) {
                        pickPhoto.launch(PhotoPick.request())
                        return true
                    }
                    val intent = params.createIntent()
                    // Some WebView versions leave EXTRA_ALLOW_MULTIPLE off createIntent() even for MODE_OPEN_MULTIPLE
                    if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    pickFiles.launch(intent)
                    true
                } catch (_: ActivityNotFoundException) {
                    fileCallback = null
                    false
                }
            }

            // A voice call asks for the microphone; a channel call for the microphone and the camera. Only those two, only for
            // this window's own proxy origin (the page the host served); everything else (MIDI, protected media) stays
            // denied, and screen sharing never reaches here. The system's RECORD_AUDIO / CAMERA prompt comes first.
            override fun onPermissionRequest(request: PermissionRequest) {
                val own = "${request.origin.scheme}://${request.origin.authority}" == this@HostActivity.origin
                val captureOnly = request.resources.isNotEmpty() && request.resources.all { it in CAPTURE_RESOURCES }
                if (!own || !captureOnly) return request.deny()
                val missing = missingMediaPermissions(request.resources)
                if (missing.isEmpty()) return request.grant(request.resources)
                mediaRequest?.deny()
                mediaRequest = request
                askMediaPermission.launch(missing)
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (mediaRequest === request) mediaRequest = null
            }

            override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
                if (!isUserGesture) return false
                closePopup()
                val p = newPopup()
                popup = p
                (resultMsg.obj as WebView.WebViewTransport).webView = p
                resultMsg.sendToTarget()
                // A window that never goes anywhere (the page gave up) is dropped
                root.postDelayed({ if (popup === p) closePopup() }, 10_000)   // p is not attached: its own post would wait
                return true
            }
        }
        w.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            // /local-file?download=1 through the proxy: the system downloader reaches 127.0.0.1 too; it needs the cookie
            try {
                val fileName = DownloadFileName.fromContentDisposition(contentDisposition)
                    ?: URLUtil.guessFileName(url, contentDisposition, mimeType)
                val req = DownloadManager.Request(Uri.parse(url))
                    .addRequestHeader("Cookie", CookieManager.getInstance().getCookie(url) ?: "")
                    .addRequestHeader("User-Agent", userAgent)
                    .setMimeType(mimeTypeForDownload(fileName, mimeType))
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName)
                (getSystemService(DOWNLOAD_SERVICE) as DownloadManager).enqueue(req)
            } catch (_: Exception) {}
        }
        frame.addView(w, 0, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        // A tapped notification names the conversation: the page opens it after it is ready (?open=, taken once).
        // It stays owed (openParam) until a main frame actually finishes, so an error retry can send it again.
        openParam = pendingOpen
        pendingOpen = null
        w.loadUrl(HostPageUrl.of(px.url, openParam?.let { HostPageUrl.OpenTarget(it) }, savedFragment, Uri::encode))
    }

    /** Keep the notification still owed to the page, else the page's route, for a re-created activity. */
    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        val owed = pendingOpen ?: openParam
        if (!owed.isNullOrEmpty()) {
            outState.putString(STATE_OPEN, owed)
            return
        }
        val current = HostPageUrl.frameFragment(web?.url?.let { Uri.parse(it).encodedFragment })
        if (current != null) savedFragment = current
        (current ?: savedFragment)?.let { outState.putString(STATE_FRAGMENT, it) }
    }

    /** Read the conversation the page saved before a retry replaces the proxy origin underneath it. */
    private fun readSavedOpenTarget(view: WebView, done: (HostPageUrl.OpenTarget?) -> Unit) {
        try {
            view.evaluateJavascript(SAVED_OPEN_SCRIPT) { raw -> done(HostPageUrl.savedTarget(raw)) }
        } catch (_: Exception) { done(null) }
    }

    /** A notification for this host was tapped while this window exists: tell the page, or keep it for when it is up. */
    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        val target = intent.getStringExtra(EXTRA_HOST_ID)
        val session = intent.getStringExtra(EXTRA_OPEN_SESSION)
        if (target != null && target != hostId) {
            // Another host's notification: this window goes, the other host's takes its place
            finish()
            startActivity(android.content.Intent(this, HostActivity::class.java).putExtras(intent))
            return
        }
        takeCall(intent)
        if (session.isNullOrEmpty()) return
        val w = web
        if (w == null) { pendingOpen = session; return }
        w.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('plyremote:open', { detail: { sessionId: ${JSONObject.quote(session)} } }))", null,
        )
    }

    /** The page is told when the app leaves / returns to the front, so a conversation open here does not count as being watched in the background. */
    override fun onStart() {
        super.onStart()
        web?.evaluateJavascript("window.dispatchEvent(new Event('plyremote:start'))", null)
    }

    override fun onStop() {
        web?.evaluateJavascript("window.dispatchEvent(new Event('plyremote:stop'))", null)
        super.onStop()
    }

    /** Answers a request from the page: { type: 'reply', id, result } (the page's promise resolves with result). */
    private fun replyTo(id: Int, result: JSONObject) {
        runOnUiThread { try { reply?.postMessage(JSONObject().put("type", "reply").put("id", id).put("result", result).toString()) } catch (_: Exception) {} }
    }

    private fun closeRowsStreams() = rowsStreams.execute {
        rowsEvents.values.forEach { it.close() }
        rowsEvents.clear()
    }

    /** A rows event-stream message. [piece] carries event/status from RowsBridge; credentials never enter it. */
    private fun postRowsEvent(id: Int, piece: JSONObject) {
        runOnUiThread {
            try {
                val out = JSONObject().put("type", "rows-event").put("id", id)
                for (key in piece.keys()) out.put(key, piece.get(key))
                reply?.postMessage(out.toString())
            } catch (_: Exception) {}
        }
    }

    /** Where a link goes on this device (LinkPolicy). Web pages open in the device's browser, localhost only tells why not. */
    private fun linkTarget(u: Uri): LinkTarget =
        LinkPolicy.classify(u.scheme, u.host, u.port, u.path, u.userInfo != null, proxy?.port ?: -1, proxy?.isolatedPort ?: -1)

    private fun openOutside(u: Uri) {
        when (linkTarget(u)) {
            LinkTarget.EXTERNAL -> try {
                startActivity(Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE))
            } catch (_: ActivityNotFoundException) {}
            LinkTarget.HOST_ONLY -> Toast.makeText(this, R.string.link_host_only, Toast.LENGTH_SHORT).show()
            else -> {}
        }
    }

    /**
     * A window the page opened, only to learn where it goes: it never loads a page. Nothing of the host UI goes in:
     * no pleiadRemote, no scripts, no downloads, no further windows.
     */
    private fun newPopup(): WebView {
        val p = WebView(this)
        p.settings.apply {
            javaScriptEnabled = false
            domStorageEnabled = false
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
        }
        CookieManager.getInstance().setAcceptThirdPartyCookies(p, false)
        p.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (!request.isForMainFrame) return false
                place(view, request.url)
                return true
            }

            // Some WebView versions start a new window's first page without asking shouldOverrideUrlLoading
            override fun onPageStarted(view: WebView, url: String, favicon: android.graphics.Bitmap?) {
                if (url == "about:blank") return
                view.stopLoading()
                place(view, Uri.parse(url))
            }
        }
        return p
    }

    /** The popup's first navigation: it goes outside (or nowhere), and the window that only carried it goes away. */
    private fun place(view: WebView, u: Uri) {
        openOutside(u)
        if (view === popup) root.post { if (popup === view) closePopup() }
    }

    private fun closePopup() {
        val p = popup ?: return
        popup = null
        (p.parent as? ViewGroup)?.removeView(p)
        p.destroy()
    }

    /** Only the part of the system gesture area inside the padded WebView. Never exclude system gestures. */
    private fun pushGestureInsets() {
        val r = reply ?: return
        val insets = ViewCompat.getRootWindowInsets(root) ?: return
        val gestures = insets.getInsets(WindowInsetsCompat.Type.systemGestures())
        val width = web?.width ?: return
        if (width <= 0) return
        try { r.postMessage(JSONObject().put("type", "gesture-insets")
            .put("left", maxOf(0, gestures.left - frame.paddingLeft))
            .put("right", maxOf(0, gestures.right - frame.paddingRight))
            .put("bottom", maxOf(0, gestures.bottom - frame.paddingBottom))
            .put("viewportWidth", width).toString()) } catch (_: Exception) {}
    }

    /** window.pleiadRemote (and the old plyRemote, the same object) for the proxy origin only. Never the Capacitor bridge. */
    private fun injectRemote(w: WebView, origin: String, px: DeviceProxy) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
        ) return   // very old WebView: the host UI still works, just without the badge / back-to-hosts
        val rec = device.store.host(hostId, route)
        val linked = device.store.host(hostId, if (route == "plus") "own" else "plus")
        val info = JSONObject()
            .put("hostId", hostId)
            .put("hostName", rec?.label?.takeIf { it.isNotEmpty() } ?: linked?.label?.takeIf { it.isNotEmpty() } ?: rec?.hostName ?: linked?.hostName ?: "")
            .put("relay", rec?.relayUrl ?: linked?.relayUrl ?: "")
            .put("device", (application as PleiadApp).deviceName())
        WebViewCompat.addWebMessageListener(w, BRIDGE, setOf(origin)) { _, message, sourceOrigin, isMainFrame, replyProxy ->
            if (!isMainFrame || sourceOrigin.toString() != origin) return@addWebMessageListener
            val msg = try { JSONObject(message.data ?: "") } catch (_: Exception) { null }
            val type = msg?.optString("type").orEmpty()
            val reqId = msg?.optInt("id") ?: 0
            when (type) {
                // a page that says hello again is a new page: the streams of the one before are not listened to
                "hello" -> { reply = replyProxy; closeRowsStreams(); pushStatus(px.link.status); pushAccount(); pushGestureInsets() }
                "retry" -> px.retryNow()
                "theme" -> applyTheme(message.data)
                "back" -> backToList()
                // The notification band & settings (web/mobile-notify.mjs & AccountMenu.tsx)
                "notify.takeCall" -> {
                    replyTo(reqId, pendingCall ?: JSONObject())
                    pendingCall = null
                }
                "notify.state" -> replyTo(reqId, NotifyControl.state(this))
                "notify.enable" -> {
                    NotifyControl.enable(this, ask = { cb -> notifyPermissionCallback = cb; askNotifyPermission.launch(android.Manifest.permission.POST_NOTIFICATIONS) },
                        done = { result -> replyTo(reqId, result) })
                }
                "notify.update" -> {
                    val patch = msg?.optJSONObject("patch") ?: JSONObject()
                    patch.remove("enabled")?.let { if (it == false) patch.put("enabled", false) }
                    worker.execute { replyTo(reqId, NotifyControl.update(this, patch)) }
                }
                "notify.openSettings" -> NotifyControl.openSystemSettings(this)
                "notify.dismiss" -> NotifyControl.dismissBand(this)
                // Phone Plus account, Play billing, and host pairing bridge (AccountMenu.tsx & Settings)
                "account.state" -> replyTo(reqId, accountState())
                "account.login" -> worker.execute {
                    val lang = resources.configuration.locales[0]?.language ?: "en"
                    val url = plus.login(lang)
                    if (url == null) replyTo(reqId, JSONObject().put("error", "unavailable"))
                    else PlusStoreBilling.openTab(this, url) { r ->
                        replyTo(reqId, if (r.isSuccess) JSONObject().put("ok", true) else JSONObject().put("error", "unreachable"))
                    }
                }
                "account.logout" -> {
                    val run = { worker.execute { plus.logout(); replyTo(reqId, JSONObject().put("ok", true)) } }
                    if (route == "plus") run()
                    else confirmPlusAction(reqId, getString(R.string.plus_host_logout_confirm), JSONObject().put("ok", false), run)
                }
                "account.open" -> worker.execute {
                    val url = plus.profileUrl()
                    if (url == null) replyTo(reqId, JSONObject().put("error", "unavailable"))
                    else PlusStoreBilling.openTab(this, url) { r ->
                        replyTo(reqId, if (r.isSuccess) JSONObject().put("ok", true) else JSONObject().put("error", "unreachable"))
                    }
                }
                "account.billingAction" -> {
                    val action = msg?.optString("action")
                    val uid = plus.currentUid()
                    if (uid == null) replyTo(reqId, JSONObject().put("result", "failed"))
                    else {
                        val run = { PlusStoreBilling.runAction(this, plus, uid, action) { r ->
                            replyTo(reqId, JSONObject().put("result", r.getOrNull() ?: "failed"))
                        } }
                        if (route == "plus") run()
                        else confirmPlusAction(reqId, getString(R.string.plus_host_billing_confirm), JSONObject().put("result", "failed"), run)
                    }
                }
                "account.openBilling" -> {
                    val uid = plus.currentUid()
                    val index = if (msg?.has("index") == true && !msg.isNull("index")) msg.optInt("index") else null
                    val url = if (uid != null) plus.billingLink(index) else null
                    if (url == null) replyTo(reqId, JSONObject().put("error", "unavailable"))
                    else {
                        val run = { PlusStoreBilling.openTab(this, url) { r ->
                            replyTo(reqId, if (r.isSuccess) JSONObject().put("ok", true) else JSONObject().put("error", "unreachable"))
                        } }
                        if (route == "plus") run()
                        else confirmPlusAction(reqId, getString(R.string.plus_host_open_billing_confirm), JSONObject().put("error", "unavailable"), run)
                    }
                }
                // The profile image (MobileAccountDialog). Only a host connected via Plus (the same account) may read or
                // change it; accountState() leaves the image out for the others, so their menu never offers it.
                "account.avatar.image" -> {
                    val version = (msg?.opt("version") as? Number)?.toLong() ?: 0L
                    if (route != "plus") replyTo(reqId, JSONObject().put("src", JSONObject.NULL))
                    else worker.execute { replyTo(reqId, JSONObject().put("src", plus.avatarImage(plus.currentUid(), version) ?: JSONObject.NULL)) }
                }
                "account.avatar.set", "account.avatar.google", "account.avatar.delete" -> {
                    if (route != "plus") replyTo(reqId, JSONObject().put("status", 403))
                    else worker.execute {
                        val uid = plus.currentUid()
                        replyTo(reqId, PlusAvatar.result {
                            when (type) {
                                "account.avatar.set" -> plus.avatarSet(uid, msg?.optString("image"))
                                "account.avatar.google" -> plus.avatarGoogle(uid)
                                else -> plus.avatarDelete(uid)
                            }
                        })
                    }
                }
                // The display name (MobileAccountDialog), on the same terms as the image: only a host connected via Plus.
                // A null or blank name goes back to the default.
                "account.profile.set" -> {
                    if (route != "plus") replyTo(reqId, JSONObject().put("status", 403))
                    else worker.execute {
                        val typed = if (msg == null || msg.isNull("displayName")) null else msg.optString("displayName")
                        replyTo(reqId, PlusProfile.result { plus.profileSet(plus.currentUid(), typed) })
                    }
                }
                // The rows stores (Plus and own relays). The page passes only a store key and a rows path; RowsBridge adds credentials.
                "rows.stores" -> rowsCalls.execute {
                    replyTo(reqId, JSONObject().put("stores", try { rowsBridge.keys(msg?.optString("target")) } catch (_: Exception) { org.json.JSONArray() }))
                }
                "rows.post" -> rowsCalls.execute { replyTo(reqId, rowsBridge.post(msg?.optString("store"), msg?.optString("path"), msg?.optString("body"))) }
                "rows.events" -> rowsStreams.execute {
                    rowsEvents.remove(reqId)?.close()
                    rowsEvents[reqId] = rowsBridge.events(msg?.optString("store"), msg?.optString("path")) { piece -> postRowsEvent(reqId, piece) }
                }
                "rows.events.close" -> rowsStreams.execute { rowsEvents.remove(reqId)?.close() }
                "pair.open" -> runOnUiThread {
                    startActivity(
                        Intent(this, MainActivity::class.java)
                            .putExtra(MainActivity.EXTRA_OPEN_PAIR, true)
                            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP),
                    )
                }
            }
        }
        WebViewCompat.addDocumentStartJavaScript(w, remoteScript(info), setOf(origin))
    }

    private fun pushAccount() {
        val r = reply ?: return
        try { r.postMessage(JSONObject().put("type", "account").put("state", accountState()).toString()) } catch (_: Exception) {}
    }

    /**
     * The Plus state the page may see. A host that is not connected via Plus (an own relay, which may be someone
     * else's PC) never gets the uid or the email; the plan stays because the side menu shows it.
     */
    private fun accountState(): JSONObject = plus.stateJson().apply { if (route != "plus") { remove("uid"); remove("email"); remove("avatarVersion"); remove("googlePhoto"); remove("displayName"); remove("displayNameEditable") } }

    /**
     * Ask before a Plus account action from a host that is not connected via Plus: such a host may be another
     * person's PC. [action] runs only when the person says yes; otherwise the page gets [declined].
     */
    private fun confirmPlusAction(reqId: Int, message: String, declined: JSONObject, action: () -> Unit) {
        runOnUiThread {
            if (isFinishing || isDestroyed) { replyTo(reqId, declined); return@runOnUiThread }
            AlertDialog.Builder(this)
                .setMessage(message)
                .setPositiveButton(android.R.string.ok) { _, _ -> action() }
                .setNegativeButton(android.R.string.cancel) { _, _ -> replyTo(reqId, declined) }
                .setOnCancelListener { replyTo(reqId, declined) }
                .show()
        }
    }

    private fun remoteScript(info: JSONObject) = """
(() => {
  if (window.top !== window || window.pleiadRemote || window.plyRemote) return;
  const bridge = window.$BRIDGE;
  if (!bridge) return;
  try { delete window.$BRIDGE; } catch (e) {}
  const info = $info;
  const listeners = new Set();
  const accountListeners = new Set();
  let last = null;
  let lastAccount = null;
  let gestureInsets = null;
  const waiting = new Map();
  const rowEventListeners = new Map();
  let nextId = 0;
  bridge.onmessage = (e) => {
    let m; try { m = JSON.parse(e.data); } catch (_) { return; }
    if (m && m.type === 'status') { last = m.status; for (const fn of listeners) { try { fn(last); } catch (_) {} } }
    else if (m && m.type === 'account') { lastAccount = m.state; for (const fn of accountListeners) { try { fn(lastAccount); } catch (_) {} } }
    else if (m && m.type === 'gesture-insets') gestureInsets = m;
    else if (m && m.type === 'rows-event') {
      const fn = rowEventListeners.get(m.id);
      if (fn) {
        if (m.event === 'end' || m.event === 'error') rowEventListeners.delete(m.id);
        try { fn(m); } catch (_) {}
      }
    }
    else if (m && m.type === 'reply' && waiting.has(m.id)) { const done = waiting.get(m.id); waiting.delete(m.id); done(m.result); }
  };
  const post = (type, extra) => bridge.postMessage(JSON.stringify(Object.assign({ type }, extra || {})));
  const ask = (type, extra) => new Promise((resolve) => {
    const id = ++nextId;
    waiting.set(id, resolve);
    post(type, Object.assign({ id }, extra || {}));
    setTimeout(() => { if (waiting.delete(id)) resolve(null); }, 120000);
  });
  // Notifications while away: the page shows the band and asks the shell to turn them on / configure them
  const notify = Object.freeze({
    takeCall: () => ask('notify.takeCall'),
    state: () => ask('notify.state'),
    enable: () => ask('notify.enable'),
    update: (patch) => ask('notify.update', { patch: patch || {} }),
    openSettings: () => post('notify.openSettings'),
    dismiss: () => post('notify.dismiss'),
  });
  // The rows stores. post() answers { status, body }; events() calls back with open/data/end/error and returns close().
  const rows = Object.freeze({
    stores: target => ask('rows.stores', { target }).then(r => (r && r.stores) || []),
    post: (store, path, body) => ask('rows.post', { store, path, body }),
    events: (store, path, onEvent) => {
      const id = ++nextId;
      rowEventListeners.set(id, onEvent);
      post('rows.events', { id, store, path });
      let closed = false;
      return Object.freeze({ close: () => {
        if (closed) return;
        closed = true;
        rowEventListeners.delete(id);
        post('rows.events.close', { id });
      } });
    },
  });
  const account = Object.freeze({
    state: () => lastAccount ? Promise.resolve(lastAccount) : ask('account.state'),
    onState: (fn) => { accountListeners.add(fn); if (lastAccount) { try { fn(lastAccount); } catch (_) {} } return () => accountListeners.delete(fn); },
    login: () => ask('account.login'),
    logout: () => ask('account.logout'),
    openAccount: () => ask('account.open'),
    billingAction: (action) => ask('account.billingAction', { action }),
    openBilling: (index) => ask('account.openBilling', index === undefined ? {} : { index }),
    // The profile image: image() → { src } (a data: URL or null); set / google / remove → { avatarVersion } or { status }
    avatar: Object.freeze({
      image: (version) => ask('account.avatar.image', { version }),
      set: (image) => ask('account.avatar.set', { image }),
      google: () => ask('account.avatar.google'),
      remove: () => ask('account.avatar.delete'),
    }),
    // The display name: set(name) → { displayName } (null or blank: back to the default) or { status }
    profile: Object.freeze({
      set: (displayName) => ask('account.profile.set', { displayName: displayName == null ? null : String(displayName) }),
    }),
  });
  const api = Object.freeze({
    hostId: info.hostId, hostName: info.hostName, relay: info.relay, device: info.device, shell: 'mobile',
    // This app's proxy carries a call's audio (/voice-ws, DeviceProxy.kt). Older apps lack it, and web/remote-shell.mjs
    // shellPassesVoice() tells their users to update instead of failing the call.
    voice: true,
    // 2: this app grants the camera to a channel call (onPermissionRequest, RESOURCE_VIDEO_CAPTURE after CAMERA). Older apps
    // deny it, and web/remote-shell.mjs shellAllowsCallCamera() keeps them to voice and watching, with an update notice.
    call: 2,
    // Native pixels to CSS pixels, including a changed viewport scale.
    gestureInsets: () => {
      const g = gestureInsets, scale = g && g.viewportWidth > 0 ? innerWidth / g.viewportWidth : 0;
      return g ? { left: g.left * scale, right: g.right * scale, bottom: g.bottom * scale } : {};
    },
    status: () => Promise.resolve(last),
    onStatus: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    retry: () => { post('retry'); return Promise.resolve(); },
    backToHosts: () => post('back'),
    closeWindow: () => post('back'),
    setTheme: (dark, colors) => post('theme', { dark: dark === true, top: String((colors && colors.top) || ''), bottom: String((colors && colors.bottom) || '') }),
    notify,
    account,
    rows,
    openPair: () => { post('pair.open'); return Promise.resolve(); },
  });
  Object.defineProperty(window, 'pleiadRemote', { value: api, writable: false, configurable: false, enumerable: false });
  // Screens from before the rename read the old name: both names are the same frozen object.
  Object.defineProperty(window, 'plyRemote', { value: api, writable: false, configurable: false, enumerable: false });
  Object.defineProperty(window, 'backToHosts', { value: api.backToHosts, writable: false, configurable: false, enumerable: false });
  post('hello');
})();
"""

    /** { dark, top, bottom } from pleiadRemote.setTheme. Colors are #rrggbb; anything else keeps the current color. */
    private fun applyTheme(data: String?) {
        val m = try { JSONObject(data ?: "") } catch (_: Exception) { return }
        val dark = m.optBoolean("dark", isNight())
        fun color(key: String, fallback: Int) = m.optString(key).takeIf { Regex("^#[0-9a-fA-F]{6}$").matches(it) }?.let { Color.parseColor(it) } ?: fallback
        runOnUiThread {
            val top = color("top", (topBand.background as? android.graphics.drawable.ColorDrawable)?.color ?: Color.WHITE)
            val bottom = color("bottom", (root.background as? android.graphics.drawable.ColorDrawable)?.color ?: Color.WHITE)
            applyBars(dark, top, bottom)
        }
    }

    private fun pushStatus(s: LinkStatus) {
        val r = reply ?: return
        try { r.postMessage(JSONObject().put("type", "status").put("status", s.toJson()).toString()) } catch (_: Exception) {}
    }

    /** Close this host window and return to the start screen (same on Android and iOS). */
    private fun backToList() {
        runOnUiThread {
            if (isFinishing || isDestroyed) return@runOnUiThread
            (application as PleiadApp).hostWindowOpen = false
            PleiadRemotePlugin.notifyHostClosed()
            finish()
        }
    }

    private fun offerBack() {
        val w = web ?: return backToList()
        w.evaluateJavascript("(() => { try { return !window.dispatchEvent(new CustomEvent('plyremote:back', { cancelable: true })); } catch (e) { return false; } })()") { result ->
            if (result != "true") moveTaskToBack(true)
        }
    }

    override fun onPause() {
        IncomingCalls.background(this)
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        IncomingCalls.foreground(this, hostId)
        // Back in the foreground: sockets may have been cut while in the background; reconnect without waiting
        val st = proxy?.link?.state
        if (st == "offline" || st == "host-offline") proxy?.retryNow()
    }

    override fun onDestroy() {
        (application as PleiadApp).hostWindowOpen = false
        plus.removeChangedListener(plusListener)
        device.offStatus(statusListener)
        closeRowsStreams()
        rowsStreams.shutdown()
        rowsCalls.shutdown()
        closePopup()
        web?.let { (it.parent as? ViewGroup)?.removeView(it); it.destroy() }
        web = null
        // Only this window's own hold is dropped: a proxy another window already took keeps living until its
        // last holder leaves (unpairing / sign-out close it outright — RemoteDevice.remove / closeAll)
        if (isFinishing) worker.execute { device.release(this@HostActivity) }
        super.onDestroy()
    }
}
