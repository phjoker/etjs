<h1 align="center">
  <a href="https://patryk-hd.github.io/etjs/"><img src="docs/banner.jpg" width="820" alt="etjs: Enemy Territory in your browser, 1v1 to 6v6 with friends"></a>
</h1>

<p align="center">
  <b>Wolfenstein: Enemy Territory in your browser.</b><br>
  Create a room, send the link, play 1v1 to 6v6 with friends. No install, no account, no server.
</p>

<p align="center">
  <a href="https://patryk-hd.github.io/etjs/room/"><img alt="Create a room" src="https://img.shields.io/badge/%E2%96%B6%20Create%20a%20room-f2b346?style=for-the-badge"></a>
  <a href="https://patryk-hd.github.io/etjs/"><img alt="Website" src="https://img.shields.io/badge/Website-393225?style=for-the-badge"></a>
  <a href="docs/HOSTING.md"><img alt="Hosting and lag" src="https://img.shields.io/badge/Hosting%20and%20lag-393225?style=for-the-badge"></a>
  <a href="docs/DEVLOG.md"><img alt="Dev log" src="https://img.shields.io/badge/Dev%20log-393225?style=for-the-badge"></a>
  <a href="https://ko-fi.com/patrykhd"><img alt="Buy me a coffee on Ko-fi" src="https://img.shields.io/badge/Buy%20me%20a%20coffee-812b21?style=for-the-badge&logo=kofi&logoColor=efe1c6"></a>
</p>

<p align="center">
  <img alt="License: GPL-3.0-or-later" src="https://img.shields.io/badge/license-GPL--3.0--or--later-90734a?style=flat-square&labelColor=25241c">
  <img alt="ET: Legacy v2.86.2" src="https://img.shields.io/badge/ET%3A%20Legacy-v2.86.2-655842?style=flat-square&labelColor=25241c">
  <img alt="Status: early" src="https://img.shields.io/badge/status-early%20access-a03a29?style=flat-square&labelColor=25241c">
</p>

---

etjs runs the ET: Legacy engine in the browser, both the game and its server. A match runs in the browser of the player who creates the room, and friends connect straight to it.

> [!IMPORTANT]
> **Rooms are new and need testers.** So far they have been played at home, not yet across the internet or with full teams. Tell us how it goes: **Report a problem** on the website or in the game's **Room** panel needs no account and only the developer can read it. For a public discussion there are the [issues](https://github.com/patryk-hd/etjs/issues).

## Play

