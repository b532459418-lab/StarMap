package app.starmap.android.work

import android.content.Context
import android.net.Uri
import android.os.SystemClock
import androidx.work.CoroutineWorker
import androidx.work.Data
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import app.starmap.mobile.OfflineCaptureController
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.Executors
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

// Only the app's own bulk reads are paced. Never delay the SQLite writer.
internal object AttachmentPacing {
    @Volatile private var interactiveUntil = 0L

    fun noteInteraction() {
        interactiveUntil = SystemClock.uptimeMillis() + 750
    }

    suspend fun yieldIfBusy() {
        if (SystemClock.uptimeMillis() < interactiveUntil) delay(16)
    }
}

/**
 * WorkManager background worker skeleton for offline attachment metadata & thumbnail preparation
 * (v1.5 MOB1 / S2).
 *
 * Responsibilities:
 * - Resolves the controlled Photo Picker `content://` handle in app-private space without ever
 *   passing raw image bytes across `starmap_bridge` (§4.1).
 * - Computes a streaming SHA-256 digest and prepares an app-private thumbnail destination path so
 *   later gallery rendering stays fast and offline-safe.
 * - Enqueued via [enqueueUnique] with [ExistingWorkPolicy.KEEP] keyed on `entryId` + `attachmentId`
 *   so Android process kills or Doze restarts remain idempotent (S2).
 */
class OfflineCaptureWorker(
    appContext: Context,
    params: WorkerParameters,
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val entryId = inputData.getString(KEY_ENTRY_ID)?.takeIf { it.isNotBlank() }
            ?: return Result.failure()
        val attachmentId = inputData.getString(KEY_ATTACHMENT_ID)?.takeIf { it.isNotBlank() }
            ?: return Result.failure()
        val handleUriRaw = inputData.getString(KEY_HANDLE_URI)?.takeIf { it.isNotBlank() }
            ?: return Result.failure()
        val mimeType = inputData.getString(KEY_MIME_TYPE) ?: "image/jpeg"

        // Enforce §4.1: never accept inline data: URIs.
        if (handleUriRaw.trim().startsWith("data:", ignoreCase = true)) {
            return Result.failure()
        }

        val uri = Uri.parse(handleUriRaw)
        val (byteSize, sha256) = readMetadata(applicationContext, uri)

        val thumbDir = File(applicationContext.cacheDir, "starmap_thumbnails").apply { mkdirs() }
        val thumbnailTarget = File(thumbDir, "$attachmentId.thumb.meta")
        // Skeleton metadata marker; full BitmapRegionDecoder/ImageDecoder resize plugs in during APK wiring.
        thumbnailTarget.writeText(
            "entryId=$entryId\nattachmentId=$attachmentId\nmimeType=$mimeType\nbyteSize=$byteSize\nsha256=$sha256\n",
        )

        return Result.success(
            workDataOf(
                KEY_ENTRY_ID to entryId,
                KEY_ATTACHMENT_ID to attachmentId,
                KEY_ATTACHMENT_STATE to OfflineCaptureController.ATTACHMENT_STATE_LOCAL_REGISTERED,
                KEY_BYTE_SIZE to byteSize,
                KEY_SHA256 to sha256,
                KEY_THUMBNAIL_CACHE_PATH to thumbnailTarget.absolutePath,
            ),
        )
    }

    companion object {
        // WorkManager may start several attachments together. Keep blocking
        // provider reads and hashing off the shared coroutine and UI pools.
        private val mediaReader = Executors.newSingleThreadExecutor { task ->
            Thread({
                android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_BACKGROUND)
                task.run()
            }, "StarMap attachments")
        }.asCoroutineDispatcher()

        // Hold one permit across suspension so a queue of pending photos
        // cannot fill the gap left for interactive work or open extra streams.
        private val mediaSlot = Mutex()

        internal suspend fun readMetadata(context: Context, uri: Uri): Pair<Long, String> =
            mediaSlot.withLock {
                withContext(mediaReader) { hashStream(context, uri) }
            }

        private suspend fun hashStream(context: Context, uri: Uri): Pair<Long, String> {
            val digest = MessageDigest.getInstance("SHA-256")
            var totalBytes = 0L
            val input = checkNotNull(context.contentResolver.openInputStream(uri)) {
                "Attachment stream unavailable"
            }
            input.use { stream ->
                val buffer = ByteArray(64 * 1024)
                var slice = 0
                while (true) {
                    kotlin.coroutines.coroutineContext.ensureActive()
                    val read = stream.read(buffer)
                    if (read < 0) break
                    check(read > 0) { "Attachment read stalled" }
                    digest.update(buffer, 0, read)
                    totalBytes += read
                    slice += read
                    if (slice >= 1024 * 1024) {
                        slice = 0
                        AttachmentPacing.yieldIfBusy()
                    }
                }
            }
            val hex = digest.digest().joinToString("") { "%02x".format(it) }
            return totalBytes to hex
        }

        const val KEY_ENTRY_ID = "entry_id"
        const val KEY_ATTACHMENT_ID = "attachment_id"
        const val KEY_HANDLE_URI = "handle_uri"
        const val KEY_MIME_TYPE = "mime_type"
        const val KEY_ATTACHMENT_STATE = "attachment_state"
        const val KEY_BYTE_SIZE = "byte_size"
        const val KEY_SHA256 = "sha256"
        const val KEY_THUMBNAIL_CACHE_PATH = "thumbnail_cache_path"

        fun uniqueWorkName(entryId: String, attachmentId: String): String =
            "starmap-mob1-media-$entryId-$attachmentId"

        fun enqueueUnique(
            context: Context,
            entryId: String,
            attachmentId: String,
            handleUri: String,
            mimeType: String = "image/jpeg",
        ) {
            val data: Data = workDataOf(
                KEY_ENTRY_ID to entryId,
                KEY_ATTACHMENT_ID to attachmentId,
                KEY_HANDLE_URI to handleUri,
                KEY_MIME_TYPE to mimeType,
            )
            val request = OneTimeWorkRequestBuilder<OfflineCaptureWorker>()
                .setInputData(data)
                .build()

            WorkManager.getInstance(context).enqueueUniqueWork(
                uniqueWorkName(entryId, attachmentId),
                ExistingWorkPolicy.KEEP,
                request,
            )
        }
    }
}
