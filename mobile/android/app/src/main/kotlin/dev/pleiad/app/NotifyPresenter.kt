package dev.pleiad.app

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import dev.pleiad.app.remote.NoticeKind
import dev.pleiad.app.remote.NotifyAction
import dev.pleiad.app.remote.NotifySettings
import dev.pleiad.app.remote.NotifySink

/**
 * Turns the planner's [NotifyAction]s into Android notifications.
 *
 * Texts are built here in the app's language from what the host sent (kind, host name, conversation name, and for a
 * bot reply completion the bot's name and the opening line of its post): the title is the conversation name, the body
 * says what happened, the sub-text is the host name — so a collapsed row still names the conversation. A bot reply
 * completion inverts title and body. On the lock screen the conversation name and the post opening are hidden unless the user
 * allowed it (VISIBILITY_PRIVATE and a generic public version). Two channels: "needs attention" (high) for approvals,
 * questions and failures, and "finished" (default). All notifications of one host form one group; the bundle is the
 * group's summary. Tapping opens the conversation: pleiad://open?h=<hostId>&s=<sessionId> (a bundle opens the newest
 * one). A device waiting on the host's approval window keeps title=event / body="device x waits" and has no
 * buttons; tapping opens the host list.
 */
class NotifyPresenter(private val ctx: Context) : NotifySink {
    companion object {
        const val CH_ATTENTION = "attention"
        const val CH_DONE = "done"
        const val CH_SERVICE = "service"
        const val CH_CALL = "calls"
        const val GROUP_KEY = "pleiad-notices"

        fun ensureChannels(ctx: Context) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(NotificationChannel(CH_CALL, ctx.getString(R.string.call_channel), NotificationManager.IMPORTANCE_HIGH))
            nm.createNotificationChannel(NotificationChannel(CH_ATTENTION, ctx.getString(R.string.notify_channel_attention), NotificationManager.IMPORTANCE_HIGH)
                .apply { description = ctx.getString(R.string.notify_channel_attention_desc) })
            nm.createNotificationChannel(NotificationChannel(CH_DONE, ctx.getString(R.string.notify_channel_done), NotificationManager.IMPORTANCE_DEFAULT)
                .apply { description = ctx.getString(R.string.notify_channel_done_desc) })
            nm.createNotificationChannel(NotificationChannel(CH_SERVICE, ctx.getString(R.string.notify_channel_service), NotificationManager.IMPORTANCE_MIN)
                .apply { description = ctx.getString(R.string.notify_channel_service_desc); setShowBadge(false) })
        }

