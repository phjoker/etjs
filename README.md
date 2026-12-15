<p align="center">
  <img src="web/public/assets/logo.svg" width="96" height="96" alt="">
</p>

<h1 align="center">etjs</h1>

<p align="center">
  <b>Wolfenstein: Enemy Territory in your browser.</b><br>
  ET: Legacy compiled to WebAssembly. Join live public servers alongside native players, from a browser tab.
</p>

<p align="center">
  <a href="https://patryk-hd.github.io/etjs/">Website</a> ·
  <a href="docs/DEVLOG.md">Dev log</a> ·
  <a href="docs/GETTING-STARTED.md">Getting started</a>
</p>

<p align="center">
  <img alt="License: GPL-3.0-or-later" src="https://img.shields.io/badge/license-GPL--3.0--or--later-d0a54a?style=flat-square">
  <img alt="ET: Legacy v2.86.2" src="https://img.shields.io/badge/ET%3A%20Legacy-v2.86.2-59633f?style=flat-square">
  <img alt="Status: early" src="https://img.shields.io/badge/status-early%20access-b3261e?style=flat-square">
</p>

---

etjs brings the ET: Legacy engine to the browser and adds what an online game needs around it: a WebAssembly client, a WebSocket-to-UDP gateway, a fast-download proxy, a live server browser and a website.

> [!IMPORTANT]
> **etjs is not hosted online yet.** To play, run it on your own computer: the [step-by-step guide](docs/GETTING-STARTED.md) covers installing the tools, building and joining a server (about 20 minutes). To host it for others, see [docs/HOSTING.md](docs/HOSTING.md).
>
> etjs does not include Enemy Territory game data. Each player's browser downloads the original packs (228 MB, once) from ET: Legacy's mirror after they accept id Software's license, or gets them from a folder you provide.

## What works today

- The ET: Legacy **v2.86.2** client (renderer1, cgame and ui) runs in Chrome and Safari through WebGL1 GL emulation.
- It **joins live public ET: Legacy servers** (2.86.2, 2.86.0, 2.84.0 and 2.83.2) through the gateway and plays alongside native clients.
- **Map downloads** (`sv_wwwBaseURL`) go through the server's download proxy. Downloads through the game server also work.
- **Live server browser** polls the master server and lists browser-ready servers first.
- **Pure servers** work. Servers that ship their own client code (custom cgame paks, other mods) are refused with a clear message, taken off the server list for a day, and another server is offered.

See [docs/STRATEGY.md](docs/STRATEGY.md) for the plan, the decisions behind it and the roadmap. Next up are the WebGL2 renderer, input and pointer lock, and full-download/bring-your-own data modes.

## How it works

```
 browser                                   etjs server                     internet
┌──────────────────────────────┐   WS    ┌───────────────────────┐  UDP  ┌──────────────────┐
│ etl.wasm  (ET: Legacy engine)│◄───────►│ gateway  /udp/ip/port │◄─────►│ ET: Legacy server│
│ cgame/ui.mp.wasm32.so        │  HTTP   │ download proxy  /dl   │ HTTP  │ fast-download web│
│ WebGL · Web Audio · IndexedDB│◄───────►│ server list /api/...  │◄─────►│ master server    │
└──────────────────────────────┘         │ site + game data      │       └──────────────────┘
                                         └───────────────────────┘
```

