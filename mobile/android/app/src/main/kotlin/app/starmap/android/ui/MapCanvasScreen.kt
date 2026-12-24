package app.starmap.android.ui

import android.annotation.SuppressLint
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import org.json.JSONObject
import app.starmap.android.work.AttachmentPacing
import java.io.ByteArrayInputStream
import java.io.IOException
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference

private const val MAP_HOST_VIRTUAL_HOST = "starmap.local"
private const val MAP_HOST_ASSET_URL = "https://$MAP_HOST_VIRTUAL_HOST/starmap-map-host.html"
private const val PICKER_PATH = "/picked-media/"
private data class PickerGrant(val token: String, val uri: android.net.Uri)

private const val MAP_CANVAS_TAG = "StarMapCanvas"

data class MapViewportState(
    val minLat: Double = -85.0,
    val maxLat: Double = 85.0,
    val minLon: Double = -180.0,
    val maxLon: Double = 180.0,
    val zoom: Double = 2.2,
    val projection: String = "globe3d",
)

data class PickedFeatureUi(
    val featureId: String,
    val entryId: String,
    val layerId: String,
    val label: String,
    val distanceDeg: Double,
    val paritySha256: String,
    val mutatedStore: Boolean,
)

data class MapCanvasUiState(
    val pendingPhotoScript: String? = null,
    val pendingPhotoScriptNonce: Long = 0L,
    val isLightTheme: Boolean = false,
    val sceneJson: String? = null,
    val projection: String = "globe3d",
    val featureCount: Int = 0,
    val paritySha256: String = "--",
    val pickedFeature: PickedFeatureUi? = null,
    val lastActionBanner: String? = null,
    val isMapPaused: Boolean = false,
)

// One channel per trusted page. Receive off the UI queue (which can be
// occupied by keyboard and layout work). Only touch the port on the UI
// thread when sending. No capability survives navigation or renderer replacement.
private class StorageChannel {
    private class Receipt(val id: String, val wire: String)
    private class Session(val port: WebMessagePort, val key: String, val submit: (String) -> Boolean) {
        // At most one small, completed edit. The port still delivers every
        // reply, including any displaced by the next write on this session.
        val latest = AtomicReference<Receipt?>(null)
        // Library looper only. At most one projection page is outstanding.
        var awaiting: ((String) -> Unit)? = null
        var timeout: Runnable? = null
    }
    private val current = AtomicReference<Session?>(null)

    fun reset() {
        current.getAndSet(null)?.port?.close()
    }

    // Called on the JavaScript bridge thread. Never wait for disk or UI.
    // Only this document has the key delivered over its private port.
    fun enqueueEdit(key: String, wire: String): Boolean {
        val session = current.get() ?: return false
        if (key != session.key || wire.length > 16384) return false
        return session.submit(wire)
    }

    // This synchronous bridge method only inspects memory. It never queues
    // work, reads SQLite, retries the write or waits for an in-flight edit.
    fun takeEditReceipt(key: String, id: String): String? {
        val session = current.get() ?: return null
        if (key != session.key) return null
        val receipt = session.latest.get() ?: return null
        if (receipt.id != id || !session.latest.compareAndSet(receipt, null)) return null
        return receipt.wire.takeIf { current.get() === session }
    }

