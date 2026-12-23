# Host a match with the least lag

[etjs](../README.md) · [Run it yourself](GETTING-STARTED.md) · [Contribute](../CONTRIBUTING.md)

In etjs a match runs in the browser of the player who creates the room. Everyone
else connects straight to them. There is no server in between, so two things
decide how the match feels: **who hosts**, and **each player's own connection**.

## Who should create the room?

Pick the player with, in this order:

1. **The best line.** A network cable instead of Wi-Fi, and 5 Mbit/s of upload
   or more. The host sends the match to every player 40 times a second. Upload
   matters, download hardly does. We estimate 2 to 3 Mbit/s at most for a full
   6v6, and far less for small teams; the rest is headroom.
2. **The most central place.** Delay grows with distance. Players in London,
   Berlin and Warsaw? The one in Berlin hosts.
3. **A fast computer** with Chrome or Edge. The match itself needs little
   (about 4% of one core of an Apple M1 with two players), but the host usually
   plays on the same computer.

Not sure? Let two players try. Friends see their delay to the host on the room
page before they join, for example "24 ms to the host and back: great".

| To the host and back | How it feels |
| --- | --- |
| under 50 ms | great |
| 50 to 90 ms | good |
| 90 to 140 ms | playable, but aiming gets harder |
| over 140 ms | slow: try a host closer to you |

