package dev.pleiad.app

import android.app.Activity
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.Context
import android.content.Intent
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.Icon
import android.graphics.Typeface
import android.text.TextUtils
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowInsetsController
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.ScrollView
import android.widget.LinearLayout
import android.widget.TextView
import dev.pleiad.app.remote.NotifyAction.Ring
import dev.pleiad.app.remote.NotifyPlanner

// All presentation changes are serialized on the main thread, including expiry and activity switches.
internal object IncomingCalls {
    private const val ID = 2
    private val main = Handler(Looper.getMainLooper())
    private val active = mutableMapOf<String, Ring>()
    private val posted = mutableSetOf<String>()
    private var front: Activity? = null
    private var frontHost: String? = null
    private val screens = mutableMapOf<String, IncomingCallActivity>()
    private var showNames = false

    fun foreground(activity: Activity, hostId: String) {
        front = activity
        frontHost = hostId
        active.values.toList().forEach { present(activity, it) }
    }

    fun background(activity: Activity) {
        if (front !== activity) return
        front = null
        frontHost = null
        active.values.toList().forEach { present(activity, it) }
    }

    fun show(ctx: Context, ring: Ring, lockNames: Boolean) {
        main.post {
            val remaining = ring.expiresAt - System.currentTimeMillis()
            if (remaining <= 0 || closed(ctx, ring.key)) return@post
            showNames = lockNames
            active[ring.key] = ring
            present(ctx, ring)
            main.postDelayed({ remove(ctx, ring.key) }, remaining)
        }
    }

    // Remember a close across service/process restarts until every possible replay has expired.
    private fun closed(ctx: Context, key: String, mark: Boolean = false): Boolean {
        val prefs = ctx.getSharedPreferences("closed_calls", Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        if (mark) {
            val edit = prefs.edit()
            prefs.all.forEach { (k, v) -> if (v is Long && v <= now) edit.remove(k) }
            edit.putLong(key, now + NotifyPlanner.RING_MS).apply()
        }
        return prefs.getLong(key, 0) > now
    }

    fun close(ctx: Context, key: String) {
        main.post {
            closed(ctx, key, true)
            remove(ctx, key)
        }
    }

    fun answered(ctx: Context, host: String, ring: String) {
        close(ctx.applicationContext, NotifyPlanner.callKey(host, ring))
    }

    fun clear(ctx: Context) {
        main.post { active.keys.toList().forEach { remove(ctx, it) } }
    }

    private fun remove(ctx: Context, key: String) {
        ctx.getSystemService(NotificationManager::class.java).cancel(key, ID)
        posted.remove(key)
        active.remove(key)
        screens.remove(key)?.finish()
    }

    fun answer(ctx: Context, ring: Ring, action: String) =
        Intent(ctx, HostActivity::class.java).setIdentifier(ring.key + action)
            .putExtra(HostActivity.EXTRA_HOST_ID, ring.hostId).putExtra("ringId", ring.ringId).putExtra("action", action)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)

    fun revealNames(ctx: Context, ring: Ring) =
        ring.revealNames(ctx.getSystemService(KeyguardManager::class.java).isKeyguardLocked, showNames)

    private fun present(ctx: Context, ring: Ring) {
        val remaining = ring.expiresAt - System.currentTimeMillis()
        if (remaining <= 0) return
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val locked = ctx.getSystemService(KeyguardManager::class.java).isKeyguardLocked
        if (!ring.shouldNotify(frontHost, locked)) {
            if (posted.remove(ring.key)) nm.cancel(ring.key, ID)
            screens.remove(ring.key)?.finish()
            return
        }
        if (!nm.areNotificationsEnabled() || ring.key in posted || ring.key in screens) return
        fun pending(intent: Intent) = PendingIntent.getActivity(ctx, 0, intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val open = pending(Intent(ctx, IncomingCallActivity::class.java).setAction(ring.key))
        val decline = pending(answer(ctx, ring, "decline"))
        val accept = pending(answer(ctx, ring, "accept"))
        val name = ring.fromName.ifBlank { ctx.getString(R.string.call_label) }
        val label = ring.label.ifBlank { ctx.getString(R.string.call_label) }

        fun base() = Notification.Builder(ctx, NotifyPresenter.CH_CALL)
            .setSmallIcon(R.drawable.ic_stat_pleiad)
            .setCategory(Notification.CATEGORY_CALL)
            .setContentIntent(open).setTimeoutAfter(remaining).setOnlyAlertOnce(true)

        fun post(callStyle: Boolean): Boolean {
            try {
                val note = base().setContentTitle(name).setContentText(label)
                if (showNames) note.setVisibility(Notification.VISIBILITY_PUBLIC)
                else note.setVisibility(Notification.VISIBILITY_PRIVATE)
                    .setPublicVersion(base().setContentTitle(ctx.getString(R.string.call_heading)).build())
                if (callStyle) {
                    // CallStyle needs a full-screen intent even when Android chooses heads-up display.
                    val person = Person.Builder().setName(name).build()
                    note.setSubText(label).setStyle(Notification.CallStyle.forIncomingCall(person, decline, accept))
                        .setFullScreenIntent(open, true)
                } else {
                    fun action(title: Int, intent: PendingIntent) =
                        Notification.Action.Builder(null as Icon?, ctx.getString(title), intent).build()
                    note.addAction(action(R.string.call_decline, decline))
                        .addAction(action(R.string.call_accept, accept))
                }
                nm.notify(ring.key, ID, note.build())
                return true
            } catch (_: SecurityException) {
                return false
            } catch (_: IllegalArgumentException) {
                return false
            }
        }
        if (post(true) || post(false)) posted.add(ring.key)
    }

    fun attach(activity: IncomingCallActivity): Ring? {
        val ring = active[activity.key] ?: return null
        if (ring.expiresAt <= System.currentTimeMillis()) return null
        screens.put(ring.key, activity)?.finish()
        return ring
    }

    fun detach(activity: IncomingCallActivity) {
        screens.remove(activity.key, activity)
    }
}

class IncomingCallActivity : Activity() {
    val key get() = intent.action.orEmpty()

