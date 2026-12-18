package dev.pleiad.app.remote

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private fun loadNotifyVectors(): JSONObject {
    val path = System.getProperty("pleiad.notifyVectors") ?: "../../../tests/remote/notify-vectors.json"
    return JSONObject(File(path).readText(Charsets.UTF_8))
}

/** tests/remote/notify-vectors.json: the same file core/notify/crypto.mjs (tests/unit/push-notify.mjs) reads. */
class NotifyCryptoTest {
    private val v = loadNotifyVectors()
    private val key = hex(v.getString("key"))
    private val hostId = v.getString("hostId")
    private val deviceId = v.getString("deviceId")

    @Test fun opensWhatNodeSealed() {
        val cases = v.getJSONArray("cases")
        assertTrue(cases.length() >= 5)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val want = c.getJSONObject("notice")
            val got = NotifyCrypto.open(key, hostId, deviceId, c.getString("blob"))
            assertNotNull(c.getString("name"), got)
            assertEquals(want.getString("kind"), got!!.kind)
            assertEquals(want.getLong("seq"), got.seq)
            assertEquals(want.getLong("at"), got.at)
            assertEquals(want.getString("hostId"), got.hostId)
            assertEquals(want.getString("host"), got.host)
            assertEquals(want.getString("session"), got.session)
            assertEquals(want.getString("title"), got.title)
            if (want.has("ringId")) assertEquals(want.getString("ringId"), got.ringId)
            if (want.has("callId")) {
                assertEquals(want.getString("callId"), got.callId)
                assertEquals(want.getString("fromName"), got.fromName)
                assertEquals(want.getString("label"), got.label)
                assertEquals(want.getLong("expiresAt"), got.expiresAt)
            }
            assertEquals(want.optString("id").takeIf { it.isNotEmpty() }, got.id)
            assertEquals(want.optString("cancel").takeIf { it.isNotEmpty() }, got.cancel)
        }
    }

    @Test fun japaneseTitleSurvives() {
        val c = v.getJSONArray("cases").getJSONObject(0)
        assertEquals(c.getJSONObject("notice").getString("title"), NotifyCrypto.open(key, hostId, deviceId, c.getString("blob"))!!.title)
    }

    @Test fun refusesWrongKeyHostDeviceAndTampering() {
        val blob = v.getJSONArray("cases").getJSONObject(1).getString("blob")
        assertNull(NotifyCrypto.open(NotifyCrypto.generateKey(), hostId, deviceId, blob))
        assertNull(NotifyCrypto.open(key, "zzzzzzzzzzzzzzzzzzzzzzzzzz", deviceId, blob))
        assertNull(NotifyCrypto.open(key, hostId, "dOther", blob))
        val raw = java.util.Base64.getUrlDecoder().decode(blob)
        raw[40] = (raw[40].toInt() xor 1).toByte()
        assertNull(NotifyCrypto.open(key, hostId, deviceId, java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(raw)))
        assertNull(NotifyCrypto.open(key, hostId, deviceId, "short"))
        assertNull(NotifyCrypto.open(key, hostId, deviceId, ""))
    }

    @Test fun sealAndOpenRoundTrip() {
        val k = NotifyCrypto.generateKey()
        val json = JSONObject().put("v", 1).put("seq", 5).put("at", 1).put("kind", "done").put("hostId", hostId).put("host", "h").put("session", "s").put("title", "題")
        val blob = NotifyCrypto.seal(k, hostId, deviceId, json)
        assertEquals(java.util.Base64.getUrlDecoder().decode(blob).size, NotifyCrypto.BLOB_BYTES)
        assertEquals("題", NotifyCrypto.open(k, hostId, deviceId, blob)!!.title)
    }
}

