#ifndef STARMAP_BRIDGE_H
#define STARMAP_BRIDGE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/** Returns the bridge contract version supported by this compiled binary. */
uint32_t starmap_bridge_version(void);

/** Frees any UTF-8 JSON string returned by starmap_* functions. */
void starmap_string_free(char *ptr);

/** Opens a library session after verifying hostBridgeVersion. Returns heap UTF-8 JSON. */
char *starmap_open_library(const char *req_json);

/** Invokes a narrow use-case command against an open library handle. Returns heap UTF-8 JSON. */
char *starmap_invoke(uint64_t handle, const char *cmd_json);

/** Closes and releases a library handle. Subsequent invokes return LIBRARY_CLOSED. */
char *starmap_close_library(uint64_t handle);

#ifdef __cplusplus
}
#endif

#endif /* STARMAP_BRIDGE_H */
