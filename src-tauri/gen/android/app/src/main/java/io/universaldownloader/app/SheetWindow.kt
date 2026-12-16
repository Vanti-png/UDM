package io.universaldownloader.app

import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.ProgressBar
import androidx.activity.OnBackPressedCallback
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat

/**
 * The two shapes of the app's one window: the whole app, and the panel a
 * shared link opens over the app it was shared from.
 *
 * The panel is drawn by the page (`ShareSheet.tsx`); this makes everything
 * around it see-through, and sends the app to the back when the panel closes,
 * which puts the user where they were. Both shapes share the activity because
 * the Rust core lives with its WebView: a second activity would mean a second
 * core, and two of them over one database.
 */
class SheetWindow(private val activity: MainActivity) {
    /** Read by the page from the WebView's own thread. */
    @Volatile
    var isOpen = false
        private set

    @Volatile
    private var insets = "0,0"

    private var webView: WebView? = null
    private var waiting: View? = null
    private var pageReady = false

    /** The user is on the way out, and the panel with them once they are gone. */
    private var leaving = false

    /** A permission dialog stands over the panel; closing waits for its answer. */
    private var asking = false
    private var closeWhenAnswered = false

    private var pageDark = (activity.resources.configuration.uiMode and
        Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    private var pageColor = ContextCompat.getColor(activity, R.color.app_background)

    private val back = object : OnBackPressedCallback(false) {
        override fun handleOnBackPressed() {
            val page = webView
            if (page == null || !pageReady) {
                close()
                return
            }
            // A menu open in the panel goes first; only the page knows of it.
            page.evaluateJavascript(
                "typeof window.udSheetBack === 'function' && (window.udSheetBack(), true)",
            ) { answered -> if (answered != "true") close() }
        }
    }

    // -- the two shapes -------------------------------------------------------

    fun open() {
        isOpen = true
        leaving = false
        closeWhenAnswered = false
        apply()
        claimBack()
        // The WebView goes on showing what it last drew, the whole app, until
        // the page has answered: held back till then, so that no moment of it
        // gets between the app underneath and the panel.
        webView?.alpha = 0f
        showWaiting(if (pageReady) WARM_WAIT_MS else 0L)
        tellPage()
    }

    /** How the app starts when nothing was shared. */
    fun showWhole() = apply()

    /** The whole app again, in the same window. */
    fun expand() {
        closeWhenAnswered = false
        if (!isOpen) return
        isOpen = false
        leaving = false
        back.isEnabled = false
        show()
        apply()
        tellPage()
    }

    /** Back to the app the link came from. The work goes on without a window. */
    fun close() {
        if (asking) {
            closeWhenAnswered = true
            return
        }
        leaving = true
        activity.moveTaskToBack(true)
    }

    // -- told by the activity ---------------------------------------------------

    fun attach(view: WebView) {
        webView = view
        pageReady = false
        if (isOpen) view.alpha = 0f
        view.addJavascriptInterface(Shell(), "UdShell")
        apply()
    }

    /** The page has drawn itself and has come for the shared link. */
    fun onPageReady() {
        pageReady = true
        reveal()
        // The last callback added is asked first, and Tauri's own arrived after
        // this one when the app was started by a share.
        if (isOpen) claimBack()
    }

    fun onPageTheme(dark: Boolean, color: Int) {
        pageDark = dark
        pageColor = color
        apply()
    }

    fun onResume() {
        leaving = false
    }

    /** Home, or another app from the recents: the panel does not wait behind. */
    fun onUserLeaving() {
        if (isOpen && !asking) leaving = true
    }

    /**
     * Only once nothing shows any more: the page swaps the panel for the whole
     * app, which would otherwise flash up while the window was still leaving.
     * The screen going off stops the activity too, and leaves the panel be.
     */
    fun onStop() {
        if (leaving) expand()
    }

    fun onPermissionAsked() {
        asking = true
    }

    fun onPermissionAnswered() {
        asking = false
        if (!closeWhenAnswered) return
        // Opening the app from the launcher takes the dialog down as well, which
        // counts as an answer: the panel is let go of by then, and closing it
        // would send the app that was just opened away again.
        activity.window.decorView.postDelayed({
            if (closeWhenAnswered) {
                closeWhenAnswered = false
                close()
            }
        }, ANSWER_SETTLES_MS)
    }

    /**
     * The whole app is kept clear of the bars by padding. The panel reaches
     * under the navigation bar instead, as a system sheet does, and is told how
     * much of it is covered.
     */
    fun padded(view: View, all: WindowInsetsCompat) {
        val bars = all.getInsets(
            WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
        )
        val keyboard = all.getInsets(WindowInsetsCompat.Type.ime())
        if (isOpen) {
            view.setPadding(bars.left, 0, bars.right, keyboard.bottom)
        } else {
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, keyboard.bottom))
        }
        val density = activity.resources.displayMetrics.density
        val bottom = if (keyboard.bottom > 0) 0 else bars.bottom
        val next = "${(bars.top / density).toInt()},${(bottom / density).toInt()}"
        if (next != insets) {
            insets = next
            if (isOpen) tellPage()
        }
    }

    // -- how it is done -----------------------------------------------------------

    private fun apply() {
        val window = activity.window
        // The theme is translucent, which is what lets the app underneath show
        // at all. While the whole app is up that is turned off again, so the
        // system can stop drawing what is behind it. Before Android 11 there is
        // no asking for that, and an opaque background has to do.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) activity.setTranslucent(isOpen)

        val background = if (isOpen) Color.TRANSPARENT else pageColor
        window.setBackgroundDrawable(ColorDrawable(background))
        webView?.setBackgroundColor(background)

        // Android 8 and 9 draw the navigation bar over the window rather than
        // letting it show through, in a scrim chosen by the phone's theme, which
        // the icons below would not match. Painted the page's colour, it matches
        // them. Android 7 cannot darken the icons, so its bar keeps the dark
        // scrim they are drawn for.
        if (Build.VERSION.SDK_INT in Build.VERSION_CODES.O until Build.VERSION_CODES.Q) {
            @Suppress("DEPRECATION") // from Android 15, which this never reaches
            window.navigationBarColor = pageColor
        }
        WindowCompat.getInsetsController(window, window.decorView).run {
            // Over the panel's scrim the status bar is dark whatever the theme.
            isAppearanceLightStatusBars = !pageDark && !isOpen
            isAppearanceLightNavigationBars = !pageDark
        }
        activity.findViewById<View>(android.R.id.content)?.let { ViewCompat.requestApplyInsets(it) }
    }

    /** Shows the page once what it has just changed is really drawn. */
    private fun reveal() {
        val page = webView ?: return
        page.postVisualStateCallback(
            0,
            object : WebView.VisualStateCallback() {
                override fun onComplete(requestId: Long) = show()
            },
        )
        // It is not promised to come for a page that is not on screen.
        page.postDelayed({ show() }, REVEAL_BY_MS)
    }

    private fun show() {
        webView?.alpha = 1f
        hideWaiting()
    }

    private fun claimBack() {
        back.remove()
        back.isEnabled = true
        activity.onBackPressedDispatcher.addCallback(back)
    }

    private fun tellPage() {
        val page = webView ?: return
        page.post {
            page.evaluateJavascript("window.dispatchEvent(new Event('ud-shell'))", null)
        }
    }

    /**
     * Stands in for the panel while the app starts, which can take a second or
     * two: a share that seems to do nothing is pressed again. It sits in the
     * window's root, since the WebView replaces the content view when it comes.
     */
    private fun showWaiting(delay: Long) {
        if (waiting != null) return
        val density = activity.resources.displayMetrics.density
        val radius = 24 * density
        val card = FrameLayout(activity).apply {
            background = GradientDrawable().apply {
                setColor(pageColor)
                cornerRadii = floatArrayOf(radius, radius, radius, radius, 0f, 0f, 0f, 0f)
            }
            isClickable = true
            // An app that was already running is ready before this would be seen.
            if (delay > 0) {
                alpha = 0f
                animate().alpha(1f).setStartDelay(delay).setDuration(120)
            }
            addView(
                ProgressBar(activity),
                FrameLayout.LayoutParams(
                    (32 * density).toInt(),
                    (32 * density).toInt(),
                    Gravity.CENTER,
                ),
            )
        }
        (activity.window.decorView as ViewGroup).addView(
            card,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                (200 * density).toInt(),
                Gravity.BOTTOM,
            ),
        )
        waiting = card
    }

    private fun hideWaiting() {
        val card = waiting ?: return
        waiting = null
        (card.parent as? ViewGroup)?.removeView(card)
    }

    private companion object {
        const val WARM_WAIT_MS = 350L
        const val REVEAL_BY_MS = 600L
        const val ANSWER_SETTLES_MS = 150L
    }

    /** `window.UdShell`: what the page has to know before it first draws. */
    inner class Shell {
        @JavascriptInterface
        fun sheet(): Boolean = isOpen

        /** The status bar and the navigation bar, as "top,bottom" in CSS pixels. */
        @JavascriptInterface
        fun insets(): String = insets
    }
}
