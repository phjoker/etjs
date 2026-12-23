<h1 align="center">
  <a href="https://patryk-hd.github.io/etjs/"><img src="docs/banner.jpg" width="820" alt="etjs: Enemy Territory in your browser, 1v1 to 6v6 with friends"></a>
</h1>

<p align="center">
  <b>Wolfenstein: Enemy Territory in your browser.</b><br>
  Create a room, send the link, play 1v1 to 6v6 with friends. No install, no account, no server to rent.
</p>

<p align="center">
  <a href="https://patryk-hd.github.io/etjs/room/"><img alt="Create a room" src="https://img.shields.io/badge/%E2%96%B6%20Create%20a%20room-f2b346?style=for-the-badge"></a>
  <a href="https://patryk-hd.github.io/etjs/"><img alt="Website" src="https://img.shields.io/badge/Website-393225?style=for-the-badge"></a>
  <a href="https://ko-fi.com/patrykhd"><img alt="Buy me a coffee on Ko-fi" src="https://img.shields.io/badge/Buy%20me%20a%20coffee-812b21?style=for-the-badge&logo=kofi&logoColor=efe1c6"></a>
</p>

<p align="center">
  <a href="#play">Play</a> ·
  <a href="#who-should-host">Hosting</a> ·
  <a href="#match-controls">Controls</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#work-on-etjs">Build it</a> ·
  <a href="#contributing">Contribute</a> ·
  <a href="docs/DEVLOG.md">Dev log</a>
</p>

---