    fun connect(
        sender: WebView, receiver: Handler, replies: Handler, workspace: (JSONObject) -> String,
        openTable: (JSONObject, (Int, (String) -> Unit) -> Unit, (JSONObject) -> Unit) -> Unit,
    ) {
        if (sender.url != MAP_HOST_ASSET_URL || current.get() != null) return
        val ports = sender.createWebMessageChannel()
        val local = ports[0]
        val key = UUID.randomUUID().toString()
        fun receive(wire: String, editOnly: Boolean) {
            val session = current.get()?.takeIf { it.port === local } ?: return
            if (!editOnly && wire.startsWith("starmap.rows.")) {
                session.awaiting?.invoke(wire)
                return
            }
            runCatching {
                val msg = JSONObject(wire)
                if (editOnly && (msg.has("page") || msg.optJSONObject("change") == null)) return
                val id = msg.getString("requestId")
                if (id.length !in 1..64 || '\n' in id) return
                if (!editOnly && msg.optString("type") == "native_table" && msg.optString("scope") == "local") {
                    replies.post {
                        if (current.get() !== session || sender.url != MAP_HOST_ASSET_URL) return@post
                        val pull: (Int, (String) -> Unit) -> Unit = { page, deliver ->
                            // Execute on the same serial looper as SQLite and decoding.
                            val key = "starmap.rows.$id.$page"
                            session.timeout?.let { receiver.removeCallbacks(it) }
                            val timeout = Runnable {
                                session.timeout = null
                                session.awaiting = null
                                deliver("!")
                            }
                            session.timeout = timeout
                            session.awaiting = { frame ->
                                if (frame.startsWith("$key\n")) {
                                    receiver.removeCallbacks(timeout)
                                    session.timeout = null
                                    session.awaiting = null
                                    deliver(frame.substring(key.length + 1))
                                }
                            }
                            receiver.postDelayed(timeout, 15_000)
                            replies.post {
                                if (current.get() === session) local.postMessage(WebMessage(key))
                            }
                        }
                        openTable(msg, pull) { result ->
                            receiver.post {
                                session.timeout?.let { receiver.removeCallbacks(it) }
                                session.timeout = null
                                session.awaiting = null
                            }
                            if (current.get() === session && sender.url == MAP_HOST_ASSET_URL) {
                                val response = JSONObject().put("ok", true).put("data", result)
                                local.postMessage(WebMessage("$id\n$response"))
                            }
                        }
                    }
                    return
                }
                if (msg.optString("type") != "workspace") return
                val result = workspace(msg)
                val message = "$id\n$result"
                if (editOnly && message.length <= 4096) session.latest.set(Receipt(id, message))
                replies.post {
                    if (current.get() === session && sender.url == MAP_HOST_ASSET_URL) {
                        local.postMessage(WebMessage(message))
                    }
                }
            }.onFailure { Log.w(MAP_CANVAS_TAG, "Workspace message unavailable") }
        }
        current.set(Session(local, key) { wire -> receiver.post { receive(wire, true) } })
        local.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
            override fun onMessage(port: WebMessagePort, message: WebMessage) {
                val wire = message.data ?: return
                if (wire == "starmap.search") {
                    if (current.get()?.port === local) AttachmentPacing.noteInteraction()
                } else receive(wire, false)
            }
        }, receiver)
        sender.postWebMessage(
            WebMessage("starmap.workspace.v1", arrayOf(ports[1])),
            Uri.parse("https://$MAP_HOST_VIRTUAL_HOST"),
        )
        local.postMessage(WebMessage("starmap.edit.$key"))
        local.postMessage(WebMessage("starmap.table.v2"))
    }
}

