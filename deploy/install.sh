#!/usr/bin/env bash
# Set up a public etjs server on a fresh Ubuntu or Debian machine (x86 or ARM).
#
#   sudo bash install.sh [--domain play.example.org] [--allow-site https://you.github.io]
#
# Without --domain it uses <your-ip>.sslip.io, a free name that points at the
# server's address. --allow-site lets a website on another host use this
# server (see deploy/README.md). Run it again to update or change the options.
set -Eeuo pipefail

DIR=/opt/etjs
SOURCE="${ETJS_DEPLOY_SOURCE:-https://raw.githubusercontent.com/patryk-hd/etjs/main/deploy}"
DOMAIN=""
SITES=""

fail() { echo "error: $*" >&2; exit 1; }

while (($#)); do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 || fail "--domain needs a name" ;;
    --allow-site) SITES="${SITES:+$SITES,}${2:-}"; shift 2 || fail "--allow-site needs an address" ;;
    *) fail "unknown option $1" ;;
  esac
done

[[ $EUID -eq 0 ]] || fail "run this with sudo"
command -v curl >/dev/null || { apt-get update && apt-get install -y curl ca-certificates; }

# keep earlier choices when run again without options
if [[ -f "$DIR/.env" ]]; then
  [[ -n "$DOMAIN" ]] || DOMAIN="$(sed -n 's/^ETJS_DOMAIN=//p' "$DIR/.env")"
  [[ -n "$SITES" ]] || SITES="$(sed -n 's/^ETJS_ALLOWED_ORIGINS=//p' "$DIR/.env")"
fi
if [[ -z "$DOMAIN" ]]; then
  IP="$(curl -4fsS --max-time 15 https://checkip.amazonaws.com | tr -d '[:space:]')" || fail "could not find this server's address; use --domain"
  [[ "$IP" =~ ^[0-9]+(\.[0-9]+){3}$ ]] || fail "unexpected address '$IP'; use --domain"
  DOMAIN="${IP//./-}.sslip.io"
fi
[[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || fail "bad domain '$DOMAIN' (just the name, without https://)"
[[ -z "$SITES" || "$SITES" =~ ^https://[A-Za-z0-9.:-]+(,https://[A-Za-z0-9.:-]+)*$ ]] \
  || fail "--allow-site takes an address like https://you.github.io, without a path"

if ! docker compose version >/dev/null 2>&1; then
  echo "Installing Docker (get.docker.com)..."
  script="$(mktemp)"
  curl -fsSL https://get.docker.com -o "$script"
  sh "$script"
  rm -f "$script"
fi

mkdir -p "$DIR"
for file in compose.yml Caddyfile; do
  curl -fsSL "$SOURCE/$file" -o "$DIR/$file"
done
# keep other settings (ETJS_IMAGE, ETJS_GAME_FILES_URL) someone added by hand
touch "$DIR/.env"
sed -i '/^ETJS_DOMAIN=/d; /^ETJS_ALLOWED_ORIGINS=/d' "$DIR/.env"
printf 'ETJS_DOMAIN=%s\nETJS_ALLOWED_ORIGINS=%s\n' "$DOMAIN" "$SITES" >> "$DIR/.env"

cd "$DIR"
docker compose pull
docker compose up -d --remove-orphans

echo "Waiting for https://$DOMAIN ..."
for _ in $(seq 30); do
  if curl -fsS --max-time 5 -o /dev/null "https://$DOMAIN/config.js" 2>/dev/null; then
    echo "etjs is running: https://$DOMAIN"
    exit 0
  fi
  sleep 3
done
cat >&2 <<MSG
etjs started, but https://$DOMAIN doesn't answer yet. Usually ports 80 and 443
are still closed in your provider's firewall (on Oracle Cloud: the subnet's
security list). Open them; the certificate then arrives by itself within minutes.
Logs: cd $DIR && docker compose logs
MSG
exit 1
