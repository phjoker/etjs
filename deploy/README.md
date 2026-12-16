# etjs on a server (backlog)

> **You don't need this to play.** Rooms run in the players' browsers and work on
> the website as it is. This setup joins public ET: Legacy servers, which is on
> the [backlog](../docs/BACKLOG.md): it works, but isn't being developed now.

One small server runs everything: the website, the server list, the gateway to
the game servers and the map download proxy. It doesn't need the game files:
each player's browser downloads those itself.

> The image passes its automatic checks, but the installer is new and hasn't
> been run on a real server yet. Please report problems in the
> [issues](https://github.com/patryk-hd/etjs/issues).

## What you need

- A server with a public IPv4 address, running Ubuntu or Debian, x86 or ARM.
  One core and 1 GB of memory should be plenty.
- TCP ports **80** and **443** open.
- Optional: a domain name that points at the server. Without one, the installer
  uses a free `<your-ip>.sslip.io` name.

Traffic: the game itself is small (very roughly 35 MB per player per hour).
Maps that players download on the way into a server pass through yours, often
hundreds of MB per new player, so prefer a provider with generous traffic.

### Oracle Cloud's free tier

As of December 2026, Oracle's
[Always Free allowance](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm)
includes ARM servers with up to 2 cores and 12 GB of memory in total, and 10 TB
of outbound traffic a month. That is plenty.

1. Sign up, and pick a *home region* close to your players. Free servers only
   exist in that region.
2. *Compute > Instances > Create instance*: image *Canonical Ubuntu*, shape
   *Ampere VM.Standard.A1.Flex* with 1 core and 2 GB.
3. In the network part, create a new network with a *public* subnet and assign a
   public IPv4 address. Download the SSH private key.
4. *Networking > Virtual cloud networks > your network > Security lists >
   Default*: add ingress rules from `0.0.0.0/0` for TCP 80 and 443.
5. Connect with `ssh -i <key file> ubuntu@<public ip>`.

"Out of host capacity" means the region has no free ARM servers right now: try
another availability domain or try later. Oracle may also reclaim a free server
whose processor, network and memory use all stay under 20% for 7 days, which is
possible while few people play.

## Install

On the server:

```bash
curl -fsSL https://raw.githubusercontent.com/patryk-hd/etjs/main/deploy/install.sh -o install.sh
```

```bash
sudo bash install.sh
```

With your own domain:

```bash
sudo bash install.sh --domain play.example.org
```

It installs Docker if needed, puts the setup in `/opt/etjs`, gets an https
certificate and prints the address to play at.

**Update:** run `sudo bash install.sh` again. It keeps your settings.
**Logs:** `cd /opt/etjs && sudo docker compose logs -f`.
**Remove:** `cd /opt/etjs && sudo docker compose down -v`.

## Use it from a website on another host

The website can stay on GitHub Pages and only use your server for the live
parts. Both sides must know each other:

1. On the server, allow the website (its address without a path):

   ```bash
   sudo bash install.sh --allow-site https://patryk-hd.github.io
   ```

2. In the GitHub repository, under *Settings > Secrets and variables > Actions >
   Variables*, add `ETJS_RELAY_URL` with the server's address, e.g.
   `https://play.example.org`.
3. Run the *Pages* workflow (*Actions > Pages > Run workflow*). It builds the
   client and publishes the playable site.

Remove the variable and run it again to go back to the plain home page.

## The image

`ghcr.io/patryk-hd/etjs` is built by the *Image* workflow for x86 and ARM, and
anyone can download it. If you build it in your own fork and servers can't
download it, make the package public (*your GitHub profile > Packages > etjs >
Package settings > Change visibility*).

To try it on your own computer:

```bash
docker run --rm -p 127.0.0.1:8080:8080 ghcr.io/patryk-hd/etjs
```

Then open http://127.0.0.1:8080. The settings are in the
[guide](../docs/GETTING-STARTED.md#settings).

## Game files

Players' browsers download the unmodified packs from `mirror.etlegacy.com` by
default: 228 MB per player, once. The ET: Legacy team agreed to etjs pointing
there (December 2026). `ETJS_GAME_FILES_URL` in `/opt/etjs/.env` points them to another
site that has `etmain/pak0.pk3`-`pak2.pk3` and allows cross-origin requests.