private class StarMapAndroidJsBridge(
    private val channel: StorageChannel,
    private val mainHandler: Handler,
    private val onMessageOnMainThread: (String) -> Unit,
) {
    @JavascriptInterface
    fun enqueueEdit(key: String, wire: String): Boolean = channel.enqueueEdit(key, wire)

    @JavascriptInterface
    fun takeEditReceipt(key: String, id: String): String? = channel.takeEditReceipt(key, id)

    @JavascriptInterface
    fun postMessage(payload: String) {
        mainHandler.post {
            onMessageOnMainThread(payload)
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun MapCanvasScreen(
    uiState: MapCanvasUiState,
    onHostReady: (MapViewportState) -> Unit,
    onAppMessage: (JSONObject) -> Unit,
    onRequest: (JSONObject, (String) -> Unit) -> Unit,
    workspaceHandler: Handler,
    replyHandler: Handler,
    onWorkspace: (JSONObject) -> String,
    onTable: (JSONObject, (Int, (String) -> Unit) -> Unit, (JSONObject) -> Unit) -> Unit,
    onPageClosed: () -> Unit,
    onChooseMedia: (android.webkit.ValueCallback<Array<android.net.Uri>>) -> Unit,
    onPhotoScriptConsumed: () -> Unit = {},
    modifier: Modifier = Modifier,
) {
    val latestOnPageClosed by rememberUpdatedState(onPageClosed)
    val latestOnRequest by rememberUpdatedState(onRequest)
    val latestOnHostReady by rememberUpdatedState(onHostReady)
    val latestOnAppMessage by rememberUpdatedState(onAppMessage)
    val latestOnPhotoScriptConsumed by rememberUpdatedState(onPhotoScriptConsumed)

    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var hostReady by remember { mutableStateOf(false) }
    var lastConsumedScriptNonce by remember { mutableStateOf(0L) }
    var webViewErrorMessage by remember { mutableStateOf<String?>(null) }
    var webViewRetryNonce by remember { mutableStateOf(0) }

    val bgComposeColor = if (uiState.isLightTheme) Color(0xFFF5F6F8) else Color(0xFF030816)
    val bgAndroidColor = if (uiState.isLightTheme) {
        android.graphics.Color.parseColor("#F5F6F8")
    } else {
        android.graphics.Color.parseColor("#030816")
    }
    val fgTitleColor = if (uiState.isLightTheme) Color(0xFF0F172A) else Color(0xFFF8FAFC)
    val fgBodyColor = if (uiState.isLightTheme) Color(0xFF475569) else Color(0xFF94A3B8)

    LaunchedEffect(uiState.isMapPaused, webViewRef) {
        val wv = webViewRef ?: return@LaunchedEffect
        if (uiState.isMapPaused) {
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_WAIVED, true)
            }
            wv.onPause()
            wv.pauseTimers()
            wv.visibility = android.view.View.GONE
        } else {
            wv.visibility = android.view.View.VISIBLE
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
                wv.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
            }
            wv.resumeTimers()
            wv.onResume()
        }
    }

    LaunchedEffect(uiState.pendingPhotoScriptNonce, uiState.pendingPhotoScript, hostReady) {
        val script = uiState.pendingPhotoScript
        val nonce = uiState.pendingPhotoScriptNonce
        if (hostReady && !script.isNullOrBlank() && nonce != lastConsumedScriptNonce) {
            lastConsumedScriptNonce = nonce
            webViewRef?.evaluateJavascript(script, null)
            latestOnPhotoScriptConsumed()
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(bgComposeColor)
            .systemBarsPadding(),
    ) {
        if (webViewErrorMessage == null) {
            key(webViewRetryNonce) {
                val channel = remember { StorageChannel() }
                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { context ->
                        val mainHandler = Handler(Looper.getMainLooper())
                        // Bind one fallback read to the last system picker result and this page only.
                        val grant = AtomicReference<PickerGrant?>(null)
                        WebView(context).apply {
                            layoutParams = ViewGroup.LayoutParams(
                                ViewGroup.LayoutParams.MATCH_PARENT,
                                ViewGroup.LayoutParams.MATCH_PARENT,
                            )
                            setBackgroundColor(bgAndroidColor)
                            settings.javaScriptEnabled = true
                            settings.domStorageEnabled = true
                            @Suppress("DEPRECATION")
                            settings.databaseEnabled = true
                            settings.allowFileAccess = false
                            settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                            settings.useWideViewPort = true
                            settings.loadWithOverviewMode = true

                            webChromeClient = object : android.webkit.WebChromeClient() {
                                override fun onShowFileChooser(
                                    view: WebView, callback: android.webkit.ValueCallback<Array<android.net.Uri>>,
                                    params: FileChooserParams,
                                ): Boolean {
                                    if (view.url != MAP_HOST_ASSET_URL) return false
                                    grant.set(null)
                                    onChooseMedia(android.webkit.ValueCallback { results ->
                                        val uri = results?.singleOrNull()
                                        if (uri == null || uri.scheme != "content" || view.url != MAP_HOST_ASSET_URL) {
                                            callback.onReceiveValue(null)
                                        } else {
                                            val ticket = PickerGrant(UUID.randomUUID().toString(), uri)
                                            grant.set(ticket)
                                            view.evaluateJavascript(
                                                "document.getElementById('photo-file-input').dataset.pickerToken='${ticket.token}';",
                                            ) {
                                                callback.onReceiveValue(if (grant.get() === ticket) results else null)
                                            }
                                        }
                                    })
                                    return true
                                }
                            }
                            webViewClient = object : WebViewClient() {
                                override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                                    grant.set(null)
                                    channel.reset()
                                    if (webViewRef === view) latestOnPageClosed()
                                }

                                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                                    request.url.toString() != MAP_HOST_ASSET_URL
                                override fun shouldInterceptRequest(
                                    view: WebView,
                                    request: WebResourceRequest,
                                ): WebResourceResponse? {
                                    val uri = request.url ?: return null
                                    if (!uri.host.equals(MAP_HOST_VIRTUAL_HOST, ignoreCase = true)) {
                                        return super.shouldInterceptRequest(view, request)
                                    }
                                    if (uri.path.orEmpty().startsWith(PICKER_PATH)) {
                                        val ticket = grant.get() ?: return notFoundResponse()
                                        val url = "https://$MAP_HOST_VIRTUAL_HOST$PICKER_PATH${ticket.token}"
                                        if (request.isForMainFrame || request.method != "GET" ||
                                            uri.toString() != url || !grant.compareAndSet(ticket, null)
                                        ) return notFoundResponse()
                                        // WebView invokes interception off the UI thread. Never accept a URI from JS.
                                        val stream = runCatching {
                                            context.contentResolver.openInputStream(ticket.uri)
                                        }.getOrNull() ?: return notFoundResponse()
                                        return WebResourceResponse(
                                            "application/octet-stream", null, 200, "OK",
                                            mapOf("Cache-Control" to "no-store", "X-Content-Type-Options" to "nosniff"),
                                            stream,
                                        )
                                    }
                                    val rawPath = uri.path.orEmpty().trimStart('/')
                                    val assetPath = rawPath.ifEmpty { "starmap-map-host.html" }
                                    if (assetPath.contains("..")) {
                                        return notFoundResponse()
                                    }
                                    return try {
                                        val stream = context.assets.open(assetPath)
                                        val mimeType = mimeTypeForAssetPath(assetPath)
                                        WebResourceResponse(
                                            mimeType,
                                            "UTF-8",
                                            200,
                                            "OK",
                                            mapOf("Access-Control-Allow-Origin" to "*"),
                                            stream,
                                        )
                                    } catch (_: IOException) {
                                        notFoundResponse()
                                    }
                                }

                                override fun onReceivedError(
                                    view: WebView?,
                                    request: WebResourceRequest?,
                                    error: WebResourceError?,
                                ) {
                                    super.onReceivedError(view, request, error)
                                    if (request?.isForMainFrame == true) {
                                        val desc = error?.description?.toString()?.ifBlank { null }
                                            ?: "地图画布加载失败"
                                        Log.w(MAP_CANVAS_TAG, "WebView main-frame error: $desc")
                                        hostReady = false
                                        webViewErrorMessage = "地图画布加载异常：$desc"
                                    }
                                }

                                override fun onRenderProcessGone(
                                    view: WebView?,
                                    detail: RenderProcessGoneDetail?,
                                ): Boolean {
                                    Log.w(
                                        MAP_CANVAS_TAG,
                                        "WebView render process gone (didCrash=${detail?.didCrash()})",
                                    )
                                    channel.reset()
                                    hostReady = false
                                    if (webViewRef === view) webViewRef = null
                                    webViewErrorMessage = "地图渲染进程意外中断，点击下方按钮即可重新加载"
                                    return true
                                }
                            }

                            addJavascriptInterface(
                                StarMapAndroidJsBridge(channel, mainHandler) { rawPayload ->
                                    runCatching {
                                        val msg = JSONObject(rawPayload)
                                        if (msg.optString("type") == "ready") {
                                            hostReady = true
                                            val vp = parseViewport(msg.optJSONObject("viewport"))
                                            latestOnHostReady(vp)
                                            if (webViewRef === this) {
                                                // The original bridge also serves older clients and the first page.
                                                runCatching { channel.connect(this, workspaceHandler, replyHandler, onWorkspace, onTable) }
                                                    .onFailure { channel.reset() }
                                            }
                                        } else if (msg.optString("type") in listOf("workspace", "document")) {
                                            val sender = this
                                            val id = msg.getString("requestId")
                                            if (webViewRef === sender && sender.url == MAP_HOST_ASSET_URL) latestOnRequest(msg) { result ->
                                                if (webViewRef === sender && sender.url == MAP_HOST_ASSET_URL) {
                                                    // Never quote the database into JavaScript source on the UI thread.
                                                    sender.postWebMessage(
                                                        WebMessage("$id\n$result"),
                                                        Uri.parse("https://$MAP_HOST_VIRTUAL_HOST"),
                                                    )
                                                }
                                            }
                                        } else {
                                            latestOnAppMessage(msg)
                                        }
                                    }.onFailure { err ->
                                        Log.w(MAP_CANVAS_TAG, "Failed to handle WebView message", err)
                                    }
                                },
                                "StarMapAndroidBridge",
                            )

                            webViewRef = this
                            loadUrl(MAP_HOST_ASSET_URL)
                        }
                    },
                    // The factory publishes the WebView during composition. A disposable
                    // effect keyed on that mutable reference can destroy the live page
                    // during its first recomposition. Release only the outgoing view.
                    onReset = null,
                    onRelease = { webView ->
                        channel.reset()
                        if (webViewRef === webView) {
                            latestOnPageClosed()
                            webViewRef = null
                            hostReady = false
                        }
                        (webView.parent as? ViewGroup)?.removeView(webView)
                        webView.removeJavascriptInterface("StarMapAndroidBridge")
                        webView.destroy()
                    },
                    update = { webView ->
                        webView.setBackgroundColor(bgAndroidColor)
                    },
                )
            }
        } else {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .background(bgComposeColor)
                    .padding(horizontal = 32.dp),
                verticalArrangement = Arrangement.Center,
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    text = "地图画布暂不可用",
                    color = fgTitleColor,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.SemiBold,
                    textAlign = TextAlign.Center,
                )
                Spacer(modifier = Modifier.height(10.dp))
                Text(
                    text = webViewErrorMessage ?: "请重新加载地图画布",
                    color = fgBodyColor,
                    fontSize = 13.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(modifier = Modifier.height(18.dp))
                Button(
                    onClick = {
                        hostReady = false
                        webViewErrorMessage = null
                        webViewRetryNonce += 1
                    },
                ) {
                    Text(text = "重新加载")
                }
            }
        }
    }
}