etjs is the free 2003 team shooter, running in a browser tab on the [ET: Legacy](https://github.com/etlegacy/etlegacy) engine (v2.86.2). The match server runs in a tab too: in the browser of whoever creates the room. Friends open the link and connect straight to it.

<p align="center">
  <img src="web/public/assets/shots/firefight.webp" width="820" alt="First-person view of a firefight in front of the temple on Siwa Oasis: the player fires a Thompson next to a medic, at two German soldiers between the columns. Compass, health and ammunition are on the screen.">
  <br><sub>Siwa Oasis in a 2v2 room. A real screenshot, with the players placed for the picture.</sub>
</p>

<p align="center">
  <img src="docs/create-room.webp" width="49%" alt="The Create a room page: soldier name, team sizes from 1v1 to 6v6, six maps, and the license of the game files.">
  <img src="web/public/assets/shots/room-panel.webp" width="49%" alt="A paused match with a menu on the left and the Room panel on the right: four players, votes, the next match and the referee buttons.">
  <br><sub>Creating a room, and the Room panel during a match.</sub>
</p>

> [!IMPORTANT]
> **Early access: rooms are new and need testers.** So far they have been played at home, not yet across the internet or with full teams. Tell us how it goes: **Report a problem** on the website or in the game's **Room** panel needs no account and only the developer can read it. For a public discussion there are the [issues](https://github.com/patryk-hd/etjs/issues).

## Play

1. **[Create a room](https://patryk-hd.github.io/etjs/room/)**: choose 1v1 to 6v6 and a map.
2. **Send the link** to your friends (the Invite button copies it). They open it and pick a name.
3. **Press L** to pick a team and class, then **F3** when you are ready. The match starts when everyone is.

Stopwatch: both teams attack once, and the faster attack wins. The six original maps are there: Radar, Oasis, Gold Rush, Battery, Fuel Dump and Rail Gun.

**What you need:** a desktop or laptop, and 228 MB for the original game files. Your browser downloads them once from ET: Legacy's mirror, after you accept id Software's license. After that a match opens in a few seconds.

| Browser | How well it works |
| --- | --- |
| Chrome, Edge | Recommended. Chrome is tested most |
| Firefox | Works, tested with version 141 |
| Safari on a Mac | Not tested in a match yet |
| Phones | Experimental touch controls. It has run on an iPhone; real matches need a keyboard and mouse |

## Who should host?

Everyone's game goes through the player who created the room. Pick the one with the **best line** (a network cable, 5 Mbit/s of upload or more), in the **most central place**, on a **fast computer** with Chrome or Edge. While hosting, keep the tab open: the room closes with it. The host has no delay of their own, so for a fair match let someone who only watches host, or take turns.

**Felt lag?** Press Alt+L in that moment. Afterwards the host saves a match report (**Room** button) with everyone's frame rates and delays.

The full guide, also for when someone can't connect: **[Host a match with the least lag](docs/HOSTING.md)**.

## Match controls

The rules are ET: Legacy's competition rules, based on ETPro's, with their controls:

- **F3** ready, **F4** not ready. **F1** votes yes, **F2** no.
- **Votes:** another map, restart the round, start the match over, swap sides, coin toss, time limit, give up the round, kick, mute. More than half of the players must agree.
- **Pauses:** `/pause` and `/unpause`, a few times for each team.
- **The host is the referee**, without a vote: warn, mute, move or remove a player, lock the teams or the room, pause, force the start, restart, swap sides, next map and team size. Nobody can vote the host out.

- **Your own config:** on a computer, load your `autoexec.cfg` and the files it uses on the room page, under *Your own config*. Binds, scripts and settings work as in the desktop game. The file stays in your browser. [What is left out](docs/HOSTING.md#your-own-config)

The common ones are behind the **Room** button above the game. [The full list](docs/HOSTING.md#match-controls)

## How it works

<p align="center">
  <img src="docs/architecture.svg" width="620" alt="Diagram. The host's browser tab runs the match server in a worker and the host's own game on the page, both in WebAssembly. A friend's tab runs only the game and talks directly to the match server over encrypted WebRTC. To find each other, both use public Nostr relays, which pass on encrypted connection details, and STUN servers, which tell a browser its public address. The website and engine come from GitHub Pages, the original game files once from ET: Legacy's mirror.">
</p>

In short: there *is* a game server, but nobody has to rent or run one. It starts inside the host's browser tab when a room is created and ends when that tab closes. The public relays only help the browsers find each other.

- **Engine**: [ET: Legacy](https://github.com/etlegacy/etlegacy) 2.86.2 as a git submodule (`engine/etlegacy`, branch [`etjs/wasm`](https://github.com/patryk-hd/etlegacy/tree/etjs/wasm) of our fork) with a small Emscripten port. It draws with WebGL 2 and plays sound from its own audio thread.
- **The match** is ET: Legacy's dedicated server, compiled to WebAssembly. It runs in a worker of the host's tab, so drawing and the match don't hold each other up.
- **The link** holds the room's code after `#`, so no web server sees it. The code encrypts the connection details (AES-GCM) that both sides exchange through a few free public relays ([config.js](web/public/config.js)).
- **The game** then goes straight between the players over WebRTC, unordered and without resending, like UDP. Some networks refuse such connections. A TURN server can be added in `config.js`; none is set.
- **Who gets in**: only people with the link ([details](docs/HOSTING.md#who-can-get-in)). Messages that someone copies from the relays and sends again are ignored, and nobody can take another player's place: each browser signs with a key of its own.
- **Trust**: players can see each other's internet address, and the host could cheat, so play with people you know. The browser only runs game code shipped with etjs.
- **A reload** of the host's tab opens the room again, and everyone rejoins.

etjs does not include Enemy Territory's game data.

## How fast is it?

Measured on an Apple M1 in a Chromium browser with a 60 Hz screen, two players in a 1v1 on one computer (December 2026):

| | |
| --- | --- |
| From "Create room" to the game, files already there | about 3 s |
| Frames | 60 of 60 a second, none late in a 15 s fight |
| Work per frame | 1.5 to 3 ms of the 16.7 ms there are |
| Updates from the host | 40 a second; 120 commands a second back |
| The match itself | about 4% of one core, at most 2 ms at a time |

How it gets there is in the [dev log](docs/DEVLOG.md).

## Repository layout

| Path | What |
| --- | --- |
| `engine/etlegacy` | ET: Legacy submodule (v2.86.2 plus the etjs Emscripten port) |
| `scripts/build-client.sh` | Builds the game, the match server and the room rules into `web/public/engine` |
| `scripts/pages-site.mjs` | Makes the static website |
| `scripts/read-report.mjs` | Shows what stands out in a saved match report |
| `scripts/attack-test.mjs` | Plays an unfriendly guest against a room in three Chromes (45 s) |
| `scripts/relay-test.mjs` | Checks which relays pass messages on, and how fast |
| `scripts/problem-reports.mjs` | Collects what players sent with **Report a problem** |
| `web/public/` | Website (`/`), rooms (`/room/`, code in `rooms/`) and the game's loader (`etjs.js`) |
| `gateway/` | Local web server for development, and the tests |
| `docs/` | [Hosting and lag](docs/HOSTING.md), [running it yourself](docs/GETTING-STARTED.md), [dev log](docs/DEVLOG.md), [backlog](docs/BACKLOG.md), [strategy](docs/STRATEGY.md) |

## Work on etjs

The **[step-by-step guide](docs/GETTING-STARTED.md)** has everything. The short version needs the [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html) (tested with 7.0.5), CMake, Ninja, Python 3, zip and Node.js 22 or newer.

```bash
git clone --recurse-submodules https://github.com/patryk-hd/etjs.git && cd etjs
```

```bash
make client && npm install
```

```bash
npm run dev
```

Open http://127.0.0.1:8080/room/. `npm test` runs the tests; they don't need the built engine.

## Contributing

Playing with friends and [reporting](https://github.com/patryk-hd/etjs/issues) how it went helps most. Pull requests are welcome too: [CONTRIBUTING.md](CONTRIBUTING.md) says how, the [backlog](docs/BACKLOG.md) what is next. Found a security hole? See [SECURITY.md](SECURITY.md).

## Support

etjs is free, with no ads and no tracking. If you enjoy it, you can [buy me a coffee on Ko-fi](https://ko-fi.com/patrykhd). Testing with friends and reporting what went wrong helps just as much.

## License

etjs is free software under the **GNU General Public License v3.0 or later**: see [LICENSE](LICENSE). The ET: Legacy engine is GPL-3.0 with the Wolfenstein: Enemy Territory additional terms ([engine/etlegacy/COPYING.txt](engine/etlegacy/COPYING.txt)). See [NOTICE](NOTICE) for attributions.

Wolfenstein and Enemy Territory are trademarks of their respective owners. etjs is an independent community project, not affiliated with or endorsed by id Software, ZeniMax Media, Bethesda, Microsoft, Splash Damage or the ET: Legacy team.