        /** The link a notification opens. A bundle carries b=1 (and the newest conversation). */
        fun openUri(hostId: String, session: String, bundle: Boolean): Uri = Uri.Builder().scheme("pleiad").authority("open")
            .appendQueryParameter("h", hostId).appendQueryParameter("s", session).apply { if (bundle) appendQueryParameter("b", "1") }.build()
    }

    private val nm = NotificationManagerCompat.from(ctx)

    override fun clear() {
        IncomingCalls.clear(ctx)
        for (n in nm.activeNotifications) if (n.id != NotifyService.SERVICE_ID) nm.cancel(n.tag, n.id)
    }

    override fun act(actions: List<NotifyAction>, settings: NotifySettings) {
        if (actions.isEmpty()) return
        ensureChannels(ctx)
        for (a in actions) {
            when (a) {
                is NotifyAction.Ring -> IncomingCalls.show(ctx, a, settings.lockNames)
                is NotifyAction.Close -> IncomingCalls.close(ctx, a.key)
                is NotifyAction.Cancel -> nm.cancel(idOf(a.key))
                is NotifyAction.Post -> show(a.key, post(a, settings))
                is NotifyAction.Bundle -> show(a.key, bundle(a, settings))
            }
        }
    }

    private fun idOf(key: String) = key.hashCode()

    @Suppress("MissingPermission")   // checked by areNotificationsEnabled()
    private fun show(key: String, n: Notification) {
        if (!nm.areNotificationsEnabled()) return
        try { nm.notify(idOf(key), n) } catch (_: SecurityException) { /* permission revoked meanwhile */ }
    }

    private fun intent(hostId: String, session: String, bundle: Boolean, key: String): PendingIntent {
        val i = Intent(Intent.ACTION_VIEW, openUri(hostId, session, bundle), ctx, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        return PendingIntent.getActivity(ctx, idOf(key), i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun title(a: NotifyAction.Post): String = when (a.kind) {
        NoticeKind.APPROVAL -> if (a.pending > 1) ctx.getString(R.string.notify_approval_many, a.pending) else ctx.getString(R.string.notify_approval)
        NoticeKind.QUESTION -> if (a.pending > 1) ctx.getString(R.string.notify_question_many, a.pending) else ctx.getString(R.string.notify_question)
        NoticeKind.FAILED -> ctx.getString(R.string.notify_failed)
        NoticeKind.SCHEDULE_MISSED -> ctx.getString(R.string.notify_schedule_missed)
        NoticeKind.DEVICE -> ctx.getString(R.string.notify_approval)
        else -> ctx.getString(R.string.notify_done)
    }

    private fun publicText(kind: String): String = ctx.getString(when (kind) {
        NoticeKind.APPROVAL -> R.string.notify_public_approval
        NoticeKind.QUESTION -> R.string.notify_public_question
        NoticeKind.FAILED -> R.string.notify_public_failed
        NoticeKind.SCHEDULE_MISSED -> R.string.notify_public_schedule_missed
        NoticeKind.DEVICE -> R.string.notify_public_device
        else -> R.string.notify_public_done
    })

    private fun base(channel: String, hostId: String, host: String, at: Long, settings: NotifySettings, publicText: String): NotificationCompat.Builder {
        val b = NotificationCompat.Builder(ctx, channel)
            // One group per host; the planner's bundle is the group summary (the children stay visible inside it)
            .setGroup("$GROUP_KEY:$hostId")
            .setSmallIcon(R.drawable.ic_stat_pleiad)
            .setSubText(host.takeIf { it.isNotEmpty() })
            .setWhen(at.takeIf { it > 0 } ?: System.currentTimeMillis())
            .setShowWhen(true)
            .setAutoCancel(true)
            .setCategory(if (channel == CH_ATTENTION) NotificationCompat.CATEGORY_MESSAGE else NotificationCompat.CATEGORY_STATUS)
            .setPriority(if (channel == CH_ATTENTION) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT)
        if (settings.lockNames) {
            b.setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
        } else {
            // The lock screen shows only a generic sentence; the conversation name appears once unlocked
            b.setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            b.setPublicVersion(NotificationCompat.Builder(ctx, channel).setSmallIcon(R.drawable.ic_stat_pleiad)
                .setContentTitle(ctx.getString(R.string.app_name)).setContentText(publicText).setSubText(host.takeIf { it.isNotEmpty() }).build())
        }
        return b
    }

    /** The host list (a device notice belongs to no conversation). */
    private fun listIntent(key: String): PendingIntent {
        val i = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        return PendingIntent.getActivity(ctx, idOf(key), i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun post(a: NotifyAction.Post, settings: NotifySettings): Notification {
        val device = a.kind == NoticeKind.DEVICE
        // The title is the conversation name and the body is what happened; a device notice has no conversation, so it
        // keeps the old shape (title = the event, body = "device x is waiting to be allowed")
        val reply = a.kind == NoticeKind.DONE && a.excerpt != null && a.actor.isNotBlank()
        val heading = if (device) title(a) else if (reply) ctx.getString(R.string.notify_reply, a.actor, a.excerpt) else a.title.ifBlank { ctx.getString(R.string.notify_untitled) }
        val body = if (device) ctx.getString(R.string.notify_device_body, a.title.ifBlank { "?" }) else if (reply) a.title.ifBlank { ctx.getString(R.string.notify_untitled) } else title(a)
        val b = base(if (a.attention) CH_ATTENTION else CH_DONE, a.hostId, a.host, a.at, settings, publicText(a.kind))
            .setContentTitle(heading).setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .setContentIntent(if (device) listIntent(a.key) else intent(a.hostId, a.session, false, a.key))
        if (a.silent) b.setOnlyAlertOnce(true).setSilent(true)
        return b.build()
    }

    private fun bundle(a: NotifyAction.Bundle, settings: NotifySettings): Notification {
        val title = ctx.resources.getQuantityString(R.plurals.notify_bundle, a.count, a.count)
        val names = a.titles.map { it.ifBlank { ctx.getString(R.string.notify_untitled) } }
        val shown = names.take(5)
        val style = NotificationCompat.InboxStyle().setBigContentTitle(title)
        for (n in shown) style.addLine(n)
        if (names.size > shown.size) style.setSummaryText(ctx.getString(R.string.notify_bundle_more, names.size - shown.size))
        val b = base(CH_DONE, a.hostId, a.host, a.at, settings, title)
            .setGroupSummary(true)
            .setContentTitle(title).setContentText(names.take(3).joinToString(" / "))
            .setStyle(style)
            .setContentIntent(intent(a.hostId, a.session, true, a.key))
        if (a.silent) b.setOnlyAlertOnce(true).setSilent(true)
        return b.build()
    }
}
