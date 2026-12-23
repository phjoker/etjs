# Contribute to etjs

Thank you for helping. You don't have to write code: **playing with friends and
telling us how it went is what etjs needs most.**

## Tell us what went wrong

- **Without an account:** choose **Report a problem** on the
  [website](https://patryk-hd.github.io/etjs/) or in the game's **Room** panel.
  Only the developer can read it.
- **In public:** open an [issue](https://github.com/patryk-hd/etjs/issues/new/choose).
- **It lagged?** Press Alt+L in that moment and add the host's
  [match report](docs/HOSTING.md#match-reports-find-out-why-it-lagged). It has
  soldier names in it, so look at it before you post it in public.
- **A security hole?** Please not in an issue: see [SECURITY.md](SECURITY.md).

## Change the code

1. Build it with the [step-by-step guide](docs/GETTING-STARTED.md). For the website
   and the tests alone, Node.js 22 and `npm install` are enough.
2. For anything larger than a fix, open an issue first, so nobody works for nothing.
   The [backlog](docs/BACKLOG.md) has ideas, the [dev log](docs/DEVLOG.md) what was
   tried and measured before.
3. Run the tests:

   ```bash
   npm test
   ```

   Did you change how rooms connect? Then this too. It plays an unfriendly guest in
   three Chromes for 45 seconds and needs the built client and your own copy of the
   game files (`ETJS_DATA_DIR`):

   ```bash
   node scripts/attack-test.mjs
   ```

4. Open a pull request that says what changes for players and how you checked it,
   with the browser and computer you used.

## What fits

- **The game stays as it was.** No gameplay changes, and nothing that helps cheating.
- **Engine changes are small** and go to the
  [`etjs/wasm`](https://github.com/patryk-hd/etlegacy/tree/etjs/wasm) branch of our ET:
  Legacy fork, written so that they could go back to ET: Legacy.
- **The website is plain HTML, CSS and JavaScript**: no framework, no build step, no
  tracking. The published pages allow no inline scripts or styles.
- **No game files in the repository**, not even parts of them. Pictures and sounds must
  be free to use, with their source in [NOTICE](NOTICE).
- **Numbers say how they were measured:** computer, browser, players, date.

Contributions are licensed like the rest of etjs, under the
[GPL-3.0-or-later](LICENSE).