class NotifyPlannerTest {
    @Test fun onlyTheVisibleHostOwnsTheCardAndPrivacyAppliesOnlyWhenLocked() {
        val ring = NotifyAction.Ring("key", "host", "r", "Alex", 2000, "Example")
        assertFalse(ring.shouldNotify("host", locked = false))
        assertTrue(ring.shouldNotify("other", locked = false))
        assertTrue(ring.shouldNotify(null, locked = false))
        assertTrue(ring.shouldNotify("host", locked = true))
        assertTrue(ring.revealNames(locked = false, lockNames = false))
        assertFalse(ring.revealNames(locked = true, lockNames = false))
        assertTrue(ring.revealNames(locked = true, lockNames = true))
    }

    private val host = "abcdefghijklmnopqrstuvwxyz"
    private var seq = 100L
    private val on = NotifySettings(enabled = true)
    private val p = NotifyPlanner()

    private fun notice(kind: String, session: String, title: String = "t-$session", id: String? = null, cancel: String? = null, hostId: String = host, s: Long = ++seq) =
        PushNotice(s, 1000 + s, kind, hostId, "main-pc", session, title, id, cancel)

    private fun slot(session: String, hostId: String = host) = NotifyPlanner.slotKey(hostId, session)

    @Test fun ringOrderAndLifetimeAreIndependentOfConversationSequence() {
        val planner = NotifyPlanner { 1000L }
        val ring = notice(NoticeKind.CALL_RING, "").copy(ringId = "r", callId = "c", expiresAt = 2000)
        val close = ring.copy(kind = NoticeKind.CALL_CLOSE, seq = ring.seq + 1)
        assertTrue(planner.onNotice(ring.copy(expiresAt = 1000), on).isEmpty())
        assertTrue(planner.onNotice(ring, NotifySettings()).isEmpty())
        val shown = planner.onNotice(ring, on).single() as NotifyAction.Ring
        assertTrue(planner.onNotice(ring, on).isEmpty())
        planner.onNotice(notice(NoticeKind.DONE, "s", s = 999), on)
        assertEquals(NotifyAction.Close(shown.key), planner.onNotice(close, on).single())
        planner.reset()
        assertTrue(planner.onNotice(ring.copy(seq = 1001), on).isEmpty())
        planner.onNotice(close.copy(ringId = "next"), on)
        assertTrue(planner.onNotice(ring.copy(ringId = "next"), on).isEmpty())
        assertTrue(planner.onNotice(ring.copy(hostId = "other"), on).single() is NotifyAction.Ring)
    }

    @Test fun approvalPostsAttentionAndCancelRemoves() {
        val a = p.onNotice(notice(NoticeKind.APPROVAL, "s1", "migrate", id = "p1"), on)
        val post = a.single() as NotifyAction.Post
        assertEquals(slot("s1"), post.key); assertTrue(post.attention); assertEquals("migrate", post.title); assertEquals(1, post.pending)
        assertEquals("main-pc", post.host)
        val c = p.onNotice(notice(NoticeKind.CANCEL, "s1", id = "p1", cancel = "approval"), on)
        assertEquals(listOf<NotifyAction>(NotifyAction.Cancel(slot("s1"))), c)
    }

    @Test fun aDeviceWaitingOnTheHostIsANoticeOfItsOwnAndFollowsTheReplySetting() {
        val post = p.onNotice(notice(NoticeKind.DEVICE, "", "Pixel 9", id = "r1"), on).single() as NotifyAction.Post
        assertEquals(NotifyPlanner.deviceKey(host, "r1"), post.key); assertTrue(post.attention); assertEquals("Pixel 9", post.title)
        assertEquals(NoticeKind.DEVICE, post.kind)
        assertEquals(listOf<NotifyAction>(NotifyAction.Cancel(NotifyPlanner.deviceKey(host, "r1"))),
            p.onNotice(notice(NoticeKind.CANCEL, "", id = "r1", cancel = "device"), on))
        assertEquals(0, p.onNotice(notice(NoticeKind.DEVICE, "", id = "r2"), NotifySettings(enabled = true, reply = false)).size)
        val json = JSONObject().put("v", 1).put("seq", 999).put("kind", "device").put("hostId", host).put("title", "Pixel 9").put("id", "r3")
        assertEquals(NoticeKind.DEVICE, PushNotice.fromJson(json)!!.kind)
    }

