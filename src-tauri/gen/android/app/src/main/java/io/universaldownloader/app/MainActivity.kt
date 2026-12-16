package io.universaldownloader.app

import android.content.Intent
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  lateinit var sheet: SheetWindow
    private set

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    sheet = SheetWindow(this)
    // With a saved state the activity is being rebuilt, after Android dropped
    // the app from memory or a configuration change, and its intent is still
    // the one that first started it: a link long since dealt with. A new share
    // that brought the app back comes through onNewIntent.
    if (savedInstanceState == null) SharedText.receive(intent)
    intent = plainStart()
    // The first one added is the last one asked, so this is what is left when
    // nothing in the app has any use for Back. Left to Android, an app that was
    // started by a share would be closed by it, and its downloads with it.
    onBackPressedDispatcher.addCallback(
      object : OnBackPressedCallback(true) {
        override fun handleOnBackPressed() {
          moveTaskToBack(true)
        }
      }
    )
    super.onCreate(savedInstanceState)
    if (SharedText.waiting) sheet.open() else sheet.showWhole()
  }

  override fun onNewIntent(intent: Intent) {
    // Before super, which lets BridgePlugin tell the page to come and take it.
    SharedText.receive(intent)
    if (SharedText.waiting) sheet.open() else sheet.expand()
    super.onNewIntent(plainStart())
  }

  /**
   * What Tauri is told the activity was started with. Given the share itself it
   * reads the text a second time, as an address to open, and takes the
   * activity's id from extras that are another app's. The share is ours, and
   * SharedText has it by now.
   */
  private fun plainStart() = Intent(Intent.ACTION_MAIN).setClass(this, MainActivity::class.java)

  override fun onResume() {
    super.onResume()
    sheet.onResume()
  }

  override fun onUserLeaveHint() {
    super.onUserLeaveHint()
    sheet.onUserLeaving()
  }

  override fun onStop() {
    super.onStop()
    sheet.onStop()
  }

  override fun onRequestPermissionsResult(
    requestCode: Int,
    permissions: Array<out String>,
    grantResults: IntArray
  ) {
    super.onRequestPermissionsResult(requestCode, permissions, grantResults)
    sheet.onPermissionAnswered()
  }

  /**
   * Edge-to-edge is enforced from Android 15, which would put the page under
   * the status bar, the navigation bar and the keyboard. `SheetWindow.padded`
   * keeps every control reachable; the window behind the bars is painted to
   * match the page by `SheetWindow.onPageTheme`.
   */
  override fun onWebViewCreate(webView: WebView) {
    // tauri.conf.json's backgroundColor is the desktop's dark, which on a
    // light phone would show as a dark frame before the page paints, so
    // tauri.android.conf.json repeats the window without it and the WebView
    // takes the window's colour, which follows the phone's theme.
    sheet.attach(webView)
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      sheet.padded(view, insets)
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(content)
  }
}
