# etjs: Enemy Territory in the browser. Strategy

*Drafted 2026-12-11. Research covered q3js, wolfet-wasm, neortcw, ET:Legacy (master @ 2026-12-03, v2.86.2) and ETe.*

> **Since 2026-12-16 the focus is different:** rooms for 1v1 to 6v6 between
> friends, hosted in a player's browser. See the [backlog](BACKLOG.md) for what
> is next and the [dev log](DEVLOG.md) for why. This document is the original
> plan and its research.

## 1. Goal

Open a URL, type a name, and be in a populated Enemy Territory objective match within about 20 seconds. Install nothing. Browser players should also be able to play on the same servers as native ET:Legacy players, so they add to the existing community instead of splitting it.

### Guiding principles
1. **Pure nostalgia.** Stock ET gameplay, maps, weapons, classes and feel. No arcade modes, no gameplay changes in the engine. The only additions are ones that make it easier to start playing, such as join links, fast loading and bots filling empty slots.
2. **Fair play.** No cheat code anywhere in the project, and every reasonable server-side measure to make aimbots and wallhacks hard to use and easy to catch (section 6).
3. **Easy to join, easy to share.** One click from a link to a match.
4. **Grow the existing community.** Browser players and native ET:Legacy players share the same servers.

---

## 2. How q3js did it

q3js is not a rewrite. It's **ioquake3 compiled to WebAssembly with Emscripten**, plus some web infrastructure around it:

| Layer | What q3js does |
|---|---|
| Engine | ioquake3 (upstream already supports Emscripten through `cmake/platforms/emscripten.cmake`). The changes are small and kept behind `#ifdef __EMSCRIPTEN__`: `emscripten_set_main_loop(Com_Frame)` replaces `while(1)`, frame throttling is off, and a visibility-change handler is added. |
| Renderer | The GL2 renderer runs on **WebGL 2** (`-sMIN/MAX_WEBGL_VERSION=2`). GL1 is disabled. |
| Gamecode | Quake 3 mods are **QVM bytecode**, so the stock cgame/ui/qagame `.qvm` files run in the engine's VM interpreter. Mods work unchanged. |
| Audio / input | SDL2 (Emscripten port) maps to WebAudio, Pointer Lock and the keyboard. OpenAL and VoIP are off. There is a small C file for mobile touch input. |
| Filesystem | MEMFS for game data plus **IDBFS** for persistent config and downloads. A TypeScript loader streams PK3s listed in a per-mod `manifest.json` from an nginx static server, and the browser caches them. |
| Networking | Emscripten's **SOCKFS turns UDP `sendto` into WebSocket binary frames**. A Node **WebSocket-to-UDP gateway** opens one UDP socket per WebSocket client and forwards packets to an unmodified native `ioq3ded`. The gateway decodes the Huffman-compressed `connect` packet to learn the player's name and real IP, and it handles IP bans itself because the server sees every player as localhost. |
| Platform | Next.js site (server browser, stats, profiles), a Quarkus master server with PostgreSQL, and Docker images for every service. |
| Data | No proprietary Q3 data is included. Server operators supply the PK3s. |

**What we can reuse:** the engine-to-WASM recipe, the SOCKFS-to-gateway networking, and the manifest-plus-IDBFS asset model. All three apply directly to ET.

**What doesn't carry over (the hard parts for ET):**
1. **ET mods are native shared libraries** (`cgame.mp.x86_64.so`, `ui.*`, `qagame.*`), not QVMs. A browser can't load a `.so`, so the mod has to be compiled into the WASM build.
2. **ET's renderer is fixed-function OpenGL 1.x.** WebGL 2 has no fixed-function pipeline, so the renderer needs a GLES2/WebGL2 submission path.
3. **ET's data is much larger.** `etmain/pak0.pk3` alone is 228 MB. A naive "download everything first" approach would take minutes before the first frame.

### Decisions on the three hard parts

**1. Do we need mods? Yes, but only open-source ones, and the legacy mod covers most of what we need.**
In ET, the "mod" *is* the game logic. `cgame` draws the HUD, predicts movement and plays effects, `ui` is every menu, and `qagame` runs the rules on the server. Even "vanilla" ET is the `etmain` mod. A client can't play without a `cgame` and `ui` that match the server's mod and version, because the two sides share snapshots, configstrings and movement prediction code.