    @Test fun twoApprovalsInOneConversationShareOneNotification() {
        p.onNotice(notice(NoticeKind.APPROVAL, "s1", id = "p1"), on)
        val second = p.onNotice(notice(NoticeKind.QUESTION, "s1", id = "p2"), on).single() as NotifyAction.Post
        assertEquals(2, second.pending); assertEquals(NoticeKind.QUESTION, second.kind)
        val one = p.onNotice(notice(NoticeKind.CANCEL, "s1", id = "p1", cancel = "approval"), on).single() as NotifyAction.Post
        assertEquals(1, one.pending); assertTrue("updating the count does not alert again", one.silent)
        assertEquals(listOf<NotifyAction>(NotifyAction.Cancel(slot("s1"))), p.onNotice(notice(NoticeKind.CANCEL, "s1", id = "p2", cancel = "approval"), on))
    }

    @Test fun completionsBundleFromTheSecondOne() {
        val first = p.onNotice(notice(NoticeKind.DONE, "a"), on).single() as NotifyAction.Post
        assertFalse(first.attention); assertFalse(first.silent)
        val second = p.onNotice(notice(NoticeKind.DONE, "b"), on)
        assertEquals("each completion keeps its own notification", listOf<NotifyAction>(), second.filterIsInstance<NotifyAction.Cancel>())
        val child = second.filterIsInstance<NotifyAction.Post>().single()
        assertEquals(slot("b"), child.key); assertTrue("the new child posts quietly; the bundle alerts once", child.silent)
        val bundle = second.filterIsInstance<NotifyAction.Bundle>().single()
        assertEquals(2, bundle.count); assertEquals(listOf("t-b", "t-a"), bundle.titles); assertEquals("b", bundle.session); assertFalse(bundle.silent)
        val third = p.onNotice(notice(NoticeKind.DONE, "c"), on)
        assertEquals(listOf<NotifyAction>(), third.filterIsInstance<NotifyAction.Cancel>())
        assertTrue(third.filterIsInstance<NotifyAction.Post>().single().silent)
        assertEquals(3, third.filterIsInstance<NotifyAction.Bundle>().single().count)
    }

    @Test fun bundleShrinksAndComesBackToOne() {
        p.onNotice(notice(NoticeKind.DONE, "a"), on); p.onNotice(notice(NoticeKind.DONE, "b"), on); p.onNotice(notice(NoticeKind.DONE, "c"), on)
        val seen = p.onNotice(notice(NoticeKind.CANCEL, "c", cancel = "seen"), on)
        assertTrue(seen.first() == NotifyAction.Cancel(slot("c")))
        val b2 = seen.filterIsInstance<NotifyAction.Bundle>().single()
        assertEquals(2, b2.count); assertTrue("shrinking a bundle is quiet", b2.silent)
        val seenB = p.onNotice(notice(NoticeKind.CANCEL, "b", cancel = "seen"), on)
        assertTrue(seenB.contains(NotifyAction.Cancel(slot("b"))))
        assertTrue("back to one completion: the bundle goes", seenB.contains(NotifyAction.Cancel(bundleKeyOf())))
        assertTrue("the remaining completion was never removed and needs no re-post", seenB.none { it is NotifyAction.Post })
    }

    private fun bundleKeyOf() = NotifyPlanner.bundleKey(host)

