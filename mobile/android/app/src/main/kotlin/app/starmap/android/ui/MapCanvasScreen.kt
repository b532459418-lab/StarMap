package app.starmap.android.ui

import android.annotation.SuppressLint
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.viewinterop.AndroidView
import org.json.JSONObject
import java.io.IOException

private const val MAP_HOST_VIRTUAL_HOST = "starmap.local"
private const val MAP_HOST_ASSET_URL = "https://$MAP_HOST_VIRTUAL_HOST/starmap-map-host.html"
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
    val hydratedStateJson: String? = null,
    val pendingPhotoScript: String? = null,
    val sceneJson: String? = null,
    val projection: String = "globe3d",
    val featureCount: Int = 0,
    val paritySha256: String = "--",
    val pickedFeature: PickedFeatureUi? = null,
    val lastActionBanner: String? = null,
)

private class StarMapAndroidJsBridge(
    private val mainHandler: Handler,
    private val onMessageOnMainThread: (String) -> Unit,
) {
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
    modifier: Modifier = Modifier,
) {
    val latestHydratedJson by rememberUpdatedState(uiState.hydratedStateJson)
    val latestOnHostReady by rememberUpdatedState(onHostReady)
    val latestOnAppMessage by rememberUpdatedState(onAppMessage)

    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var hostReady by remember { mutableStateOf(false) }
    var lastPushedHydratedJson by remember { mutableStateOf<String?>(null) }

    fun pushHydratedToWebView(view: WebView?, json: String?) {
        if (view == null || json.isNullOrBlank()) return
        lastPushedHydratedJson = json
        val script = "window.StarMapApp && window.StarMapApp.hydrateState(${JSONObject.quote(json)})"
        view.evaluateJavascript(script, null)
    }

    LaunchedEffect(uiState.hydratedStateJson, hostReady) {
        val json = uiState.hydratedStateJson
        if (hostReady && !json.isNullOrBlank() && json != lastPushedHydratedJson) {
            pushHydratedToWebView(webViewRef, json)
        }
    }

    LaunchedEffect(uiState.pendingPhotoScript, hostReady) {
        val script = uiState.pendingPhotoScript
        if (hostReady && !script.isNullOrBlank()) {
            webViewRef?.evaluateJavascript(script, null)
        }
    }

    DisposableEffect(webViewRef) {
        onDispose {
            webViewRef?.let { wv ->
                wv.removeJavascriptInterface("StarMapAndroidBridge")
                wv.stopLoading()
                wv.destroy()
            }
            webViewRef = null
            hostReady = false
        }
    }

    Box(
        modifier = modifier
            .fillMaxSize()
            .background(Color(0xFF030816))
            .systemBarsPadding(),
    ) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { context ->
                val mainHandler = Handler(Looper.getMainLooper())
                WebView(context).apply {
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    )
                    setBackgroundColor(android.graphics.Color.parseColor("#030816"))
                    settings.javaScriptEnabled = true
                    settings.domStorageEnabled = true
                    @Suppress("DEPRECATION")
                    settings.databaseEnabled = true
                    settings.allowFileAccess = true
                    settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
                    settings.useWideViewPort = true
                    settings.loadWithOverviewMode = true

                    webViewClient = object : WebViewClient() {
                        override fun shouldInterceptRequest(
                            view: WebView,
                            request: WebResourceRequest,
                        ): WebResourceResponse? {
                            val uri = request.url ?: return null
                            if (!uri.host.equals(MAP_HOST_VIRTUAL_HOST, ignoreCase = true)) {
                                return super.shouldInterceptRequest(view, request)
                            }
                            val rawPath = uri.path.orEmpty().trimStart('/')
                            val assetPath = rawPath.ifEmpty { "starmap-map-host.html" }
                            if (assetPath.contains("..")) {
                                return null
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
                                null
                            }
                        }

                        override fun onPageFinished(view: WebView?, url: String?) {
                            super.onPageFinished(view, url)
                            pushHydratedToWebView(view, latestHydratedJson)
                        }
                    }

                    addJavascriptInterface(
                        StarMapAndroidJsBridge(mainHandler) { rawPayload ->
                            runCatching {
                                val msg = JSONObject(rawPayload)
                                if (msg.optString("type") == "ready") {
                                    hostReady = true
                                    val vp = parseViewport(msg.optJSONObject("viewport"))
                                    latestOnHostReady(vp)
                                    pushHydratedToWebView(this, latestHydratedJson)
                                } else {
                                    latestOnAppMessage(msg)
                                }
                            }.onFailure { err ->
                                Log.w(MAP_CANVAS_TAG, "Failed to handle WebView message: $rawPayload", err)
                            }
                        },
                        "StarMapAndroidBridge",
                    )

                    webViewRef = this
                    loadUrl(MAP_HOST_ASSET_URL)
                }
            },
        )
    }
}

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