A survey of `master.etlegacy.com` (2026-12-11) found **380 servers**:

| Server mod | Servers | Browser client? |
|---|---|---|
| **legacy** (all versions) | ~190, of which **v2.86.x is about 90** and v2.84/2.83 about 50 | ✅ Open source (GPLv3). Our main target. |
| etjump | ~25 | ✅ Open source. Second target (trickjump community). |
| etmain 2.60b | a few | ✅ The id GPL source can be built too. |
| nitmod, jaymod, nq/noquarter, etpro, etps… | ~100+ | ❌ Closed source (only native `.so` builds exist), so they can't be compiled to WASM. silEnT's license needs checking. |

Approach: compile **legacy v2.86.2** cgame and ui into the client first, which covers the largest group of servers with players. Then build **one cgame+ui WASM module per supported mod/version** (legacy 2.86 / 2.84 / 2.83, etjump), loaded on demand as Emscripten side modules once the server announces its `fs_game` and mod version. The server browser shows only servers the browser client can join.

**2. Renderer: keep ET's original renderer1 and give it a small WebGL2 backend built for it.**

| Option | Verdict |
|---|---|
| Emscripten `LEGACY_GL_EMULATION` (what quakejs used for Q3) | No code to write, but each GL call is emulated in JS, it's limited to WebGL1, and there are gaps. **Use only to get first pixels on day 1.** |
| ET:Legacy `renderer2` or `rendererGLES` | renderer2 is experimental and looks different (bad for nostalgia). rendererGLES still needs fixed-function GL. No. |
| `renderer_vk` ported to WebGPU | Interesting in the long run, but too much work for now. Later. |
| **renderer1 + a custom WebGL2 backend** | ✅ **Chosen.** |

Why this works well: renderer1 already evaluates every ET shader-script effect (tcMod, rgbGen, deformVertexes, waveforms) **on the CPU** into flat vertex arrays per stage. The GPU only needs a small fixed set of operations: one or two texture units, modulate/add/replace combine, three alpha-test functions, linear fog, one clip plane (portals), depth range, polygon offset and blending. The inventory of renderer1's GL calls is about 100 distinct functions, and most of them are state or debug calls. So we write a compact `tr_webgl2.c`:
- a state cache, plus matrices kept in C
- **one streaming vertex/index ring buffer**, so the many small draws don't each cost a buffer allocation
- about 8–16 precompiled GLSL ES 3.0 shader permutations (texture units × combine mode × alpha test × fog)
- the few `glBegin/glEnd` immediate-mode paths (sky, flares, debug) redirected into the same stream

The result is the **pixel-exact original ET look**, few JS↔GL calls per frame, and good performance on laptops and phones. It's also useful upstream for ET:Legacy's Android and GLES builds. wolfet-wasm's `tr_es2.c` takes a similar approach and serves as a reference.

**3. Game data: the user chooses. Streaming is the default, a full download is optional, and players can also use files they already own.**

| Mode | What happens | For whom |
|---|---|---|
| **Quick play** (default) | Download the core pack (UI, fonts, models, weapons, common sounds; target < 40 MB), then each map's pack while connecting. Everything is cached, so the second visit loads nothing. | Most players and first-timers. |
| **Download everything** | One button: "Download all game data (~230 MB)". Resumable with HTTP range requests, stored in OPFS, and protected from eviction with `navigator.storage.persist()`. Shows progress, and works offline or on LAN afterwards. | Regulars, players on bad connections, LAN parties. |
| **Use my own files** | Drag and drop `etmain/pak0.pk3` (or pick an ET folder with the File System Access API) from an existing ET or ET:Legacy install. Nothing is downloaded, and this **avoids any redistribution question**. | Veterans who still have ET installed. |
| **Server custom maps** | Many servers already publish their pk3s over HTTP (`sv_wwwBaseURL`). The client fetches them over HTTP (through the gateway as a CORS proxy if needed) instead of ET's slow in-game download. | Everyone, automatically. |

A **Storage** panel in settings shows how much is cached per map, with buttons to delete or download everything.

---

## 3. Prior art

