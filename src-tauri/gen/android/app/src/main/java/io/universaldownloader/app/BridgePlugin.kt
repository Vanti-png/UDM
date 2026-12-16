package io.universaldownloader.app

import android.Manifest
import android.app.Activity
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.MediaScannerConnection
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.OpenableColumns
import android.provider.Settings
import android.webkit.MimeTypeMap
import android.webkit.WebView
import androidx.activity.result.ActivityResult
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File

@InvokeArg
class PathArgs {
    lateinit var path: String
}

@InvokeArg
class BackgroundWorkArgs {
    var active: Boolean = false
    var downloads: Int = 0
    var conversions: Int = 0
    var language: String = "en"
}

@InvokeArg
class SystemBarsArgs {
    var dark: Boolean = true
}

@InvokeArg
class PickArgs {
    var images: Boolean = false
}

/**
 * The Android half of `src-tauri/src/android.rs`: everything the Rust core
 * needs that only the OS can answer or do.
 */
@TauriPlugin
class BridgePlugin(private val activity: Activity) : Plugin(activity) {
    private var webView: WebView? = null

    private var askedForNotifications = false

    override fun load(webView: WebView) {
        this.webView = webView
        MediaStreamClient.install(webView)
        requestLegacyStorage()
    }

    override fun onNewIntent(intent: Intent) {
        // MainActivity has already put the text in SharedText.
        if (SharedText.waiting) {
            // The page asks for the text itself; this only tells it to look.
            webView?.post {
                webView?.evaluateJavascript(
                    "window.dispatchEvent(new Event('ud-shared-text'))",
                    null,
                )
            }
        }
    }

    /** Android 10 and older need the storage permission to write to Downloads. */
    private fun requestLegacyStorage() {
        if (Build.VERSION.SDK_INT > Build.VERSION_CODES.Q) return
        val permission = Manifest.permission.WRITE_EXTERNAL_STORAGE
        if (ContextCompat.checkSelfPermission(activity, permission) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(activity, arrayOf(permission), REQUEST_STORAGE)
        }
    }

    @Command
    fun environment(invoke: Invoke) {
        @Suppress("DEPRECATION")
        val downloads = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
        val result = JSObject()
        result.put("nativeLibraryDir", activity.applicationInfo.nativeLibraryDir)
        result.put("filesDir", activity.filesDir.absolutePath)
        result.put("cacheDir", activity.cacheDir.absolutePath)
        result.put("downloadsDir", downloads.absolutePath)
        invoke.resolve(result)
    }

