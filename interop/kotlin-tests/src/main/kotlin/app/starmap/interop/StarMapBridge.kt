package app.starmap.interop

import com.sun.jna.Library
import com.sun.jna.Native
import com.sun.jna.Pointer

interface StarMapNativeLib : Library {
    fun starmap_bridge_version(): Int
    fun starmap_string_free(ptr: Pointer?)
    fun starmap_open_library(reqJson: String): Pointer
    fun starmap_invoke(handle: Long, cmdJson: String): Pointer
    fun starmap_close_library(handle: Long): Pointer

    companion object {
        val INSTANCE: StarMapNativeLib by lazy {
            Native.load("starmap_bridge", StarMapNativeLib::class.java)
        }
    }
}

class StarMapBridge(private val lib: StarMapNativeLib = StarMapNativeLib.INSTANCE) {
    fun bridgeVersion(): Int = lib.starmap_bridge_version()

    private fun consume(ptr: Pointer): String {
        return try {
            ptr.getString(0, "UTF-8")
        } finally {
            lib.starmap_string_free(ptr)
        }
    }

    fun openLibrary(reqJson: String): String = consume(lib.starmap_open_library(reqJson))
    fun invoke(handle: Long, cmdJson: String): String = consume(lib.starmap_invoke(handle, cmdJson))
    fun closeLibrary(handle: Long): String = consume(lib.starmap_close_library(handle))
}
