package io.universaldownloader.app

import android.content.Intent
import java.util.concurrent.atomic.AtomicReference

/**
 * A link shared from another app, held until the interface asks for it.
 *
 * Filled by the activity and not by BridgePlugin, which only exists once the
 * WebView does. When Android has dropped the app from memory, a new share
 * rebuilds the activity and hands over its intent straight away, long before
 * that; the plugin would never hear of it.
 */
object SharedText {
    private val pending = AtomicReference<String?>(null)

    val waiting: Boolean
        get() = pending.get() != null

    /** The newest share wins: it is the one the user is waiting on. */
    fun receive(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND) return
        // Opened again from the recent apps, with the share that first
        // started it.
        if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return
        pending.set(intent.getStringExtra(Intent.EXTRA_TEXT) ?: return)
    }

    fun take(): String? = pending.getAndSet(null)
}