**The host has no delay of their own.** That is a small advantage, as with every
game hosted by a player. For a fair match, let someone who only watches create
the room (they simply don't pick a team), or take turns.

## While you host

- Keep the tab open. Closing it ends the room. After a reload the room opens
  again with the same link, and everyone rejoins, but the match starts over.
- Plug in the laptop, and stop it from going to sleep.
- Turn off VPNs, downloads, uploads, cloud backups and streams, and ask others in
  the house to wait with theirs.
- Use one window: the game in front, nothing heavy behind it.

## When you are done

Click **Room**, then **Leave the match** (or leave through the game's own menu).
The game, its sound, the match server and all connections stop, and you are back
on the room page.

If you host and friends are still in the match, you are asked first: the match
runs on your computer, so it needs your tab. **Back to the match** puts you back
in, **Close the room** ends it for everyone. Reopen the room later and players
who still have the page open come back by themselves.

## For every player

- Use a network cable, or 5 GHz Wi-Fi close to the router. Wi-Fi that drops
  packets feels worse than a longer distance.
- Use Chrome or Edge on a desktop or laptop, plugged in, with other tabs closed.
- Play in full screen (Alt+Enter). On a 120 Hz screen or faster the game draws
  more frames.
- Older computer? Set **Picture** to **Fastest** on the room page. If that page
  warns that the browser draws without your graphics card, turn on "Use graphics
  acceleration when available" in the browser's settings first. Nothing else
  makes such a difference.
- Open the room once before match night: the first visit downloads the original
  game files (228 MB). After that the game starts in a few seconds.

## Match reports: find out why it lagged

Every game notes how it runs, every 5 seconds: frame rate, delay, late and lost
updates, the kind of connection, computer and browser, and the game's own
warnings. With the soldier names these go to the host of the room and nobody
else, unless one of you adds them to a [problem report](#report-a-problem). Internet addresses, chat and the room's link are not in them. Who doesn't
want this unticks **Help find lag** on the room page.

1. **During the match**, press **Alt+L** (Option+L on a Mac) the moment something
   feels wrong. That marks the spot in the report.
2. **Afterwards, the host** clicks **Room**, then **Save report**. The last 10
   matches also stay on the room page, under **Match reports**.
3. Send that one file to whoever looks into it. It has everyone's numbers. If a
   player lost the connection, ask for their own file too: each browser keeps its
   own notes.

To read one: `node scripts/read-report.mjs etjs-match-….json` shows the moments
that stand out, `--all` everything.

## Report a problem

**Report a problem** is on the website's home page, on the room page, in the
**Room** panel during a match, and on messages about errors. No account needed.

- **What is in it:** what you write, your browser and graphics card, the game's last
  warnings and, if you leave the box ticked, the notes of your last match. **See
  exactly what is sent** shows all of it before you send.
- **What is not:** soldier names (they become "Player 1", "Player 2"), internet
  addresses and room links. What you write yourself is only searched for room links.
- **Who can read it:** only the developer of etjs. Your browser encrypts it, and the
  public relays that also connect the rooms keep it until it is collected. They see
  your internet address and the rough size, not the content. They are asked to delete
  it after 60 days.
- **An answer** is only possible if you leave a way to reach you.

Running your own copy of the site? `node scripts/problem-reports.mjs --new-key` makes
your key; put the public half into `reportsTo` in `web/public/config.js`, or leave that
empty to hide the button. Without options the script collects the new reports.

## If someone can't connect

A few networks, mostly at offices and schools and on mobile data, don't allow
direct connections between players. Try these, in this order:

1. Let another player create the room.
2. Turn off the VPN, or try another network.

## Try it by yourself

**On one computer:** create a room, then open the invite link in a second
*window* and put the two next to each other. A browser stops drawing a tab you
can't see, so with two tabs in one window the hidden player stands still until
you go back. Both windows use the same saved name: change one before you join.

**On two computers:** create the room on one and open the link on the other.
Each downloads the game files once. This is the better test, because the game
really travels over your network. Guest Wi-Fi often keeps computers apart; use
the normal one.

In both cases pick a team in each game (L), then press F3 in each.

## Who can get in?

Only someone with the link. The room's code is 16 random characters after the
`#`. Browsers don't send that part to web servers, and there are far too many
codes to guess. The computers find each other through public relays, which only
see encrypted messages and can't join or change them. The game itself goes
straight between the players, encrypted.

What to know:

- **The link is the key.** Anyone it is forwarded to can join, so send it in a
  private chat. If it got out, create a new room: it has a new link.
- **Players can see each other's internet address**, as with any direct
  connection. The relays also see the addresses of whoever uses them, and which of
  them meet in the same room, but not its link, names or anything in the match.
- **The host runs the match** and could cheat. Play with people you trust.

## Match controls

The rules are ET: Legacy's competition rules, which are based on ETPro's. Their
controls are all there. The **Room** button above the game has the common ones.

| What | Keys and commands | Who |
| --- | --- | --- |
| Ready, not ready | F3, F4 | every player; the match starts when all are ready |
| Vote yes, no | F1, F2 | players in a team; more than half must say yes |
| Pick a team and class | L | everyone |
| Pause, go on | `/pause`, `/unpause` | a team, a few times a match |
| Ready the whole team | `/readyteam` | players in a team |
| Lock the team | `/lock`, `/unlock` | players in a team |

**Votes** (Room button, Esc menu, or the console):

| Vote | Command |
| --- | --- |
| Change the map | `/callvote map oasis` (radar, oasis, goldrush, battery, fueldump, railgun) |
| Restart this round | `/callvote maprestart` |
| Start the match over | `/callvote matchreset` |
| Swap sides | `/callvote swapteams` |
| Coin toss | `/callvote cointoss` |
| Give up this round | `/callvote surrender` |
| Change the time limit | `/callvote timelimit 12` |
| Remove or mute a player | `/callvote kick <name>`, `/callvote mute <name>` |

In a 1v1 both players must agree. Votes are closed while the scores are shown
between rounds.

**The host doesn't need a vote** for the next map and the team size: use the Room
button.

## Your own config

On a computer, open **Your own config (.cfg)** on the room page and choose your `autoexec.cfg`
together with the files it uses (`exec`). `autoexec_medic.cfg`, `autoexec_axis.cfg` and the like
run when you change class or team, as in the desktop game.

- The files stay in your browser. They run each time the game starts, so they win over changes in
  the game's menu.
- **Left out:** window size, full screen, sound output, frame rate limits, network and server
  settings, and commands such as `connect`. The page lists them.
- **The competition rules still apply.** They set some values themselves, for example a field of
  view above 130. The page tells you which.
- Settings that only ETPro or another mod knows do nothing.
- **Save my config** gives you your current settings as a file, for another computer. **Remove**
  brings back the settings from before you loaded a config.

## The host is the referee

Whoever opened the room has the last word in a dispute, because the match runs on
their computer. Players see the host as a referee in the game. Nobody can vote
the host out, kick or mute them, and nobody else can become referee.

In the **Room** panel, choose a player:

| Button | What it does |
| --- | --- |
| Warn | everybody reads that the player was warned |
| Mute, Unmute | no chat and no votes for that player |
| To Axis, To Allies | puts the player in that team |
| Out of team | the player watches from now on, and can join a team again |
| Remove from room | ends the game and the connection; that browser tab can't come back |

Below are the buttons for the match: pause, resume, everyone ready (starts even if
someone isn't), restart the round, swap sides, start over, and lock the teams so
that nobody joins or changes sides.

**Lock the room** and nobody new can come in, even with the link. Players who were
already there can, for example after a reload. Someone you removed could still open
the link in a new tab, so lock the room as well if you want them to stay out.

The host can also use the game's console: `/ref help` lists everything, such as
`/ref mute <name>` or `/ref pause`.
