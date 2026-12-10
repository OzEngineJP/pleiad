package dev.pleiad.app

import android.webkit.WebChromeClient.FileChooserParams
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts

/**
 * A page's file input that accepts only images (accept="image/…") and asks for one picture (no capture), such as the Plus profile picture,
 * opens the system photo picker instead of the generic file chooser. On devices without it, androidx falls back to the
 * document picker limited to images. Both WebViews use it: the shell's (MainActivity) and the host window's (HostActivity).
 */
object PhotoPick {
    fun wants(params: FileChooserParams): Boolean {
        val accept = params.acceptTypes.map { it.trim().lowercase() }.filter { it.isNotEmpty() }
        return params.mode == FileChooserParams.MODE_OPEN && !params.isCaptureEnabled
            && accept.isNotEmpty() && accept.all { it.startsWith("image/") }
    }

    fun request() = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
}
