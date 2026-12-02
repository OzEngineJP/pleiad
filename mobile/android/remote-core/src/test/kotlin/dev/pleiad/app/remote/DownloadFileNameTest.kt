package dev.pleiad.app.remote

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DownloadFileNameTest {
    @Test fun utf8ExtendedNameWinsOverAsciiFallback() {
        val header = "attachment; filename=\"plain.png\"; filename*=UTF-8''%E7%94%BB%E5%83%8F%20-%20final.png"
        assertEquals("画像 - final.png", DownloadFileName.fromContentDisposition(header))
    }

    @Test fun extendedNameDecodesCharactersEncodeUriComponentLeavesBare() {
        val header = "attachment; filename*=UTF-8''%E6%97%A5%E6%9C%AC%E8%AA%9E%20file%27s%20%281%29.txt"
        assertEquals("日本語 file's (1).txt", DownloadFileName.fromContentDisposition(header))
    }

    @Test fun aPlusInAnExtendedNameStaysAPlus() {
        assertEquals("a+b c.txt", DownloadFileName.fromContentDisposition("attachment; filename*=UTF-8''a+b%20c.txt"))
    }

    @Test fun plainAndQuotedNamesAreStillRead() {
        assertEquals("report 2026.zip", DownloadFileName.fromContentDisposition("attachment; filename=\"report 2026.zip\""))
        assertEquals("say \"hi\".txt", DownloadFileName.fromContentDisposition("attachment; filename=\"say \\\"hi\\\".txt\""))
    }

    @Test fun aBrokenExtendedValueFallsBackToThePlainName() {
        val header = "attachment; filename*=UTF-8''%zz; filename=\"fallback.txt\""
        assertEquals("fallback.txt", DownloadFileName.fromContentDisposition(header))
    }

    @Test fun pathSeparatorsCannotLeaveTheDownloadsFolder() {
        assertEquals("dir_file.txt", DownloadFileName.fromContentDisposition("attachment; filename=\"dir/file.txt\""))
        assertEquals("dir_file.txt", DownloadFileName.fromContentDisposition("attachment; filename=\"dir\\\\file.txt\""))
        assertNull(DownloadFileName.fromContentDisposition("attachment; filename=\"..\""))
    }

    @Test fun inlineAndMissingNamesHaveNoSuggestion() {
        assertNull(DownloadFileName.fromContentDisposition("inline; filename*=UTF-8''a.txt"))
        assertNull(DownloadFileName.fromContentDisposition("attachment"))
        assertNull(DownloadFileName.fromContentDisposition(null))
    }
}
