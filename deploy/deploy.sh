#!/usr/bin/env bash
# Ships relay/ and deploy/ (tracked files only) to the server and starts the three services.
# usage: deploy.sh <ssh host> <relay name> <push name> <page origin>
# Run again to update. Docker is never installed here.
set -euo pipefail

USAGE="usage: deploy.sh <ssh host> <relay name> <push name> <page origin, e.g. https://page.example.org>"

# The config step. It runs with node: here in a test, in the relay's own image on the server.
# It sets three keys and leaves every other key (the tokens) as it is.
MERGE_JS='
const fs = require("fs");
const [file, origin] = process.argv.slice(1);
if (!/^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(origin)) { console.error("page origin must be scheme and host only, e.g. https://page.example.org"); process.exit(1); }
let c = {};
try { c = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { if (e.code !== "ENOENT") { console.error("config.json is not readable: " + e.message); process.exit(1); } }
c.allowOrigin = origin; c.listen = "0.0.0.0"; c.trustProxy = true;
fs.writeFileSync(file + ".tmp", JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
fs.renameSync(file + ".tmp", file);
'
merge_config() { node -e "$MERGE_JS" "$1" "$2"; }

# Runs on the server. Stops on missing Docker, or on a busy 80 or 443 that is not our own caddy.
PREFLIGHT='
command -v docker >/dev/null 2>&1 || { echo "Docker is not installed on the server. Install it yourself, then run this again." >&2; exit 10; }
docker compose version >/dev/null 2>&1 || { echo "The docker compose plugin is missing on the server." >&2; exit 10; }
if docker ps --format "{{.Names}}" | grep -q "^frontdesk-caddy-1$"; then exit 0; fi
for p in 80 443; do
  if command -v ss >/dev/null 2>&1; then busy=$(ss -ltnH 2>/dev/null | awk -v p=":$p" "\$4 ~ p\"\$\" {n++} END {print n+0}")
  else busy=$(netstat -ltn 2>/dev/null | awk -v p=":$p" "\$4 ~ p\"\$\" {n++} END {print n+0}"); fi
  [ "$busy" = 0 ] || { echo "Port $p is already in use on the server. Free it, then run this again." >&2; exit 11; }
done
'

main() {
  [ "$#" -eq 4 ] || { echo "$USAGE" >&2; exit 2; }
  local host="$1" relay="$2" push="$3" origin="${4%/}"
  [ -n "$host" ] && [ -n "$relay" ] && [ -n "$push" ] && [ -n "$origin" ] || { echo "$USAGE" >&2; exit 2; }
  case "$relay$push" in *[!A-Za-z0-9.-]*) echo "deploy.sh: host names hold letters, digits, dots and dashes only" >&2; exit 2 ;; esac
  [[ "$origin" =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || { echo "deploy.sh: page origin must be scheme and host only" >&2; exit 2; }

  local repo; repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  cd "$repo"
  # shellcheck disable=SC1091
  . deploy/versions.env

  echo "1/6 checking the server (Docker, ports 80 and 443)"
  ssh "$host" "bash -s" <<<"$PREFLIGHT"

  echo "2/6 shipping tracked files of relay/ and deploy/"
  ssh "$host" 'mkdir -p ~/frontdesk && rm -rf ~/frontdesk/relay ~/frontdesk/deploy'
  git archive HEAD relay deploy | ssh "$host" 'tar -x -C ~/frontdesk'

  echo "3/6 writing the relay's config in its data volume"
  ssh "$host" "docker volume create frontdesk-relay-data >/dev/null && docker run --rm --user 0 -v frontdesk-relay-data:/data --entrypoint chown '$NODE_IMAGE' 1000:1000 /data"
  ssh "$host" "docker run --rm -i --user 1000:1000 -v frontdesk-relay-data:/data '$NODE_IMAGE' node -e \"\$(cat)\" /data/config.json '$origin'" <<<"$MERGE_JS"

  echo "4/6 writing ~/frontdesk/.env (the bark prefix is made once and kept)"
  ssh "$host" "bash -s -- '$relay' '$push'" <<'REMOTE'
set -euo pipefail
cd ~/frontdesk
prefix=""
[ -f .env ] && prefix="$(sed -n 's/^BARK_PREFIX=//p' .env | head -n1)"
[ -n "$prefix" ] || prefix="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
umask 077
{ cat deploy/versions.env; echo "RELAY_NAME=$1"; echo "PUSH_NAME=$2"; echo "BARK_PREFIX=$prefix"; } > .env.new
mv .env.new .env
REMOTE

  # The relay's files and the Caddyfile are bind mounts, so compose sees no change in them:
  # without --force-recreate a second deploy would leave the old code running.
  echo "5/6 starting the services"
  ssh "$host" 'cd ~/frontdesk && docker compose --env-file .env -f deploy/compose.yaml up -d --pull always --force-recreate'

  echo "6/6 waiting for https://$relay/healthz"
  local i
  for i in $(seq 1 60); do
    if curl -fsS -o /dev/null "https://$relay/healthz" 2>/dev/null; then
      echo "deploy.sh: the relay answers over https."
      echo "Next, the broker's token into this Mac's profile: deploy/token.sh $host"
      echo "Push address prefix: ssh $host \"sed -n 's/^BARK_PREFIX=//p' ~/frontdesk/.env\""
      return 0
    fi
    sleep 5
  done
  echo "deploy.sh: https://$relay/healthz did not answer in 5 minutes. Read: ssh $host 'cd ~/frontdesk && docker compose --env-file .env -f deploy/compose.yaml logs --tail 50'" >&2
  exit 1
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; fi
