#!/usr/bin/env bash
# Build the ET: Legacy WebAssembly client (engine + legacy cgame/ui side modules).
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE_DIR="$ROOT/engine/etlegacy"
BUILD_DIR="${ETJS_BUILD_DIR:-$ROOT/build/wasm}"
DIST_DIR="${ETJS_DIST_DIR:-$ROOT/web/public/engine}"
BUILD_TYPE="${ETJS_BUILD_TYPE:-Release}"

if ! command -v emcc >/dev/null 2>&1; then
  if [[ -f "$HOME/emsdk/emsdk_env.sh" ]]; then
    # shellcheck disable=SC1091
    source "$HOME/emsdk/emsdk_env.sh" >/dev/null 2>&1
  else
    echo "emcc not found. Install the Emscripten SDK (https://emscripten.org)." >&2
    exit 1
  fi
fi

echo "Building with $(emcc --version | head -n 1)"

# The engine names its version after the git tag (git describe). Servers are
# matched by that name (legacy_v2.86.2.pk3), so pin it to the release the
# etjs/wasm branch is based on: a shallow clone has no tags, and the fork's own
# commits would make it "v2.86.2_dirty". Both cases refuse every server.
export CI_ETL_DESCRIBE="${ETJS_ENGINE_VERSION:-v2.86.2}"
export CI_ETL_TAG="$CI_ETL_DESCRIBE"
echo "Engine version: $CI_ETL_DESCRIBE"

emcmake cmake -S "$ENGINE_DIR" -B "$BUILD_DIR" -G Ninja \
  -DCMAKE_BUILD_TYPE="$BUILD_TYPE"

cmake --build "$BUILD_DIR" --parallel

mkdir -p "$DIST_DIR/legacy"
cp "$BUILD_DIR/etl.js" "$BUILD_DIR/etl.wasm" "$DIST_DIR/"
cp "$BUILD_DIR/legacy/cgame.mp.wasm32.so" "$BUILD_DIR/legacy/ui.mp.wasm32.so" "$DIST_DIR/legacy/"

# Legacy mod assets (menus, HUD graphics, scripts) matching the compiled cgame/ui.
# Pure servers still require their official legacy_v*.pk3, which the client downloads.
ASSETS_PK3="$DIST_DIR/legacy/etjs_legacy_assets.pk3"
STAGE="$BUILD_DIR/etjs_assets"
rm -rf "$STAGE" "$ASSETS_PK3"
mkdir -p "$STAGE/ui"
cp -R "$ENGINE_DIR/etmain/." "$STAGE/"
if [[ -f "$BUILD_DIR/etmain/ui/version_generated.h" ]]; then
  cp "$BUILD_DIR/etmain/ui/version_generated.h" "$STAGE/ui/"
fi
# The .cfg files (default.cfg, presets) are included: in the browser, scripts
# are only executed from paks in fs_basepath, never from downloaded ones.
(cd "$STAGE" && zip -qr -X "$ASSETS_PK3" . -x 'changelogs/*')
echo "Client build copied to $DIST_DIR"
