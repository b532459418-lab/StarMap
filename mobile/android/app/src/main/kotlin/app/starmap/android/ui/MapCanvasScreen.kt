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
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ElevatedCard
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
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
    onViewportChanged: (MapViewportState) -> Unit,
    onProjectionChanged: (String, MapViewportState) -> Unit,
    onPickAt: (lat: Double, lon: Double, toleranceDeg: Double) -> Unit,
    onPlaceCoordinate: (lat: Double, lon: Double) -> Unit,
    onRecordObservationForPicked: (PickedFeatureUi) -> Unit,
    onClearSelection: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val latestSceneJson by rememberUpdatedState(uiState.sceneJson)
    val latestOnHostReady by rememberUpdatedState(onHostReady)
    val latestOnViewportChanged by rememberUpdatedState(onViewportChanged)
    val latestOnProjectionChanged by rememberUpdatedState(onProjectionChanged)
    val latestOnPickAt by rememberUpdatedState(onPickAt)
    val latestOnPlaceCoordinate by rememberUpdatedState(onPlaceCoordinate)

    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var hostReady by remember { mutableStateOf(false) }
    var lastPushedSceneJson by remember { mutableStateOf<String?>(null) }

    fun pushSceneToWebView(view: WebView?, json: String?) {
        if (view == null || json.isNullOrBlank()) return
        lastPushedSceneJson = json
        val script = "window.StarMapCanvas && window.StarMapCanvas.setScene(${JSONObject.quote(json)})"
        view.evaluateJavascript(script, null)
    }

    LaunchedEffect(uiState.sceneJson, hostReady) {
        val json = uiState.sceneJson
        if (hostReady && !json.isNullOrBlank() && json != lastPushedSceneJson) {
            pushSceneToWebView(webViewRef, json)
        }
    }

    LaunchedEffect(uiState.pickedFeature?.entryId, hostReady) {
        if (hostReady) {
            val selectedArg = uiState.pickedFeature?.entryId?.let { JSONObject.quote(it) } ?: "null"
            webViewRef?.evaluateJavascript(
                "window.StarMapCanvas && window.StarMapCanvas.setSelected($selectedArg)",
                null,
            )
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

    Box(modifier = modifier.fillMaxSize()) {
        AndroidView(
            modifier = Modifier.fillMaxSize(),
            factory = { context ->
                val mainHandler = Handler(Looper.getMainLooper())
                WebView(context).apply {
                    layoutParams = ViewGroup.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    )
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
                            pushSceneToWebView(view, latestSceneJson)
                        }
                    }

                    addJavascriptInterface(
                        StarMapAndroidJsBridge(mainHandler) { rawPayload ->
                            runCatching {
                                val msg = JSONObject(rawPayload)
                                when (msg.optString("type")) {
                                    "ready" -> {
                                        hostReady = true
                                        val vp = parseViewport(msg.optJSONObject("viewport"))
                                        latestOnHostReady(vp)
                                        pushSceneToWebView(this, latestSceneJson)
                                    }

                                    "viewport_changed" -> {
                                        val vp = parseViewport(msg.optJSONObject("viewport"))
                                        latestOnViewportChanged(vp)
                                    }

                                    "projection_changed" -> {
                                        val proj = msg.optString("projection", "globe3d")
                                        val vp = parseViewport(msg.optJSONObject("viewport"), fallbackProjection = proj)
                                        latestOnProjectionChanged(proj, vp)
                                    }

                                    "pick" -> {
                                        val lat = msg.optDouble("lat", Double.NaN)
                                        val lon = msg.optDouble("lon", Double.NaN)
                                        val tol = msg.optDouble("toleranceDeg", 0.5)
                                        if (!lat.isNaN() && !lon.isNaN()) {
                                            latestOnPickAt(lat, lon, tol)
                                        }
                                    }

                                    "place_coordinate" -> {
                                        val lat = msg.optDouble("lat", Double.NaN)
                                        val lon = msg.optDouble("lon", Double.NaN)
                                        if (!lat.isNaN() && !lon.isNaN()) {
                                            latestOnPlaceCoordinate(lat, lon)
                                        }
                                    }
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

        if (uiState.pickedFeature != null) {
            PickedFeatureBottomCard(
                picked = uiState.pickedFeature,
                onRecordObservation = { onRecordObservationForPicked(uiState.pickedFeature) },
                onClearSelection = onClearSelection,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 12.dp),
            )
        } else if (!uiState.lastActionBanner.isNullOrBlank()) {
            Surface(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(start = 12.dp, end = 12.dp, bottom = 58.dp),
                shape = MaterialTheme.shapes.small,
                tonalElevation = 4.dp,
                color = MaterialTheme.colorScheme.secondaryContainer,
                contentColor = MaterialTheme.colorScheme.onSecondaryContainer,
            ) {
                Text(
                    text = uiState.lastActionBanner,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    style = MaterialTheme.typography.labelMedium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun PickedFeatureBottomCard(
    picked: PickedFeatureUi,
    onRecordObservation: () -> Unit,
    onClearSelection: () -> Unit,
    modifier: Modifier = Modifier,
) {
    ElevatedCard(
        modifier = modifier,
        colors = CardDefaults.elevatedCardColors(
            containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
        ),
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = picked.label,
                style = MaterialTheme.typography.titleMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = "entryId: ${picked.entryId} • layer: ${picked.layerId}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = "paritySha256: ${picked.paritySha256.take(16)} • mutatedStore=${picked.mutatedStore}",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.primary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Button(
                    onClick = onRecordObservation,
                    modifier = Modifier.weight(1f),
                ) {
                    Text(text = "记录新观察")
                }
                OutlinedButton(
                    onClick = onClearSelection,
                ) {
                    Text(text = "清除选中")
                }
            }
        }
    }
}

private fun mimeTypeForAssetPath(assetPath: String): String {
    val cleanPath = assetPath.substringBefore('?').substringBefore('#').lowercase()
    return when {
        cleanPath.endsWith(".html") || cleanPath.endsWith(".htm") -> "text/html"
        cleanPath.endsWith(".js") || cleanPath.endsWith(".mjs") -> "application/javascript"
        cleanPath.endsWith(".css") -> "text/css"
        cleanPath.endsWith(".json") -> "application/json"
        cleanPath.endsWith(".png") -> "image/png"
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
