#!/usr/bin/env bash
# Ships relay/ and deploy/ (tracked files only) to the server, starts the two services, and gives
# their site file to the server's shared Caddy (the repo vps-edge; ~/edge on the server).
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

# Runs on the server. Stops on missing Docker, and when the server's shared Caddy is not set up:
# it holds 80 and 443, and this app only hands it a site file.
PREFLIGHT='
command -v docker >/dev/null 2>&1 || { echo "Docker is not installed on the server. Install it yourself, then run this again." >&2; exit 10; }
docker compose version >/dev/null 2>&1 || { echo "The docker compose plugin is missing on the server." >&2; exit 10; }
[ -x "$HOME/edge/add-site" ] || { echo "The shared Caddy is not set up on the server: ~/edge/add-site is missing. Set it up first (edge.sh in the vps-edge repo), then run this again." >&2; exit 12; }
docker network inspect edge >/dev/null 2>&1 || { echo "The shared Caddy is not set up on the server: the network edge is missing. Set it up first (edge.sh in the vps-edge repo), then run this again." >&2; exit 12; }
'

# Runs on the server, where the bark prefix lives: fills the three names into the site file and
# gives it to the shared Caddy. Nothing of it is printed.
SITE_REMOTE='
set -euo pipefail
cd "$HOME/frontdesk"
get() { sed -n "s/^$1=//p" .env | head -n1; }
relay="$(get RELAY_NAME)"; push="$(get PUSH_NAME)"; prefix="$(get BARK_PREFIX)"
[ -n "$relay" ] && [ -n "$push" ] && [ -n "$prefix" ] || { echo "~/frontdesk/.env lacks a name or the bark prefix: the site was not sent." >&2; exit 1; }
sed -e "s|__RELAY_NAME__|$relay|g" -e "s|__PUSH_NAME__|$push|g" -e "s|__BARK_PREFIX__|$prefix|g" deploy/site.caddy | "$HOME/edge/add-site" frontdesk
'
send_site() { ssh "$1" "bash -s" <<<"$SITE_REMOTE"; }

# The address a name points at, or nothing.
resolve() { dig +short "$1" A 2>/dev/null | grep -E "^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$" | head -n1 || true; }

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

  # A site whose name points elsewhere fails its certificate, and failed attempts are held back
  # for an hour. So the names are checked before anything is shipped.
  echo "1/7 checking the two names"
  local a b; a="$(resolve "$relay")"; b="$(resolve "$push")"
  [ -n "$a" ] && [ -n "$b" ] || { echo "deploy.sh: $relay or $push does not resolve yet. Point both names at the server, then run this again." >&2; exit 1; }
  [ "$a" = "$b" ] || { echo "deploy.sh: $relay and $push point at different addresses ($a and $b). Both must be the server's." >&2; exit 1; }

  echo "2/7 checking the server (Docker, the shared Caddy)"
  ssh "$host" "bash -s" <<<"$PREFLIGHT"

  echo "3/7 shipping tracked files of relay/ and deploy/"
  ssh "$host" 'mkdir -p ~/frontdesk && rm -rf ~/frontdesk/relay ~/frontdesk/deploy'
  git archive HEAD relay deploy | ssh "$host" 'tar -x -C ~/frontdesk'

  echo "4/7 writing the relay's config in its data volume"
  ssh "$host" "docker volume create frontdesk-relay-data >/dev/null && docker run --rm --user 0 -v frontdesk-relay-data:/data --entrypoint chown '$NODE_IMAGE' 1000:1000 /data"
  ssh "$host" "docker run --rm -i --user 1000:1000 -v frontdesk-relay-data:/data '$NODE_IMAGE' node -e \"\$(cat)\" /data/config.json '$origin'" <<<"$MERGE_JS"

  echo "5/7 writing ~/frontdesk/.env (the bark prefix is made once and kept)"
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

  # The relay's files are a bind mount, so compose sees no change in them: without
  # --force-recreate a second deploy would leave the old code running.
  echo "6/7 starting the services"
  ssh "$host" 'cd ~/frontdesk && docker compose --env-file .env -f deploy/compose.yaml up -d --pull always --force-recreate'

  echo "7/7 giving the site to the shared Caddy, then waiting for https://$relay/healthz"
  send_site "$host"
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
