#!/usr/bin/env bash
# Build an older ET: Legacy version's client game code (cgame) for the etjs
# browser engine, so browser players can join servers on that version.
#
#   scripts/build-legacy-version.sh v2.83.2
#
# Fetches that release tag's source (shallow) into build/src/etlegacy-<tag>,
# builds cgame as a WebAssembly side module with the tag's own build files
# (plus scripts/emscripten-legacy-mod.cmake), and installs it as
# web/public/engine/legacy/legacy_<tag>/cgame.mp.wasm32.so. The version is
# added to web/public/engine/legacy/versions.json, which the page and the
# server list read.
set -Eeuo pipefail

TAG="${1:-}"
if [[ ! "$TAG" =~ ^v[0-9]+\.[0-9]+(\.[0-9]+)?$ ]]; then
  echo "usage: $0 <release tag, e.g. v2.83.2>" >&2
  exit 1
fi

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE_DIR="$ROOT/engine/etlegacy"
SRC_DIR="$ROOT/build/src/etlegacy-$TAG"
BUILD_DIR="$ROOT/build/wasm-legacy-$TAG"
DIST_DIR="${ETJS_DIST_DIR:-$ROOT/web/public/engine}"
NAME="legacy_$TAG"

if ! command -v emcc >/dev/null 2>&1; then
  if [[ -f "$HOME/emsdk/emsdk_env.sh" ]]; then
    # shellcheck disable=SC1091
    source "$HOME/emsdk/emsdk_env.sh" >/dev/null 2>&1
  else
    echo "emcc not found. Install the Emscripten SDK (https://emscripten.org)." >&2
    exit 1
  fi
fi

if [[ ! -d "$SRC_DIR" ]]; then
  # from upstream: our fork has no release tags
  git -C "$ENGINE_DIR" fetch --depth 1 https://github.com/etlegacy/etlegacy.git "refs/tags/$TAG:refs/tags/$TAG"
  mkdir -p "$(dirname "$SRC_DIR")"
  git -C "$ENGINE_DIR" worktree add --detach "$SRC_DIR" "$TAG"
fi

# the bundled libraries are a git submodule, empty in the tag checkout: use
# the ones of our engine checkout (cgame only needs cJSON from them)
if [[ -d "$SRC_DIR/libs" && ! -L "$SRC_DIR/libs" && -z "$(ls -A "$SRC_DIR/libs")" ]]; then
  rmdir "$SRC_DIR/libs"
  ln -s "$ENGINE_DIR/libs" "$SRC_DIR/libs"
fi

# WebAssembly needs one declaration to match: ui_script.c (built into cgame)
# declares trap_FS_Write as void, cgame defines it as int; a call through the
# wrong signature traps. etjs fixes the same line in its own engine tree.
sed -i.orig 's/^void trap_FS_Write(const void \*buffer, int len, fileHandle_t f);/int trap_FS_Write(const void *buffer, int len, fileHandle_t f);/' \
  "$SRC_DIR/src/ui/ui_local.h"

emcmake cmake -S "$SRC_DIR" -B "$BUILD_DIR" -G Ninja \
  -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_PROJECT_INCLUDE="$ROOT/scripts/emscripten-legacy-mod.cmake"
cmake --build "$BUILD_DIR" --parallel --target cgame

BUILT="$(find "$BUILD_DIR" -name 'cgame*.so' -newer "$ROOT/scripts/emscripten-legacy-mod.cmake" | head -n 1)"
if [[ -z "$BUILT" ]]; then
  BUILT="$(find "$BUILD_DIR" -name 'cgame*.so' | head -n 1)"
fi
if [[ -z "$BUILT" ]]; then
  echo "cgame module not found in $BUILD_DIR" >&2
  exit 1
fi

mkdir -p "$DIST_DIR/legacy/$NAME"
cp "$BUILT" "$DIST_DIR/legacy/$NAME/cgame.mp.wasm32.so"

node -e '
const fs = require("fs");
const [file, name] = process.argv.slice(1);
let data = { versions: [] };
try { data = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
data.versions = [...new Set([...(data.versions ?? []), name])].sort();
fs.writeFileSync(file, JSON.stringify(data, null, "\t") + "\n");
' "$DIST_DIR/legacy/versions.json" "$NAME"

echo "Installed $NAME game code: $DIST_DIR/legacy/$NAME/cgame.mp.wasm32.so ($(wc -c < "$DIST_DIR/legacy/$NAME/cgame.mp.wasm32.so") bytes)"
