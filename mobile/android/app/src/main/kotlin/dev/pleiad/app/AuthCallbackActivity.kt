package dev.pleiad.app

import android.app.Activity
import android.os.Bundle
import dev.pleiad.app.plus.PlusAuth

/**
 * Transparent trampoline for Pleiad Plus OAuth returns (App Link and pleiad://auth).
 * Finishing without targeting the singleTask MainActivity preserves any live HostActivity underneath
 * when re-authentication or sign-in was launched from inside the chat UI.
 */
class AuthCallbackActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val url = intent?.data?.toString()
        if (url != null && PlusAuth.isAuthCallback(url)) {
            (application as PleiadApp).plus.onAuthLink(url)
        }
        finish()
    }
}
