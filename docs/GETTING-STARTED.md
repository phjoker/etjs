# Run etjs on your own computer

[etjs](../README.md) · [Hosting and lag](HOSTING.md) · [Contribute](../CONTRIBUTING.md)

**To play with friends you need none of this:** create a room on the
[website](https://patryk-hd.github.io/etjs/room/) and send them the link. See
[Host a match with the least lag](HOSTING.md) for the rest.

This guide is for working on etjs: it builds the game and starts the website on
your own computer.

**Time:** about 20 minutes, most of it downloads.
**Disk space:** about 2 GB (tools ~1.2 GB, etjs ~0.5 GB, game files 228 MB in the browser).

> Tested on macOS (Apple silicon). The Linux steps use the same tools but
> haven't been tested yet. On Windows, use WSL 2 with Ubuntu and follow the
> Linux steps (also untested). Reports welcome in the
> [issues](https://github.com/patryk-hd/etjs/issues).

Every command below runs in a terminal (on a Mac: the Terminal app).

## 1. Install the tools

You need git, Node.js 22 or newer, CMake, Ninja, Python 3 and zip.

**macOS** (with [Homebrew](https://brew.sh)):

```bash
xcode-select --install
```

```bash
brew install cmake ninja node
```

(git, Python 3 and zip come with the command line tools from the first command.)

**Ubuntu / Debian / WSL 2:**

```bash
sudo apt update && sudo apt install -y git cmake ninja-build python3 zip curl
```

Node.js from the distribution is often too old. Install version 22 or newer
from [nodejs.org](https://nodejs.org/en/download) (for example with nvm).

Check the versions:

```bash
node --version && cmake --version && ninja --version
```

`node` must print v22 or higher.

## 2. Install the Emscripten SDK

Emscripten compiles the game engine to WebAssembly. Install it in your home
folder (`~/emsdk`), where the etjs build finds it on its own:

```bash
git clone https://github.com/emscripten-core/emsdk.git ~/emsdk
```

```bash
cd ~/emsdk && ./emsdk install 7.0.5 && ./emsdk activate 7.0.5
```

This downloads about 1 GB. etjs is tested with version 7.0.5. If you install
the SDK somewhere else, run `source <that folder>/emsdk_env.sh` in the terminal
before building.

## 3. Download etjs

```bash
cd ~ && git clone --recurse-submodules https://github.com/patryk-hd/etjs.git
```

```bash
cd ~/etjs
```

This also fetches the ET: Legacy engine (the `etjs/wasm` branch of
[patryk-hd/etlegacy](https://github.com/patryk-hd/etlegacy/tree/etjs/wasm))
and its libraries: about 200 MB, a few minutes.

If you cloned without `--recurse-submodules`, fetch the engine now:

```bash
git submodule update --init --recursive
```

## 4. Build the game client

```bash
make client
```

It prints `Engine version: v2.86.2` near the start and
`Client build copied to .../web/public/engine` at the end. The first build
also downloads Emscripten's SDL2 and libjpeg ports and takes a few minutes;
later builds take under a minute.

## 5. Install the web server's packages

```bash
npm install
```

## 6. The original game files

Enemy Territory's maps, models and sounds are free but not open source, so
etjs doesn't include them. **You don't have to do anything here:** the first
time you play, your browser shows id Software's license, downloads the three
original files (228 MB) from ET: Legacy's mirror once you accept it, and keeps
them.

If you already have the game, etjs can use your copy instead. Point it at the
folder that *contains* `etmain/pak0.pk3`:

```bash
export ETJS_DATA_DIR="/path/to/enemy-territory"
```

On a Mac, ET: Legacy in `/Applications/ETLegacy` is found without this.
(Under WSL 2, Windows drives are at `/mnt/c/...`.)

## 7. Start etjs

From the `etjs` folder:

```bash
npm run dev
```

It prints the address `http://127.0.0.1:8080` and `game files: ...`: your
folder, or the mirror the browser will use. Leave it running; press Ctrl+C to
stop it.

## 8. Play

1. Open **http://127.0.0.1:8080/room/** in Chrome or Edge on a desktop.
2. Type a soldier name, choose a match and click **Create room** (the first time
   you also accept the license of the game files).
3. To try it alone, open the invite link in a second window, with `localhost`
   instead of `127.0.0.1` in the address: that counts as another player with
   their own settings.
4. Press **L** to pick a team and class, and **F3** in both windows.

Friends on other computers can't open your `127.0.0.1` address. Use the website
to play with them.

Add `?debug` (`http://127.0.0.1:8080/room/?debug`) to see the game's log. In the
browser's console, `etjsLog()` returns it.

## Settings

Set these before `npm run dev`:

| Variable | Default | |
| --- | --- | --- |
| `ETJS_DATA_DIR` | `/Applications/ETLegacy` | Folder with `etmain/pak0.pk3`–`pak2.pk3`. Without them, browsers use `ETJS_GAME_FILES_URL` |
| `ETJS_GAME_FILES_URL` | ET: Legacy's mirror | Site with those files that allows cross-origin requests |
| `ETJS_HOST` / `ETJS_PORT` | `127.0.0.1` / `8080` | Listen address |

## Publish your own copy

The whole site is static files. After `make client`:

```bash
node scripts/pages-site.mjs _site
```

Put `_site` on any web host with https. In a fork on GitHub, the *Pages*
workflow does this after every push to `main`.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| `emcc not found` | Step 2 wasn't finished, or the SDK isn't in `~/emsdk`: run `source /path/to/emsdk/emsdk_env.sh`, then `make client`. |
| Build stops in `engine/etlegacy` with missing files | The engine wasn't downloaded: `git submodule update --init --recursive`. |
| `game files: none in ...` although you have the game | `ETJS_DATA_DIR` isn't set in this terminal, or it points at `etmain` itself. It must be the folder that *contains* `etmain`. |
| The browser downloads the game files every time | It can't store them: private windows can't, and neither can pages without https (other than 127.0.0.1 and localhost). |
| Port 8080 is in use | Start on another port: `ETJS_PORT=8081 npm run dev`, then open http://127.0.0.1:8081. |

## Updating

```bash
cd ~/etjs && git pull --recurse-submodules && make client && npm install
```

Then start it again with `npm run dev`.
