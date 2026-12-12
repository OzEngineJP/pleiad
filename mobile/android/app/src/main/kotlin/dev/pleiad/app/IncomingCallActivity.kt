package dev.pleiad.app

import android.app.Activity
import android.app.AlertDialog
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.widget.Button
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
    private var card: AlertDialog? = null
    private val screens = mutableMapOf<String, IncomingCallActivity>()
    private var showNames = false

    fun foreground(activity: Activity) {
        front = activity
        active.values.toList().forEach { present(activity, it) }
    }

    fun background(activity: Activity) {
        if (front !== activity) return
        front = null
        card?.dismiss()
        card = null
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
        if (card?.window?.decorView?.tag == key) {
            card?.dismiss()
            card = null
            active.values.firstOrNull()?.let { present(ctx, it) }
        }
    }

    fun answer(ctx: Context, ring: Ring, action: String) =
        Intent(ctx, HostActivity::class.java).setIdentifier(ring.key + action)
            .putExtra(HostActivity.EXTRA_HOST_ID, ring.hostId).putExtra("ringId", ring.ringId).putExtra("action", action)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)

    fun name(ctx: Context, ring: Ring, privateDisplay: Boolean = false): String {
        if (privateDisplay || showNames) return ring.fromName.ifBlank { ctx.getString(R.string.call_label) }
        return ctx.getString(R.string.call_label)
    }

    private fun present(ctx: Context, ring: Ring) {
        val remaining = ring.expiresAt - System.currentTimeMillis()
        if (remaining <= 0 || ring.key in screens) return
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val locked = ctx.getSystemService(KeyguardManager::class.java).isKeyguardLocked
        val activity = front
        if (activity != null && !locked && !activity.isFinishing) {
            if (posted.remove(ring.key)) nm.cancel(ring.key, ID)
            if (card == null) {
                fun respond(action: String) {
                    remove(activity, ring.key)
                    activity.startActivity(answer(activity, ring, action))
                }
                card = AlertDialog.Builder(activity)
                    .setTitle(name(activity, ring, privateDisplay = true))
                    .setMessage(R.string.call_channel)
                    .setPositiveButton(R.string.call_accept) { _, _ -> respond("accept") }
                    .setNegativeButton(R.string.call_decline) { _, _ -> respond("decline") }
                    .setCancelable(false).show()
                card?.window?.decorView?.tag = ring.key
            }
            return
        }
        if (!nm.areNotificationsEnabled() || ring.key in posted) return
        fun pending(intent: Intent) = PendingIntent.getActivity(ctx, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val person = Person.Builder().setName(name(ctx, ring)).build()
        val open = pending(Intent(ctx, IncomingCallActivity::class.java).setAction(ring.key))
        val note = Notification.Builder(ctx, NotifyPresenter.CH_CALL)
            .setSmallIcon(R.drawable.ic_stat_pleiad)
            .setCategory(Notification.CATEGORY_CALL)
            .setStyle(Notification.CallStyle.forIncomingCall(person,
                pending(answer(ctx, ring, "decline")), pending(answer(ctx, ring, "accept"))))
            .setContentIntent(open).setTimeoutAfter(remaining).setOnlyAlertOnce(true)
        if (locked && (Build.VERSION.SDK_INT < 34 || nm.canUseFullScreenIntent())) note.setFullScreenIntent(open, true)
        try {
            nm.notify(ring.key, ID, note.build())
            posted.add(ring.key)
        } catch (_: SecurityException) {
            // Permission may have changed since the check. Keep the foreground card available.
            runCatching { nm.notify(ring.key, ID, note.setFullScreenIntent(null, false).build()) }
                .onSuccess { posted.add(ring.key) }
        }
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

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val ring = IncomingCalls.attach(this) ?: return finish()
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
        }
        layout.addView(TextView(this).apply { text = IncomingCalls.name(context, ring); textSize = 28f })
        layout.addView(TextView(this).apply { setText(R.string.call_channel) })
        fun button(label: Int, action: String) {
            layout.addView(Button(this).apply {
                setText(label)
                setOnClickListener {
                    startActivity(IncomingCalls.answer(context, ring, action))
                    finish()
                }
            })
        }
        button(R.string.call_accept, "accept")
        button(R.string.call_decline, "decline")
        setContentView(layout)
    }

    override fun onDestroy() {
        IncomingCalls.detach(this)
        super.onDestroy()
    }
}
