package dev.pleiad.app.plus

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

// The display name on the phone: the same rules as the desktop's core/plus/profile.mjs and web/plus-profile.mjs.

class PlusProfileTest {
    @Test fun validTrimsAndCountsCodePoints() {
        assertEquals("Taro Example", PlusProfile.valid("  Taro Example "))
        assertNull(PlusProfile.valid("   "))
        assertNull(PlusProfile.valid(null))
        assertNull(PlusProfile.valid(42))
        val emoji = "😀"
        assertEquals(emoji.repeat(40), PlusProfile.valid(emoji.repeat(40)))
        assertNull(PlusProfile.valid(emoji.repeat(41)))
        assertNull(PlusProfile.valid("a".repeat(41)))
    }

    @Test fun accountReadsNameAndEditable() {
        val (name, editable) = PlusProfile.of(JSONObject().put("displayName", " Hanako ").put("displayNameEditable", true))
        assertEquals("Hanako", name)
        assertTrue(editable)
        // an older Plus says neither
        val (none, older) = PlusProfile.of(JSONObject().put("email", "person@example.invalid"))
        assertNull(none)
        assertFalse(older)
        val account = PlusAccount.fromJson(JSONObject().put("email", "person@example.invalid").put("displayName", "Taro").put("displayNameEditable", true))
        assertEquals("Taro", account.displayName)
        assertTrue(account.displayNameEditable)
    }

    @Test fun bodySendsNullForBlankAndRefusesTooLong() {
        assertTrue(PlusProfile.body("  ").isNull("displayName"))
        assertTrue(PlusProfile.body(null).isNull("displayName"))
        assertEquals("Taro", PlusProfile.body(" Taro ").getString("displayName"))
        try {
            PlusProfile.body("a".repeat(41))
            fail("a 41-character name must not be sent")
        } catch (e: PlusApiError) {
            assertEquals(400, e.status)
        }
    }

    @Test fun resultGivesNameOrStatus() {
        assertEquals("Taro", PlusProfile.result { "Taro" }.getString("displayName"))
        assertTrue(PlusProfile.result { null }.isNull("displayName"))
        assertEquals(400, PlusProfile.result { throw PlusApiError(400, "bad_request") }.getInt("status"))
        assertEquals(0, PlusProfile.result { throw java.io.IOException("offline") }.getInt("status"))
    }
}
