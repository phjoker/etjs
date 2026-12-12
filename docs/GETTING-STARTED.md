# Getting started: play etjs on your computer

etjs is not hosted online yet. To play, you run it on your own computer: a
small web server that serves the game to your browser and connects it to the
public ET: Legacy servers. This guide takes you from nothing to a running game.

**Time:** about 20 minutes, most of it downloads.
**Disk space:** about 2 GB (tools ~1.2 GB, etjs ~0.5 GB, game files 230 MB).

> Tested on macOS (Apple silicon). The Linux steps use the same tools but
> haven't been tested yet. On Windows, use WSL 2 with Ubuntu and follow the
> Linux steps (also untested). Reports welcome in the
> [issues](https://github.com/patryk-hd/etjs/issues).

Every command below runs in a terminal (on a Mac: the Terminal app).

## 1. Install the tools

You need git, Node.js 20 or newer, CMake, Ninja, Python 3 and zip.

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

Node.js from the distribution is often too old. Install version 20 or newer
from [nodejs.org](https://nodejs.org/en/download) (for example with nvm).

Check the versions:

```bash
node --version && cmake --version && ninja --version
```

`node` must print v20 or higher.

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

## 6. Get the original game files

Enemy Territory's maps, models and sounds are not open source, so etjs can't
include them. You need three files from the original game: `pak0.pk3`
(228 MB), `pak1.pk3` and `pak2.pk3`. Splash Damage released the game for free
in 2003, and any copy works: the free release, an old install, or an
ET: Legacy install that already has them. See ET: Legacy's
[FAQ](https://github.com/etlegacy/etlegacy/wiki/FAQ) for more.

etjs looks for them in a folder that contains `etmain/pak0.pk3`. Pick one
of these ways:

**a. On a Mac, with the official ET: Legacy download.**
Download the macOS version of ET: Legacy 2.86.2 from
[etlegacy.com/download](https://www.etlegacy.com/download) and open the archive.
Double-click `macOS-packs.command` in it (if macOS refuses to open it,
right-click it and choose Open). That script, made by ET: Legacy,
downloads the free game from Splash Damage and copies the three files to
`~/Library/Application Support/etlegacy/etmain`. Your folder is then:

```bash
export ETJS_DATA_DIR="$HOME/Library/Application Support/etlegacy"
```

**b. From a game you already have.** Find its `etmain` folder (for example
`C:\Program Files (x86)\Wolfenstein - Enemy Territory\etmain`), and copy
the three files into a new folder:

```bash
mkdir -p ~/et-data/etmain
```

```bash
cp /path/to/etmain/pak0.pk3 /path/to/etmain/pak1.pk3 /path/to/etmain/pak2.pk3 ~/et-data/etmain/
```

```bash
export ETJS_DATA_DIR="$HOME/et-data"
```

(Under WSL 2, Windows drives are at `/mnt/c/...`.)

Check that the file is there:

```bash
ls -l "$ETJS_DATA_DIR/etmain/pak0.pk3"
```

If ET: Legacy is installed on a Mac at `/Applications/ETLegacy` with the
files in its `etmain` folder, you can skip `ETJS_DATA_DIR`: that is the
default.

## 7. Start etjs

From the `etjs` folder, in the same terminal where you set `ETJS_DATA_DIR`:

```bash
npm run dev
```

It prints `game data: ...` (your folder) and the address
`http://127.0.0.1:8080`. Leave it running; press Ctrl+C to stop it.

In a new terminal you need to set `ETJS_DATA_DIR` again, or put it on the
same line:

```bash
ETJS_DATA_DIR="$HOME/et-data" npm run dev
```

## 8. Play

1. Open **http://127.0.0.1:8080** in Chrome, Edge or Firefox on a desktop.
2. Click **Deploy** (or pick a server in the list on the home page).
3. Type a soldier name and pick a server. Servers marked **browser-ready**
   run the same ET: Legacy version as etjs (2.86.2); the others can't be
   joined from the browser yet.
4. Click **Deploy**. The first time, the browser loads the game files from
   your etjs server (about 230 MB, then cached). The game then downloads the
   server's maps and mods, like the desktop game does, and you join as a
   spectator.
5. Press **L** to open the limbo menu, choose a team and a class, and fight.

Add `?debug` to the play page address (`http://127.0.0.1:8080/play/?debug`)
to see the engine console. Click the game to lock the mouse; press Esc to
release it.

## Play with friends on your own server

`npm run host` starts an ET: Legacy server on your computer and prints an
invite link that friends on the same network open in their browser:

```bash
npm run host -- --map oasis --players 12
```

It needs the official ET: Legacy 2.86.2 server program (`etlded`). Download
ET: Legacy 2.86.2 for your system from
[etlegacy.com/download](https://www.etlegacy.com/download), unpack it, and
point etjs at the folder that contains `etlded` and `legacy/legacy_v2.86.2.pk3`:

```bash
ETJS_SERVER_DIR=/path/to/etlegacy-v2.86.2 ETJS_DATA_DIR="$HOME/et-data" npm run host
```

`npm run host -- --help` lists the options (map, player count, no password,
public listing).

## Troubleshooting

| Problem | What to do |
| --- | --- |
| `emcc not found` | Step 2 wasn't finished, or the SDK isn't in `~/emsdk`: run `source /path/to/emsdk/emsdk_env.sh`, then `make client`. |
| Build stops in `engine/etlegacy` with missing files | The engine wasn't downloaded: `git submodule update --init --recursive`. |
| `game data: ...` shows the wrong folder, or the game says files are missing | `ETJS_DATA_DIR` isn't set in this terminal. It must be the folder that *contains* `etmain`, not `etmain` itself. |
| "This server runs a modified or unsupported ET: Legacy" | The server runs a modified ET: Legacy that can't run in the browser yet. Pick a browser-ready server; etjs hides that server from then on. |
| Every server says "modified or unsupported" | The client was built with the wrong version name. Run `git pull` and `make client` again; it must print `Engine version: v2.86.2`. |
| The page loads but the server list stays empty | The first list takes a second or two after starting. If it stays empty, your network may block UDP port 27950 (the ET: Legacy master server). |
| The game connects and loads, then nothing happens | A few servers stop answering browser players after the load (see the [dev log](DEVLOG.md)). Try another server. |
| Port 8080 is in use | Start on another port: `ETJS_PORT=8081 npm run dev`, then open http://127.0.0.1:8081. |

## Updating

```bash
cd ~/etjs && git pull --recurse-submodules && make client && npm install
```

Then start it again with `npm run dev`.