private fun notFoundResponse(): WebResourceResponse = WebResourceResponse(
    "text/plain",
    "utf-8",
    404,
    "Not Found",
    emptyMap(),
    ByteArrayInputStream("Not Found".toByteArray(Charsets.UTF_8)),
)

private fun mimeTypeForAssetPath(assetPath: String): String {
    val cleanPath = assetPath.substringBefore('?').substringBefore('#').lowercase()
    return when {
        cleanPath.endsWith(".html") || cleanPath.endsWith(".htm") -> "text/html"
        cleanPath.endsWith(".js") || cleanPath.endsWith(".mjs") -> "application/javascript"
        cleanPath.endsWith(".css") -> "text/css"
        cleanPath.endsWith(".json") || cleanPath.endsWith(".geojson") -> "application/json"
        cleanPath.endsWith(".svg") -> "image/svg+xml"
        cleanPath.endsWith(".png") -> "image/png"
        cleanPath.endsWith(".wasm") -> "application/wasm"
        else -> "application/octet-stream"
    }
}

private fun parseViewport(
    obj: JSONObject?,
    fallbackProjection: String = "globe3d",
): MapViewportState {
    if (obj == null) {
        return MapViewportState(projection = fallbackProjection)
    }
    return MapViewportState(
        minLat = obj.optDouble("minLat", -85.0),
        maxLat = obj.optDouble("maxLat", 85.0),
        minLon = obj.optDouble("minLon", -180.0),
        maxLon = obj.optDouble("maxLon", 180.0),
        zoom = obj.optDouble("zoom", 2.2),
        projection = obj.optString("projection", fallbackProjection),
    )
}