    @Test fun failuresAreSeparateFromBundledCompletions() {
        p.onNotice(notice(NoticeKind.DONE, "a"), on); p.onNotice(notice(NoticeKind.DONE, "b"), on)
        val f = p.onNotice(notice(NoticeKind.FAILED, "x"), on).single() as NotifyAction.Post
        assertTrue(f.attention); assertEquals(NoticeKind.FAILED, f.kind)
        val seen = p.onNotice(notice(NoticeKind.CANCEL, "x", cancel = "seen"), on)
        assertEquals(listOf<NotifyAction>(NotifyAction.Cancel(slot("x"))), seen)
    }

    @Test fun scheduleMissedRequiresAttentionAndFollowsFailurePreference() {
        val post = p.onNotice(notice(NoticeKind.SCHEDULE_MISSED, "s1"), on).single() as NotifyAction.Post
        assertEquals(NoticeKind.SCHEDULE_MISSED, post.kind)
        assertTrue(post.attention)
        assertEquals(listOf<NotifyAction>(NotifyAction.Cancel(slot("s1"))),
            p.onNotice(notice(NoticeKind.CANCEL, "s1", cancel = "seen"), on))
        assertTrue(p.onNotice(notice(NoticeKind.SCHEDULE_MISSED, "s2"), NotifySettings(enabled = true, failed = false)).isEmpty())
    }

    @Test fun anApprovalOverwritesAFinishedConversationAndLeavesTheBundle() {
        p.onNotice(notice(NoticeKind.DONE, "a"), on); p.onNotice(notice(NoticeKind.DONE, "b"), on)
        val out = p.onNotice(notice(NoticeKind.APPROVAL, "a", id = "p9"), on)
        assertTrue(out.any { it is NotifyAction.Post && it.key == slot("a") && it.attention })
        assertTrue("one completion left: the bundle goes", out.any { it == NotifyAction.Cancel(bundleKeyOf()) })
        assertTrue("the other completion's own notification stays", out.none { it == NotifyAction.Cancel(slot("b")) } && out.none { it is NotifyAction.Post && it.key == slot("b") })
    }

    @Test fun repliesInOneThreadReplaceAndStillOpenTheirPost() {
        val first = notice(NoticeKind.DONE, "post-1").copy(collapse = "thread-1", excerpt = "調べました", actor = "Owl")
        val shown = p.onNotice(first, on).single() as NotifyAction.Post
        assertEquals(slot("thread-1"), shown.key)
        assertEquals("post-1", shown.session)
        assertEquals("調べました", shown.excerpt)
        assertEquals("Owl", shown.actor)
        val second = notice(NoticeKind.DONE, "post-2").copy(collapse = "thread-1", excerpt = "直しました", actor = "Owl")
        val replaced = p.onNotice(second, on).single() as NotifyAction.Post
        assertEquals("the same thread overwrites the same row", slot("thread-1"), replaced.key)
        assertEquals("the tap still opens the newest post", "post-2", replaced.session)
        assertEquals("直しました", replaced.excerpt)
        val opened = p.opened(host, "post-2", false)
        assertTrue(opened.contains(NotifyAction.Cancel(slot("thread-1"))))
    }

    @Test fun replaysAndOldSequenceNumbersAreIgnored() {
        val n = notice(NoticeKind.APPROVAL, "s1", id = "p1")
        assertEquals(1, p.onNotice(n, on).size)
        assertEquals(0, p.onNotice(n, on).size)
        assertEquals(0, p.onNotice(notice(NoticeKind.APPROVAL, "s2", id = "p2", s = n.seq - 5), on).size)
        assertEquals(1, p.onNotice(notice(NoticeKind.APPROVAL, "s2", id = "p2", s = n.seq + 5), on).size)
        val other = p.onNotice(notice(NoticeKind.APPROVAL, "s3", id = "p3", hostId = "bbbbbbbbbbbbbbbbbbbbbbbbbb", s = 1), on)
        assertEquals("sequence numbers are per host", 1, other.size)
    }

