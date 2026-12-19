package app.starmap.android

import android.app.Activity
import android.content.Intent
import android.util.Base64
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import org.json.JSONObject
import java.io.OutputStream
import java.util.concurrent.ExecutorService

/** Only an explicit system picker result can supply a destination. Never accept paths or URIs from JS. */
internal class DocumentExport(
    private val activity: ComponentActivity,
    private val disk: ExecutorService,
) {
    private data class Request(val id: String, val size: Long, val reply: (String) -> Unit)
    private data class Writer(val id: String, val size: Long, val stream: OutputStream, var written: Long = 0)
    private var choosing: Request? = null // Main thread
    private var writer: Writer? = null // Serial disk executor only

    private fun respond(reply: (String) -> Unit, ok: Boolean, data: Any = false) {
        val result = JSONObject().put("ok", ok).put("data", data).toString()
        activity.runOnUiThread {
            if (!activity.isDestroyed && !activity.isFinishing) reply(result)
        }
    }

    private fun closeWriter() {
        val current = writer
        writer = null
        current?.stream?.close()
    }

    private val picker = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val request = choosing ?: return@registerForActivityResult
        choosing = null
        val uri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || uri == null) {
            respond(request.reply, true) // Cancelled, no bytes requested.
        } else {
            disk.execute {
                val opened = runCatching {
                    check(uri.scheme == "content" && writer == null)
                    val stream = checkNotNull(activity.contentResolver.openOutputStream(uri, "w"))
                    writer = Writer(request.id, request.size, stream)
                }.isSuccess
                respond(request.reply, opened, opened)
            }
        }
    }

    fun handle(msg: JSONObject, reply: (String) -> Unit) {
        val id = msg.optString("id")
        val action = msg.optString("action")
        if (id.isEmpty() || id.length > 80 || disk.isShutdown) return respond(reply, false)
        if (action == "open") {
            val size = msg.optLong("size", -1)
            if (choosing != null || size <= 0) return respond(reply, false)
            val name = msg.optString("name").replace(Regex("""[/\\\p{Cc}]"""), "_")
                .trim().trim('.').take(160).ifBlank { "StarMap" }
            val mime = msg.optString("mime").takeIf { it.matches(Regex("""(image|video)/[a-zA-Z0-9.+-]+""")) }
            choosing = Request(id, size, reply)
            try {
                picker.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = mime ?: "application/octet-stream"
                    putExtra(Intent.EXTRA_TITLE, name)
                })
            } catch (_: Exception) {
                choosing = null
                respond(reply, false)
            }
            return
        }
        disk.execute {
            val current = writer
            if (current == null || current.id != id) {
                respond(reply, false)
                return@execute
            }
            val success = runCatching {
                when (action) {
                    "write" -> {
                        check(msg.getLong("offset") == current.written)
                        val encoded = msg.getString("bytes")
                        require(encoded.length in 1..262144)
                        val bytes = Base64.decode(encoded, Base64.NO_WRAP)
                        require(bytes.isNotEmpty() && bytes.size <= current.size - current.written)
                        current.stream.write(bytes)
                        current.written += bytes.size
                    }
                    "finish" -> {
                        check(current.written == current.size)
                        closeWriter()
                    }
                    "abort" -> closeWriter()
                    else -> error("Unknown operation")
                }
            }.onFailure { runCatching { closeWriter() } }.isSuccess
            respond(reply, success, success)
        }
    }

    fun reset() {
        choosing = null
        if (!disk.isShutdown) disk.execute { runCatching { closeWriter() } }
    }
}