    /** The editor's picture may be streamed from this file (see MediaStreamClient). */
    @Command
    fun allowMedia(invoke: Invoke) {
        val args = invoke.parseArgs(PathArgs::class.java)
        try {
            MediaStreamClient.allow(args.path)
            invoke.resolve()
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "the file could not be opened for preview")
        }
    }

    @Command
    fun takeSharedText(invoke: Invoke) {
        val result = JSObject()
        SharedText.take()?.let { result.put("text", it) }
        onSheet { it.onPageReady() }
        invoke.resolve(result)
    }

    /** The share panel has closed: back to the app the link came from. */
    @Command
    fun closeSheet(invoke: Invoke) {
        onSheet { it.close() }
        invoke.resolve()
    }

    /** The whole app in place of the share panel. */
    @Command
    fun expandSheet(invoke: Invoke) {
        onSheet { it.expand() }
        invoke.resolve()
    }

    private fun onSheet(act: (SheetWindow) -> Unit) {
        val main = activity as? MainActivity ?: return
        main.runOnUiThread { act(main.sheet) }
    }

    @Command
    fun setBackgroundWork(invoke: Invoke) {
        val args = invoke.parseArgs(BackgroundWorkArgs::class.java)
        try {
            if (args.active) {
                requestNotifications()
                BackgroundWorkService.update(activity, args.downloads, args.conversions, args.language)
            } else {
                BackgroundWorkService.stop(activity)
            }
            invoke.resolve()
        } catch (ex: Exception) {
            // Starting a foreground service from the background is refused on
            // Android 12+. The work carries on; it is only less protected.
            invoke.reject(ex.message ?: "background work could not be updated")
        }
    }

    /** Asked for once, at the moment a notification first has something to say. */
    private fun requestNotifications() {
        if (askedForNotifications || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        askedForNotifications = true
        val permission = Manifest.permission.POST_NOTIFICATIONS
        if (ContextCompat.checkSelfPermission(activity, permission) != PackageManager.PERMISSION_GRANTED) {
            activity.runOnUiThread {
                (activity as? MainActivity)?.sheet?.onPermissionAsked()
                ActivityCompat.requestPermissions(activity, arrayOf(permission), REQUEST_NOTIFICATIONS)
            }
        }
    }

    @Command
    fun setSystemBarsTheme(invoke: Invoke) {
        val args = invoke.parseArgs(SystemBarsArgs::class.java)
        // The page pads itself clear of the bars, so what shows behind them is the
        // window, which has to match the page's background.
        val background = Color.parseColor(if (args.dark) "#1C1C1E" else "#F5F5F7")
        onSheet { it.onPageTheme(args.dark, background) }
        invoke.resolve()
    }

    @Command
    fun openFile(invoke: Invoke) {
        val args = invoke.parseArgs(PathArgs::class.java)
        val file = File(args.path)
        if (!file.isFile) {
            invoke.reject("${file.name} is no longer on this device", FILE_MISSING)
            return
        }
        try {
            val intent = Intent(Intent.ACTION_VIEW)
                .setDataAndType(shareableUri(file), mimeTypeOf(file) ?: "*/*")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            invoke.resolve()
        } catch (ex: ActivityNotFoundException) {
            invoke.reject("No app on this device can open ${file.name}")
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "the file could not be opened")
        }
    }

    /** Hand a finished file to another app through the system's share sheet. */
    @Command
    fun shareFile(invoke: Invoke) {
        val args = invoke.parseArgs(PathArgs::class.java)
        val file = File(args.path)
        if (!file.isFile) {
            invoke.reject("${file.name} is no longer on this device", FILE_MISSING)
            return
        }
        try {
            val uri = shareableUri(file)
            val send = Intent(Intent.ACTION_SEND)
                .setType(mimeTypeOf(file) ?: "*/*")
                .putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            // The read grant travels on the ClipData, which the chooser carries
            // over to whatever is picked; Android 10 and later also draws the
            // sheet's preview of the file from it.
            send.clipData = ClipData.newUri(activity.contentResolver, file.name, uri)
            // A null title is the system's own, in the phone's language. This
            // app is not excluded from the list: all it takes from the sheet
            // is text, a link to download, so a file of any type the phone
            // knows never lists it. Only the `*/*` above, for an extension it
            // has no type for, can; picked there, it finds no link in what it
            // was handed and does nothing.
            activity.startActivity(Intent.createChooser(send, null))
            invoke.resolve()
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "the file could not be shared")
        }
    }

    /** A content:// address another app may read, through the manifest's FileProvider. */
    private fun shareableUri(file: File): Uri =
        FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)

    private fun mimeTypeOf(file: File): String? =
        MimeTypeMap.getSingleton().getMimeTypeFromExtension(file.extension.lowercase())

    /**
     * A file written by path into shared storage is not in the media index
     * until something asks for it to be, and the gallery, music players and the
     * system file picker all read that index rather than the disk.
     */
    @Command
    fun scanFile(invoke: Invoke) {
        val args = invoke.parseArgs(PathArgs::class.java)
        val type = MimeTypeMap.getSingleton()
            .getMimeTypeFromExtension(File(args.path).extension.lowercase())
        MediaScannerConnection.scanFile(activity.applicationContext, arrayOf(args.path), arrayOf(type), null)
        invoke.resolve()
    }

    /**
     * What Android knows about this app's connection, asked when a host name
     * could not be looked up: an app is told "No address associated with
     * hostname" whether the phone is offline, the app is not allowed online,
     * or a DNS server is not answering.
     */
    @Command
    fun networkStatus(invoke: Invoke) {
        val manager = activity.getSystemService(ConnectivityManager::class.java)
        // Still the only call that reports an app blocked from the network
        // without waiting for a callback.
        @Suppress("DEPRECATION")
        val blocked = manager.activeNetworkInfo?.detailedState == android.net.NetworkInfo.DetailedState.BLOCKED
        // Null while this app is blocked, as well as when there is no network.
        val network = manager.activeNetwork
        val capabilities = network?.let { manager.getNetworkCapabilities(it) }
        @Suppress("DEPRECATION")
        val vpn = manager.allNetworks.any {
            manager.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
        }

        val result = JSObject()
        result.put("connected", network != null || blocked)
        result.put("blocked", blocked)
        result.put("vpn", vpn)
        result.put("validated", capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true)
        result.put("dataSaver", manager.restrictBackgroundStatus == ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val link = network?.let { manager.getLinkProperties(it) }
            val privateDns = link?.privateDnsServerName ?: if (link?.isPrivateDnsActive == true) "automatic" else null
            privateDns?.let { result.put("privateDns", it) }
        }
        invoke.resolve(result)
    }

    /** This app's page in the system settings, where its data use is allowed. */
    @Command
    fun openAppSettings(invoke: Invoke) {
        try {
            activity.startActivity(
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}"))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
            invoke.resolve()
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "the app's settings could not be opened")
        }
    }

    @Command
    fun openDownloads(invoke: Invoke) {
        try {
            activity.startActivity(
                Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            )
            invoke.resolve()
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "the Downloads folder could not be opened")
        }
    }

    /**
     * Open the system installer on a downloaded update. Android asks the user
     * to allow installs from this app the first time; that screen is shown
     * here, and the install carries on if they allow it.
     */
    @Command
    fun installApk(invoke: Invoke) {
        val args = invoke.parseArgs(PathArgs::class.java)
        if (!canInstallPackages()) {
            val intent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${activity.packageName}"),
            )
            try {
                startActivityForResult(invoke, intent, "installPermissionReturned")
            } catch (ex: ActivityNotFoundException) {
                invoke.reject("installing apps is not allowed on this device", INSTALL_PERMISSION_DENIED)
            }
            return
        }
        launchInstaller(invoke, args.path)
    }

    // The result code says nothing here: the settings screen has no answer
    // to give, so the permission itself is checked again.
    @Suppress("UNUSED_PARAMETER")
    @ActivityCallback
    fun installPermissionReturned(invoke: Invoke, result: ActivityResult) {
        if (!canInstallPackages()) {
            invoke.reject("installing apps from this source was not allowed", INSTALL_PERMISSION_DENIED)
            return
        }
        launchInstaller(invoke, invoke.parseArgs(PathArgs::class.java).path)
    }

    /** Before Android 8 the permission is part of the install screen itself. */
    private fun canInstallPackages(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.O || activity.packageManager.canRequestPackageInstalls()

    private fun launchInstaller(invoke: Invoke, path: String) {
        val file = File(path)
        if (!file.isFile) {
            invoke.reject("the downloaded update is missing")
            return
        }
        try {
            val intent = Intent(Intent.ACTION_VIEW)
                .setDataAndType(shareableUri(file), "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            invoke.resolve()
        } catch (ex: Exception) {
            invoke.reject(ex.message ?: "the installer could not be opened")
        }
    }

    @Command
    fun pickMediaFiles(invoke: Invoke) {
        val args = invoke.parseArgs(PickArgs::class.java)
        val types = if (args.images) arrayOf("video/*", "audio/*", "image/*") else arrayOf("video/*", "audio/*")
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType("*/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, types)
            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        startActivityForResult(invoke, intent, "mediaFilesPicked")
    }

    @ActivityCallback
    fun mediaFilesPicked(invoke: Invoke, result: ActivityResult) {
        val data = result.data
        if (result.resultCode != Activity.RESULT_OK || data == null) {
            invoke.resolve(pathsResult(emptyList()))
            return
        }

        val uris = mutableListOf<Uri>()
        val clips = data.clipData
        if (clips != null) {
            for (index in 0 until clips.itemCount) uris.add(clips.getItemAt(index).uri)
        } else {
            data.data?.let { uris.add(it) }
        }

        // A video can be gigabytes; copying it must not hold the UI thread.
        Thread {
            try {
                val dir = importsDir()
                invoke.resolve(pathsResult(uris.mapNotNull { copyIntoCache(it, dir) }))
            } catch (ex: Exception) {
                invoke.reject(ex.message ?: "the chosen files could not be read")
            }
        }.start()
    }

    private fun pathsResult(paths: List<String>): JSObject {
        val result = JSObject()
        result.put("paths", JSArray.from(paths.toTypedArray()))
        return result
    }

    /**
     * FFmpeg needs a real path, and a picked document is only a content URI.
     * Copies older than a day are from conversions long finished.
     */
    private fun importsDir(): File {
        val dir = File(activity.cacheDir, "imports")
        dir.mkdirs()
        val cutoff = System.currentTimeMillis() - 24L * 60 * 60 * 1000
        dir.listFiles()?.filter { it.lastModified() < cutoff }?.forEach { it.delete() }
        return dir
    }

    private fun copyIntoCache(uri: Uri, dir: File): String? {
        val resolver = activity.contentResolver
        var name = "media"
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst() && !cursor.isNull(0)) name = cursor.getString(0)
        }
        name = name.replace('/', '_').replace('\u0000', '_').ifBlank { "media" }

        var target = File(dir, name)
        var attempt = 2
        while (target.exists()) {
            val stem = name.substringBeforeLast('.', name)
            val ext = name.substringAfterLast('.', "")
            target = File(dir, if (ext.isEmpty()) "$stem ($attempt)" else "$stem ($attempt).$ext")
            attempt++
        }

        val input = resolver.openInputStream(uri) ?: return null
        input.use { source -> target.outputStream().use { source.copyTo(it) } }
        return target.absolutePath
    }

    companion object {
        private const val REQUEST_STORAGE = 7301
        private const val REQUEST_NOTIFICATIONS = 7302

        /** Matched by `android.rs`, which reports it as a permission error. */
        private const val INSTALL_PERMISSION_DENIED = "INSTALL_PERMISSION_DENIED"

        /** Matched by `android.rs`, which reports it as a file that is gone. */
        private const val FILE_MISSING = "FILE_MISSING"
    }
}
