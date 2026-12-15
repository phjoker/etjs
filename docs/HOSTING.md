# Host etjs on a server

One small server runs everything: the website, the server list, the gateway to
the game servers and the map download proxy. It doesn't need the game files:
each player's browser downloads those itself.

> The installer and the image are new and haven't been run on a real server
> yet. Please report problems in the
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

**Oracle Cloud's free tier** fits: an *Ampere A1* instance with the Ubuntu
image. Open the ports in the console too: *Networking > Virtual cloud networks
> your network > Security lists > Default*, add ingress rules from `0.0.0.0/0`
for TCP 80 and 443. Oracle may reclaim free servers that stay nearly idle for a
week; check its current terms.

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

`ghcr.io/patryk-hd/etjs` is built by the *Image* workflow for x86 and ARM. After
its first run, make the package public once (*your GitHub profile > Packages >
etjs > Package settings > Change visibility*), or servers can't download it.

To try it on your own computer:

```bash
docker run --rm -p 127.0.0.1:8080:8080 ghcr.io/patryk-hd/etjs
```

Then open http://127.0.0.1:8080. The settings are in the
[README](../README.md#configuration).

## Game files

Players' browsers download the unmodified packs from `mirror.etlegacy.com` by
default: 228 MB per player, once. The ET: Legacy team agreed to etjs pointing
there (December 2026). `ETJS_GAME_FILES_URL` in `/opt/etjs/.env` points them to another
site that has `etmain/pak0.pk3`-`pak2.pk3` and allows cross-origin requests.
