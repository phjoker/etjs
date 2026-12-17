#!/usr/bin/env bash
# Build the ET: Legacy WebAssembly client (engine + legacy cgame/ui side modules)
# and the dedicated server that runs in the browser of a room's host.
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

emcmake cmake -S "$ENGINE_DIR" -B "$BUILD_DIR-server" -G Ninja \
  -DCMAKE_BUILD_TYPE="$BUILD_TYPE" -DETL_EM_SERVER=ON

cmake --build "$BUILD_DIR-server" --parallel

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
# The rules of a room, 1v1 to 6v6: ET: Legacy's competition rules, except:
# - No automatic demo recording (cg_autoaction). It would write to the browser's
#   storage all match long, and nobody could get at the file. No game log either.
# - 1v1 and 2v2 come from the 3on3 rules, 4v4 from the 5on5 ones. ET: Legacy's
#   1on1 rules are for special maps: field ops only, so nobody could do the
#   objectives of the original maps.
# - Nobody can be voted in as referee: that is the host, whose computer it is.
# - The 5on5 and 6on6 rules only know Oasis by its later name, and would give
#   the original 30 minutes a round.
room_rules() { # <players a side> <rules they come from>
  local rules="$STAGE/configs/etjs$1.config"
  sed -e "s/^configname .*/configname \"^1etjs ^7rooms ^2${1}on${1}\"/" \
    -e 's/setl vote_allow_referee .*/setl vote_allow_referee "0"/' \
    -e "s/set g_log .*/set g_log \"\"/" -e '/sv_cvar cg_autoaction/d' \
    "$STAGE/configs/legacy$2.config" > "$rules"
  if ! grep -q '^map oasis$' "$rules"; then
    { echo; sed -n '/^map sw_oasis_b3/,/^}/p' "$rules" | sed 's/^map .*/map oasis/'; } >> "$rules"
  fi
}
room_rules 1 3
room_rules 2 3
room_rules 3 3
room_rules 4 5
room_rules 5 5
room_rules 6 6
# A new player's settings, on top of preset_high.cfg: what the rules above want
# (so joining changes nothing), and nothing that costs speed for little.
cat > "$STAGE/etjs_defaults.cfg" <<'CFG'
seta snaps 40
seta r_detailtextures 0
seta r_ext_multisample 0
seta r_ext_texture_filter_anisotropic 4
seta cg_autoAction 0
CFG
# A pure server wants to see its game code in a pak. The code itself is never
# loaded from one in the browser, so these are only markers.
for module in cgame ui; do
  echo "etjs loads this from legacy/$module.mp.wasm32.so" > "$STAGE/$module.mp.wasm32.so"
done
# The .cfg files (default.cfg, presets) are included: in the browser, scripts
# are only executed from paks in fs_basepath, never from downloaded ones.
# The same date on every file, so the same content gives the same pak.
find "$STAGE" -exec touch -t 202001010000 {} +
(cd "$STAGE" && zip -qr -X "$ASSETS_PK3" . -x 'changelogs/*')

# The server's files; its game code and start-up go in the worker of a room.
mkdir -p "$DIST_DIR/server"
cp "$BUILD_DIR-server/etlded.js" "$BUILD_DIR-server/etlded.wasm" "$DIST_DIR/server/"
cp "$BUILD_DIR-server/legacy/qagame.mp.wasm32.so" "$DIST_DIR/server/"
echo "Client build copied to $DIST_DIR"