- **Engine**: [ET: Legacy](https://github.com/etlegacy/etlegacy) as a git submodule (`engine/etlegacy`, branch [`etjs/wasm`](https://github.com/patryk-hd/etlegacy/tree/etjs/wasm) of our fork) with a small Emscripten port: `cmake/ETLEmscripten.cmake`, platform defines, a Fetch-based download backend and GL fixes. The engine is a `MAIN_MODULE`, and `cgame`/`ui` are `SIDE_MODULE`s loaded with `dlopen`.
- **Networking**: each UDP socket in the engine becomes a WebSocket to `ws(s)://<site>/udp/<ip>/<port>`. The gateway relays datagrams and, by default, only to servers listed by the master server.
- **Fair play**: the browser only runs game code shipped with the client, never code from downloaded pk3 files. See [docs/STRATEGY.md §6](docs/STRATEGY.md#6-fair-play-keeping-aimbots-and-wallhacks-out).

## Repository layout

| Path | What |
| --- | --- |
| `engine/etlegacy` | ET: Legacy submodule (v2.86.2 plus the etjs Emscripten port) |
| `scripts/build-client.sh` | Builds the WebAssembly client into `web/public/engine` |
| `gateway/` | Node server (`src/server.mjs`): WebSocket-to-UDP gateway, download proxy, server list API, static site |
| `web/public/` | Website (`/`), game page (`/play/`), client loader (`etjs.js`) and its argument checks (`args.js`) |
| `deploy/` | Installer and Compose file for a public server with https |
| `docs/` | Guides, strategy, architecture decisions and roadmap |

## Quick start

New to this? Follow the **[step-by-step guide](docs/GETTING-STARTED.md)**. The short version, if you already have the tools:

Requirements: [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html) (tested with 7.0.5), CMake, Ninja and Node.js 20+.

```bash
git clone --recurse-submodules https://github.com/patryk-hd/etjs.git && cd etjs
```

```bash
make client
```

```bash
npm install
```

```bash
npm run dev
```

Open http://127.0.0.1:8080, pick a server and deploy. Add `?debug` to `/play/` to see the engine console.

### Docker

```bash
make client && docker compose up --build
```

For a public server with https, see [docs/HOSTING.md](docs/HOSTING.md).

### Configuration

| Variable | Default | |
| --- | --- | --- |
| `ETJS_DATA_DIR` | `/Applications/ETLegacy` | Directory with `etmain/pak0.pk3`–`pak2.pk3`. Without them, browsers use `ETJS_GAME_FILES_URL` |
| `ETJS_GAME_FILES_URL` | ET: Legacy's mirror | Site with `etmain/pak0.pk3`–`pak2.pk3` that allows cross-origin requests |
| `ETJS_HOST` / `ETJS_PORT` | `127.0.0.1` / `8080` | Listen address |
| `ETJS_POLICY` | `master` | Gateway targets: `master` (listed servers only) or `any` |
| `ETJS_ALLOW_PRIVATE` | `1` on localhost | Let the gateway reach LAN servers |
| `ETJS_ALLOWED_ORIGINS` | none | Comma-separated origins of other sites that may use this server (its own pages always can) |
| `ETJS_TRUST_PROXY` | off | `1` behind a reverse proxy that sets `X-Forwarded-For` (used for per-client limits) |
| `ETJS_STATE_DIR` | `.cache/gateway` | Keeps the servers players found not working, across restarts |
| `ETJS_CLIENT_VERSION` | `v2.86.2` | Server version marked browser-ready |

### Security

The server is built to be exposed to the internet:

- **Gateway**: it only relays to servers listed by the master (or LAN servers in development), only for pages from allowed origins, and never to private or reserved addresses. Limits per client: 16 sockets, 4 KB packets, 300 packets/s, 60 s idle timeout.
- **Download proxy**: `.pk3` files only, public addresses on web ports, at most 3 redirects and 512 MB. Two downloads per client and 64 in total.
- **Pages**: a strict Content Security Policy (no inline script, `wasm-unsafe-eval` only for WebAssembly), `nosniff`, no framing.
- **Client**: player names and server addresses are checked before they reach the engine's command line. Code from downloaded pk3 files never runs.

Put it behind a TLS-terminating reverse proxy in production ([deploy/](deploy) does), so pages use `https://` and the gateway `wss://`. Browsers also keep the game files only on `https://` pages (and on localhost).

## Contributing

Issues and pull requests are welcome. Engine changes are kept small and upstream-friendly, so they can go back to ET: Legacy. Gameplay changes and cheat tooling are out of scope.

## License

etjs is free software under the **GNU General Public License v3.0 or later**: see [LICENSE](LICENSE). The ET: Legacy engine is GPL-3.0 with the Wolfenstein: Enemy Territory additional terms ([engine/etlegacy/COPYING.txt](engine/etlegacy/COPYING.txt)). See [NOTICE](NOTICE) for attributions.

Wolfenstein and Enemy Territory are trademarks of their respective owners. etjs is an independent community project, not affiliated with or endorsed by id Software, ZeniMax Media, Bethesda, Microsoft, Splash Damage or the ET: Legacy team.
