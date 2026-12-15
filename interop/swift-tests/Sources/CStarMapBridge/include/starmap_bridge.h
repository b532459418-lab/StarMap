#ifndef STARMAP_BRIDGE_H
#define STARMAP_BRIDGE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

uint32_t starmap_bridge_version(void);
void starmap_string_free(char *ptr);
char *starmap_open_library(const char *req_json);
char *starmap_invoke(uint64_t handle, const char *cmd_json);
char *starmap_close_library(uint64_t handle);

#ifdef __cplusplus
}
#endif

#endif