    private lateinit var ring: Ring
    private lateinit var initial: TextView
    private lateinit var name: TextView
    private lateinit var label: TextView

    private fun dp(value: Int) = (resources.displayMetrics.density * value + 0.5f).toInt()
    private fun circle(color: Int) = GradientDrawable().apply {
        shape = GradientDrawable.OVAL
        setColor(getColor(color))
    }

    private fun line(size: Float, bold: Boolean = false) = TextView(this).apply {
        textSize = size
        setTextColor(getColor(if (bold) R.color.call_name else R.color.call_secondary))
        if (bold) setTypeface(typeface, Typeface.BOLD)
        gravity = Gravity.CENTER
        maxLines = 1
        ellipsize = TextUtils.TruncateAt.END
    }

    private fun column() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER_HORIZONTAL
    }

    private fun button(join: Boolean) = column().apply {
        val title = getString(if (join) R.string.call_accept else R.string.call_decline)
        addView(ImageButton(context).apply {
            contentDescription = title
            background = circle(if (join) R.color.call_brand else R.color.call_button)
            elevation = dp(7).toFloat()
            setImageResource(R.drawable.ic_call_phone)
            setColorFilter(getColor(if (join) android.R.color.white else R.color.call_decline))
            if (!join) rotation = 135f
            setOnClickListener {
                startActivity(IncomingCalls.answer(context, ring, if (join) "accept" else "decline"))
                finish()
            }
        }, dp(72), dp(72))
        addView(line(15f, true).apply {
            text = title
            setPadding(0, dp(10), 0, 0)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
        })
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        ring = IncomingCalls.attach(this) ?: return finish()
        window.setDecorFitsSystemWindows(false)
        window.statusBarColor = android.graphics.Color.TRANSPARENT
        window.navigationBarColor = android.graphics.Color.TRANSPARENT
        val light = resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK ==
            android.content.res.Configuration.UI_MODE_NIGHT_NO
        val bars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
        val content = column().apply { setPadding(dp(16), dp(32), dp(16), dp(32)) }
        fun gap(weight: Float) = content.addView(View(this), LinearLayout.LayoutParams(1, 0, weight))
        gap(70f)
        content.addView(LinearLayout(this).apply {
            gravity = Gravity.CENTER
            addView(ImageView(context).apply {
                background = GradientDrawable().apply {
                    setColor(getColor(R.color.call_brand))
                    cornerRadius = dp(4).toFloat()
                }
                setImageResource(R.drawable.ic_stat_pleiad)
            }, dp(16), dp(16))
            addView(line(14f).apply {
                setPadding(dp(6), 0, 0, 0)
                setText(R.string.call_heading)
            })
        })
        initial = line(42f, true).apply { background = circle(R.color.call_ring) }
        content.addView(FrameLayout(this).apply {
            setPadding(0, dp(14), 0, dp(4))
            for (diameter in listOf(166, 146)) {
                addView(View(context).apply {
                    background = circle(android.R.color.transparent).apply {
                        setStroke(dp(3), getColor(R.color.call_ring))
                    }
                    if (diameter == 166) alpha = 0.12f
                }, FrameLayout.LayoutParams(dp(diameter), dp(diameter), Gravity.CENTER))
            }
            addView(initial, FrameLayout.LayoutParams(dp(112), dp(112), Gravity.CENTER))
        })
        name = line(25f, true)
        label = line(16f).apply { setPadding(0, dp(6), 0, 0) }
        content.addView(name)
        content.addView(label)
        gap(188f)
        content.addView(LinearLayout(this).apply {
            gravity = Gravity.CENTER
            clipChildren = false
            addView(button(false), dp(140), LinearLayout.LayoutParams.WRAP_CONTENT)
            addView(button(true), dp(140), LinearLayout.LayoutParams.WRAP_CONTENT)
        })
        gap(40f)
        setContentView(ScrollView(this).apply {
            isFillViewport = true
            setBackgroundResource(R.drawable.call_background)
            addView(content)
        })
        window.insetsController?.setSystemBarsAppearance(if (light) bars else 0, bars)
        updateNames()
    }

    override fun onResume() {
        super.onResume()
        if (::ring.isInitialized) updateNames()
    }

    private fun updateNames() {
        val reveal = IncomingCalls.revealNames(this, ring)
        val generic = getString(R.string.call_label)
        val caller = if (reveal) ring.fromName.trim() else ""
        initial.text = if (caller.isEmpty()) "" else caller.substring(0, caller.offsetByCodePoints(0, 1)).uppercase()
        name.text = caller.ifBlank { generic }
        label.text = if (reveal) ring.label.ifBlank { generic } else getString(R.string.call_channel)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (::ring.isInitialized) updateNames()
    }

    override fun onDestroy() {
        IncomingCalls.detach(this)
        super.onDestroy()
    }
}
