/*
 * Platform definitions for building older ET: Legacy game code with
 * Emscripten (forced include, see scripts/emscripten-legacy-mod.cmake).
 * Same values as the EMSCRIPTEN block etjs adds to q_platform.h in its engine.
 */
#ifdef __EMSCRIPTEN__
#ifndef ETJS_EMSCRIPTEN_PLATFORM_H
#define ETJS_EMSCRIPTEN_PLATFORM_H
#define OS_STRING "emscripten"
#define ID_INLINE inline
#define PATH_SEP '/'
#define ARCH_STRING "wasm32"
#define Q3_LITTLE_ENDIAN
#define DLL_EXT ".so"
#define CPUSTRING "emscripten-wasm32"
#endif
#endif