| Project | What it is | Takeaway |
|---|---|---|
| **[wolfet-wasm](https://github.com/BuiltByTed/wolfet-wasm)** (GPL-3.0, Aug 2026, 1 star, one squashed commit) | A working ET:Legacy-to-WASM port, pinned to ET:Legacy commit `a44ab4f`. It applies an 11.8k-line `etlegacy-wasm.patch`, statically links the legacy cgame and ui into the client (`CG_vmMain`/`UI_vmMain` in `vm.c`), adds a GLES2 tessellator to renderer1 (`tr_es2.c`, `FULL_ES2`), uses a SOCKFS WebSocket-to-UDP proxy, a native etlded, Omni-Bot fill, and downloads the official `et260b` zip from Splash Damage on the server. | **This proves the approach works.** But it's a single-server appliance, not a platform: gameplay changes (Arcade mode, double jump) are mixed into the engine patch, and it **compiles an aimbot and wallhack (ETH32NIX) into the client**. Use it as a **technical reference, not as a base.** We can't tie our name to built-in cheats, and its patch can never be upstreamed. |
| **[neortcw](https://github.com/klaussilveira/neortcw)** (GPL-3.0, 18 stars, active) | A source port based on iortcw and ioq3 that has an Emscripten ET target, a Node.js WASM dedicated server and a master server. | It inherits ioq3's clean Emscripten plumbing, but it isn't ET:Legacy, so there's no legacy mod, Omni-Bot or Lua, and it isn't compatible with the existing ET:Legacy server population. Worth reading for its WASM-to-WASM server approach. |
| **q3js** | Covered in section 2. | It's the best model for the **product and platform layer**: website, master server, stats and asset CDN. |

---

## 4. Which ET base? **ET:Legacy (current master)**

| Candidate | Pros | Cons | Verdict |
|---|---|---|---|
| **ET:Legacy** ([etlegacy/etlegacy](https://github.com/etlegacy/etlegacy), 739 stars, v2.86.2, commits weekly) | Largest active community and server population. **Protocol-compatible with 2.60b.** Its own open-source `legacy` mod (cgame, ui and qagame in one tree). Omni-Bot, Lua, CMake, an existing GLES renderer, a new Vulkan renderer. Already built for x86, ARM and Android, so the code is portable. GPLv3. wolfet-wasm shows it compiles to WASM. | Large codebase. renderer1 is GL1, so we need a WebGL2 path. | **Use this.** It gives us servers browser players can actually join, and a real chance to **upstream the Emscripten target**, which keeps the port maintained over the long term. |
| ETe ([etfdevs/ETe](https://github.com/etfdevs/ETe), 68 stars) | Fast and secure engine (Quake3e lineage), and it runs the original 2.60b binary mods. | Engine only: mods are still native `.so` files, and the closed-source mods people know (ETPro, Jaymod, NQ) can never run in WASM. Small community, and its README describes 64-bit builds as unstable. | No. Its main advantage, running native binary mods, doesn't apply in a browser. |
| Original id `Enemy-Territory` GPL release | The reference source. | Years behind on fixes, security patches and portability. | No. |
| neortcw (ioq3-based ET) | Cleanest Emscripten plumbing (inherited from ioq3). | Not ET:Legacy compatible, and it's one person's fork. | Reference only. |

**Client mod:** the **legacy** mod is open source and compiled statically into the WASM client. Later we can add open-source mods such as ETJump (trickjump) as separate build variants. Closed-source mods like ETPro, Jaymod and NoQuarter are out of reach in the browser, and that's acceptable.

---

## 5. Architecture

```
Browser ──HTTPS──▶ Web app (landing, "Play now", server list, profiles)
   │
   ├──HTTPS (range/CDN)──▶ Asset CDN: chunked etmain + legacy + custom-map packs, per-map manifests
   │
   └──WebSocket (later: WebTransport datagrams)──▶ Gateway sidecar ──UDP──▶ native etlded (ET:Legacy + legacy mod + Omni-Bot)
                                                        │                         │
                                                        └──heartbeat / events────▶ Master API (server list, stats)
                                                                                  └─ also reads the ET:Legacy master list
```

### Workstreams

**A. Engine port: ET:Legacy plus an Emscripten target, written so it can go upstream**
- `cmake/ETLEmscripten.cmake` platform file, with all `#ifdef __EMSCRIPTEN__` changes kept small. The rule: **no gameplay changes in the engine patch.**
- Main loop through `emscripten_set_main_loop`. Single-threaded, so we don't need COOP/COEP cross-origin isolation.
- Static mod linking: the legacy cgame and ui are linked in, and their `vmMain` entry points are dispatched through `vm.c`. This is wolfet-wasm's approach, done cleanly.
- **Renderer:** renderer1 with a purpose-built WebGL2 backend (section 2, decision 2). Bootstrap with `LEGACY_GL_EMULATION`, and later consider WebGPU through `renderer_vk`.
- Audio through the SDL2 backend (WebAudio), and opening the AudioContext on the first user gesture.
- Input: Pointer Lock and the **Keyboard Lock API** in fullscreen, because otherwise Ctrl+W, Ctrl+Q and Esc are captured by the browser. Rebind console and menu keys so they don't fight Esc. Gamepad API through SDL. Touch input comes later.
- IDBFS or OPFS for `etconfig.cfg`, profiles, downloaded maps and demos.

**B. Networking**
- Emscripten SOCKFS with `Module.websocket.url` pointing at the gateway (the same approach as q3js and wolfet-wasm).
- **Gateway sidecar:** a small Go or Node service that does WebSocket-to-UDP with one UDP socket per client, plus rate limits, bans, health checks and a `/status` endpoint. **Ship it as a single Docker image any existing ET:Legacy server admin can run next to their server.** That's how browser players reach real community servers.
- Real client IP: the native server sees `127.0.0.1` for every browser player, which breaks IP bans, XP save and Lua scripts. Fix it with a small ET:Legacy server patch that accepts a gateway-signed `X-Real-IP` out-of-band packet, ideally upstreamed. In the meantime, enforce bans in the gateway.
- Later: **WebTransport datagrams** where the browser supports it, because WebSocket over TCP suffers head-of-line blocking on lossy links. Fall back to WebSocket elsewhere.

**C. Asset delivery: the key to "easy to play"**
- Don't send a 250 MB `pak0.pk3` up front. Repackage the official assets, unmodified, into **content-addressed chunks**: a core pack (UI, fonts, player models, weapons, common sounds) plus **one pack per map**. Each chunk has a SHA-256 hash and is served immutable from a CDN.
- At build time, record which files each map actually loads (run every map in a headless native client with file-access logging) and generate per-map manifests from that.
- Load order: core pack goes to the main menu (target **under 40 MB**), the selected map pack loads during the server connection, and everything is cached in OPFS or IndexedDB so return visits start instantly. Players can also choose **Download everything** or **Use my own files** (section 2, decision 3).
- Custom maps: the server advertises them in its manifest and the CDN serves them, replacing ET's slow in-engine UDP download.
- Licensing: ET 2.60b is freeware. ET:Legacy and wolfet-wasm both pull the official `et260b` archive from Splash Damage's CDN at install time. **Before we host repackaged chunks publicly, check the ET EULA's redistribution terms.** The fallback is the wolfet-wasm model, where each server operator fetches the data from the official source.

**D. Server**
- Docker image with native ET:Legacy `etlded`, the legacy mod, Omni-Bot (bots fill empty slots and leave when humans join) and the gateway sidecar.
- Default profile: the six stock objective maps (Oasis, Battery, Gold Rush, Radar, Rail Gun, Fuel Dump) with stock 2.60b-style gameplay on the legacy mod. Anti-cheat settings are on by default (section 6).

**E. Web platform (q3js-style)**
- Landing page with one **"Play now"** button that picks the best populated server with low ping, plus a full server browser covering our servers and gateway-enabled community servers.
- Guest names to start, optional accounts later, persistent stats.
- A shareable `etjs…/join/<server>` link that drops people straight onto a server. Being able to say "join us" with a link is the biggest single growth lever.

**F. Offline practice (stretch goal)**
- Compile qagame and Omni-Bot to WASM as well, so a **local listen server with bots** runs entirely in the tab. That gives new players a tutorial and practice mode at zero server cost. Omni-Bot is C++, so we need to confirm its license and how well it ports.

---

## 6. Fair play: keeping aimbots and wallhacks out

**Be honest about what's possible.** Any client, native or WASM, runs on the player's machine and can be modified, so no client-side measure *prevents* cheating. The strategy is to **take away the information wallhacks need, make cheating hard, catch it on the server, and make bans stick.** The server is the authority. The browser client is never trusted.

| Layer | Measure | Effect |
|---|---|---|
| **Our code** | No cheat code anywhere in the repo (unlike wolfet-wasm's ETH32NIX). CI fails on known cheat cvars or symbols. The release build has `sv_cheats 0` enforced and cheat-protected cvars locked (`r_wallcolor`, `cg_thirdperson`, `r_showtris`, …). | We never hand out cheats. |
| **Anti-wallhack (server)** | Turn on ET:Legacy's built-in **`sv_wh_active 1`** (`src/server/sv_wallhack.c`, `FEATURE_ANTICHEAT`). The server **doesn't send enemy positions the player can't see**, so a wallhack has nothing to draw. Also: PVS culling, and making sure no position-revealing data leaks in snapshots (sounds, fireteam info for enemies only). | **Wallhacks become mostly useless.** This is the most effective measure we have, and it's already in the code. |
| **Anti-aimbot (server)** | Server-side detection: angle-snap speed, reaction time to a target becoming visible, headshot and accuracy outliers per weapon, tracking through smoke and corners. Scores are computed from server-side data (usercmds and snapshots) and sent to the master stats pipeline. Flagged players are reviewed, not auto-banned at first. | Aimbots get **detected statistically**, independent of the client. |
| **Evidence** | **`sv_autoDemo`** server-side demos (ET:Legacy feature). Automatically clip a report window around any flagged player or `/report`. A web review queue lets trusted admins watch the clip in the browser, because the same WASM engine can play demos. | Fast, fair moderation with proof. |
| **Movement and network cheats** | `g_antiwarp 1`, strict `sv_fps` and snapshot rate, usercmd timestamp sanity checks, gateway rate limits. | No lag switch or speedhack advantage. |
| **Harder to tamper with** | The client is served only from our origin with Subresource Integrity and a strict CSP. Official servers accept only official client builds: the gateway checks a build ID in the WebSocket handshake. That's easy to spoof, but it stops casual edits. We don't spend effort on obfuscation. | Raises the effort above "paste a script into devtools". Not security on its own. |
| **Bans that stick** | The server sees browser players as `127.0.0.1`, so bans must live in the **gateway or master**, keyed on account plus a persistent browser identity plus real IP. Guests can play casual servers, while "Play now" official servers can require a free account (passkey or email) once someone has played N matches. Bans can be shared across all servers that run the gateway. | A banned cheater can't just reload the tab. |
| **Community** | In-game `/report` and a vote-kick that works for browser players, trusted community admins, and a public ban list with appeals. | The community polices itself, as ET always did. |

Native ET:Legacy clients connecting to the same servers go through **the same server-side checks**, so browser players never face weaker protection than native ones.

---

## 7. Roadmap

| Phase | Deliverable | Done when |
|---|---|---|
| **0. Baseline** (days) | Install emsdk. Build and run wolfet-wasm locally to measure load size, FPS and the known breakages. Set up our own repo with ET:Legacy as a pinned submodule. | We have measurements, a list of every engine change wolfet-wasm needed, and our repo builds native ET:Legacy. |
| **1. Engine boots** | ET:Legacy Emscripten target: main loop, filesystem, statically linked legacy cgame and ui, WebGL2 renderer path, SDL audio and input. | The main menu renders in Chrome, Firefox and Safari, with sound and a working mouse. |
| **2. Multiplayer** | Gateway sidecar and a Docker dedicated server with Omni-Bot, with `sv_wh_active`, `g_antiwarp` and `sv_autoDemo` on. | Two browser clients and one native ET:Legacy client play a full round of Oasis together at 60+ FPS. |
| **3. Fast start** | Chunked asset pipeline, per-map manifests, CDN and OPFS cache. | Cold start to main menu takes under 15 s on 50 Mbit, and a warm start under 3 s. |
| **4. Product** | Website with Play now, server browser, join links, master API, basic stats. | A stranger can go from a shared link to a match with nothing but a browser. |
| **5. Community** | Upstream PR of the Emscripten target to ET:Legacy, gateway image published for server admins, ETJump variant, custom-map pipeline, touch and gamepad input. | At least one established community server runs the gateway. |

---

## 8. Risks

| Risk | Mitigation |
|---|---|
| Redistribution rights for ET game data | Phase 0: read the EULA and possibly ask Splash Damage or ET:Legacy maintainers. Fallback: each operator fetches the official zip. |
| Trademarks ("Wolfenstein", Splash Damage and id logos) | Use a neutral product name and domain. Say "compatible with Enemy Territory", don't brand ourselves with it. |
| The WebGL2 renderer is the biggest engineering cost | Start from wolfet-wasm's proven GLES2 path, then refactor. Keep the default r_ settings conservative. |
| The ET:Legacy codebase moves quickly | Aim to upstream early and in small PRs, so we aren't maintaining an ever-growing patch. |
| Cheating, since the WASM client is easy to modify | Section 6: server-side anti-wallhack (`sv_wh_active`), statistical aimbot detection, auto-demos, and bans held by the gateway or master. Never ship cheat code. |
| `sv_wh_active` costs CPU and may cause sound or visibility glitches (comments in `sv_init.c` mention a "sound issue") | Phase 2: test it on full 20-player servers and tune `sv_wh_bbox_*`, fixing upstream if needed. |
| Browser quirks (Safari WebGL and audio, Firefox pointer lock) | Playwright smoke tests on all three engines in CI from Phase 1 on. |
| TCP head-of-line latency | WebTransport in Phase 5, gateways placed in many regions. |

---

## 9. Immediate next steps

1. Install the Emscripten SDK, Ninja and Docker locally.
2. Phase 0: build wolfet-wasm unchanged to get a baseline (without publishing or deploying it), and split its `etlegacy-wasm.patch` into a categorized list of changes: build, platform, renderer, VM, network, UI, and gameplay to drop.
3. Create our repo with ET:Legacy as a submodule and start Phase 1 with a clean, upstream-ready Emscripten target.
4. Open a conversation with the ET:Legacy maintainers about upstreaming. Optionally talk to the wolfet-wasm author too, since their renderer work is GPL-3 and compatible with ours.

## 10. Status (2026-12-11): first live connection works

The browser client (ET:Legacy v2.86.2, Emscripten, WebGL1 GL emulation) boots to the main menu and joins live public ET:Legacy 2.86.2 servers through the dev gateway. It downloads missing paks and spawns into the game (tested on a public Goldrush server).

What it took, and what we learned:

- **Mod code never comes from pk3s.** The client only loads the WebAssembly `cgame`/`ui` shipped with it (`Sys_LoadGameDll`, `fs_basepath` only, no extraction). Stale `.so` files in the persisted home directory are deleted at startup.
- **Pure servers.** A pure server checks which pak the client's cgame/ui came from. We reference `legacy_v<our version>.pk3` only when that is the pak holding the server's mod binaries, because our WebAssembly build comes from the same source. Servers that ship their own client code are refused with a clear message, for example a custom `zz_*.pk3` containing `cgame.mp.x86_64.so`, or other mods such as nitmod or jaymod. That is correct: we can't run their code. *Upstream ask:* ET:Legacy could ship `cgame/ui.mp.wasm32.so` inside the official mod pak, like it does for every other platform.
- **Downloads.** `sv_wwwBaseURL` hosts send no CORS headers and are usually plain http, so the engine (`dl_main_emscripten.c`) fetches through the server's `/dl` proxy. The proxy relays `.pk3` only, blocks private addresses, caps at 512 MB and limits redirects. Downloading through the game server is about 100 KB/s, and it loops if an HTTP redirect fails, so the proxy is required.
- **GL emulation fixes.** Textures upload as `GL_RGBA` (WebGL1 needs internal format = data format), indices are 16-bit (WebGL1 has no 32-bit indices without an extension), and the client links with `-sGL_ENABLE_GET_PROC_ADDRESS=0` plus an `eglGetProcAddress` stub (MAIN_MODULE + GL emulation signature bug). It also needs a no-op `glDrawBuffer/glReadBuffer` and a 13-argument `vmMain` call.

Known gaps, in priority order:

1. A server browser that filters to compatible servers (stock legacy pak of our version). Part of the population runs custom cgame paks.
2. WebGL2 renderer backend (`R_InitShaderPrograms` is skipped today; only one texture unit through GL emulation).
3. Missing generated fonts (`JetBrainsMono-SemiBold_16.dat`, `ETL-icon-font_16.dat`) in the assets pk3.
4. Input: pointer lock and keyboard lock, and making the debug log pane collapsible.
5. Production gateway (`main.mjs`) with the download proxy, rate limits and server allow-list.
