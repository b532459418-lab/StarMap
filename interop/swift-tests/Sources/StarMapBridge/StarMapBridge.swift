import Foundation
import CStarMapBridge

public final class StarMapBridge {
    public static func bridgeVersion() -> UInt32 {
        starmap_bridge_version()
    }

    private static func consume(_ ptr: UnsafeMutablePointer<CChar>?) -> String {
        guard let ptr else { return "{\"ok\":false}" }
        defer { starmap_string_free(ptr) }
        return String(cString: ptr)
    }

    public static func openLibrary(reqJson: String) -> String {
        reqJson.withCString { cstr in
            consume(starmap_open_library(cstr))
        }
    }

    public static func invoke(handle: UInt64, cmdJson: String) -> String {
        cmdJson.withCString { cstr in
            consume(starmap_invoke(handle, cstr))
        }
    }

    public static func closeLibrary(handle: UInt64) -> String {
        consume(starmap_close_library(handle))
    }
}