    @Test fun settingsAreEnforcedHereToo() {
        val off = NotifySettings(enabled = false)
        assertEquals(0, p.onNotice(notice(NoticeKind.APPROVAL, "s1", id = "p1"), off).size)
        val noReply = NotifySettings(enabled = true, reply = false)
        assertEquals(0, p.onNotice(notice(NoticeKind.APPROVAL, "s1", id = "p1"), noReply).size)
        assertEquals(0, p.onNotice(notice(NoticeKind.QUESTION, "s1", id = "p2"), noReply).size)
        assertEquals(1, p.onNotice(notice(NoticeKind.FAILED, "s2"), noReply).size)
        val noFailed = NotifySettings(enabled = true, failed = false)
        assertEquals(0, p.onNotice(notice(NoticeKind.FAILED, "s3"), noFailed).size)
        val noDone = NotifySettings(enabled = true, done = false)
        assertEquals(0, p.onNotice(notice(NoticeKind.DONE, "s4"), noDone).size)
        // a cancel is applied even when notifications were turned off since
        assertEquals(listOf<NotifyAction>(NotifyAction.Cancel(slot("s2"))), p.onNotice(notice(NoticeKind.CANCEL, "s2", cancel = "seen"), off))
    }

    @Test fun aCancelWithoutStateStillCancels() {
        assertEquals(listOf<NotifyAction>(NotifyAction.Cancel(slot("lost"))), p.onNotice(notice(NoticeKind.CANCEL, "lost", id = "p1", cancel = "approval"), on))
        assertEquals(listOf<NotifyAction>(NotifyAction.Cancel(slot("lost2"))), p.onNotice(notice(NoticeKind.CANCEL, "lost2", cancel = "seen"), on))
    }

    @Test fun anApprovalCancelDoesNotRemoveACompletion() {
        p.onNotice(notice(NoticeKind.DONE, "a"), on)
        assertEquals(0, p.onNotice(notice(NoticeKind.CANCEL, "a", id = "px", cancel = "approval"), on).size)
        assertEquals(0, p.onNotice(notice(NoticeKind.CANCEL, "a", cancel = "bogus"), on).size)
    }

    @Test fun tappingOpensAndBundleTapClearsAllCompletions() {
        p.onNotice(notice(NoticeKind.DONE, "a"), on); p.onNotice(notice(NoticeKind.DONE, "b"), on)
        val one = p.opened(host, "b", false)
        assertTrue("only the tapped child goes and the bundle is re-counted",
            one.contains(NotifyAction.Cancel(slot("b"))) && one.contains(NotifyAction.Cancel(bundleKeyOf())) && one.none { it == NotifyAction.Cancel(slot("a")) })
        p.onNotice(notice(NoticeKind.DONE, "c"), on)
        val cleared = p.opened(host, null, true)
        assertEquals("the bundle tap clears the children and the bundle itself",
            listOf(NotifyAction.Cancel(slot("a")), NotifyAction.Cancel(slot("c")), NotifyAction.Cancel(bundleKeyOf())), cleared)
        assertEquals("nothing is left to bundle", 1, (p.onNotice(notice(NoticeKind.DONE, "d"), on).single() as NotifyAction.Post).let { 1 })
    }

    @Test fun settingsJsonRoundTrip() {
        val s = NotifySettings(enabled = true, reply = false, failed = true, done = false, lockNames = true, skipPc = false)
        assertEquals(s, NotifySettings.fromJson(s.toJson()))
        assertEquals(NotifySettings(), NotifySettings.fromJson(JSONObject()))
        assertEquals(NotifySettings(), NotifySettings.fromJson(null))
    }

    private fun assertFalse(b: Boolean) = org.junit.Assert.assertFalse(b)
    private fun assertFalse(msg: String, b: Boolean) = org.junit.Assert.assertFalse(msg, b)
    private fun assertTrue(msg: String, b: Boolean) = org.junit.Assert.assertTrue(msg, b)
    private fun assertTrue(b: Boolean) = org.junit.Assert.assertTrue(b)
}