1. **Create a room** on the [website](https://patryk-hd.github.io/etjs/room/): choose 1v1 to 6v6 and a map.
2. **Send the link** to your friends (the Invite button copies it). They open it and pick a name.
3. **Press L** to pick a team and class, then **F3** when you are ready. The match starts when everyone is.

Stopwatch: both teams attack once, and the faster attack wins. The six original maps are there: Radar, Oasis, Gold Rush, Battery, Fuel Dump and Rail Gun.

You need a desktop or laptop with a current browser, best Chrome or Edge. The first visit downloads the original game files once (228 MB, from ET: Legacy's mirror, after you accept id Software's license). After that a match opens in a few seconds.

## Who should host?

Everyone's game goes through the player who created the room, so pick that player with care:

1. **The best line:** a network cable, not Wi-Fi, and 5 Mbit/s of upload or more.
2. **The most central place:** delay grows with distance to the host.
3. **A fast computer** with Chrome or Edge, plugged in.

While hosting, keep the tab open and stop VPNs, downloads and streams at home. The host has no delay of their own, so for a fair match let someone who only watches host, or take turns.

**Everyone:** network cable or 5 GHz Wi-Fi close to the router, other tabs closed, full screen (Alt+Enter). The room shows how far the host is before you join: under 50 ms is great.

**Felt lag?** Press Alt+L in that moment. Afterwards the host saves a match report (**Room** button) with everyone's frame rates and delays. [What is in it](docs/HOSTING.md#match-reports-find-out-why-it-lagged)

The full guide, with what to do when someone can't connect: **[Host a match with the least lag](docs/HOSTING.md)**.

## Match controls

The rules are ET: Legacy's competition rules, based on ETPro's, with their controls:

- **F3** ready, **F4** not ready. **F1** votes yes, **F2** no.
- **Votes:** another map, restart the round, start the match over, swap sides, coin toss, time limit, give up the round, kick, mute. More than half of the players must agree.
- **Pauses:** `/pause` and `/unpause`, a few times for each team.
- **The host is the referee**, without a vote: warn, mute, move or remove a player, lock the teams or the room, pause, force the start, restart, swap sides, next map and team size. Nobody can vote the host out.

The common ones are behind the **Room** button above the game. [The full list](docs/HOSTING.md#match-controls)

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

## How it works

```
 host's browser                                        friend's browser
┌───────────────────────────────┐                     ┌──────────────────┐
│ worker: dedicated server      │  WebRTC, directly   │ etl.wasm         │
│         + qagame              │◄───────────────────►│ (the game)       │
│ page:   etl.wasm (the game)   │                     └────────┬─────────┘
└───────────────┬───────────────┘                              │
                └───────► public Nostr relays ◄────────────────┘
                     encrypted connection details only
```

- **Engine**: [ET: Legacy](https://github.com/etlegacy/etlegacy) 2.86.2 as a git submodule (`engine/etlegacy`, branch [`etjs/wasm`](https://github.com/patryk-hd/etlegacy/tree/etjs/wasm) of our fork) with a small Emscripten port. It draws with WebGL 2 and plays sound from its own audio thread.
- **The match** is ET: Legacy's dedicated server, compiled to WebAssembly. It runs in a worker of the host's tab, so drawing and the match don't hold each other up.
- **The link** holds the room's code after `#`, so no web server sees it. The code encrypts the connection details (AES-GCM) that both sides exchange through a few free public relays ([config.js](web/public/config.js)).
- **The game** then goes straight between the players over WebRTC, unordered and without resending, like UDP. Some networks refuse such connections. A TURN server can be added in `config.js`; none is set.
- **Who gets in**: only people with the link ([details](docs/HOSTING.md#who-can-get-in)). Messages that someone copies from the relays and sends again are ignored, and nobody can take another player's place: each browser signs with a key of its own.
- **Trust**: players can see each other's internet address, and the host could cheat, so play with people you know. The browser only runs game code shipped with etjs.
- **The room** ends when the host closes the tab. After a reload it opens again and everyone rejoins.

etjs does not include Enemy Territory's game data.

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

The **[step-by-step guide](docs/GETTING-STARTED.md)** has everything. The short version needs the [Emscripten SDK](https://emscripten.org/docs/getting_started/downloads.html) (tested with 7.0.5), CMake, Ninja and Node.js 20+.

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

Open http://127.0.0.1:8080/room/.

## Contributing

Issues and pull requests are welcome. Engine changes are kept small and upstream-friendly, so they can go back to ET: Legacy. Gameplay changes and cheat tooling are out of scope.

## Support

etjs is free, with no ads and no tracking. If you enjoy it, you can [buy me a coffee on Ko-fi](https://ko-fi.com/patrykhd). Testing with friends and reporting what went wrong helps just as much.

## License

etjs is free software under the **GNU General Public License v3.0 or later**: see [LICENSE](LICENSE). The ET: Legacy engine is GPL-3.0 with the Wolfenstein: Enemy Territory additional terms ([engine/etlegacy/COPYING.txt](engine/etlegacy/COPYING.txt)). See [NOTICE](NOTICE) for attributions.

Wolfenstein and Enemy Territory are trademarks of their respective owners. etjs is an independent community project, not affiliated with or endorsed by id Software, ZeniMax Media, Bethesda, Microsoft, Splash Damage or the ET: Legacy team.
