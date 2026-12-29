#!/usr/bin/env bash
# A relay of their own for one more person, on the server that runs yours. One relay serves one Mac
# and one phone, so a second person never shares yours: this one has its own name, data and token.
# usage: guest.sh <ssh host> <person> <relay name> <page origin>
#        guest.sh --remove <ssh host> <person>
# Run again to update it. It writes the person's invite to a file on this Mac and never prints it.
set -euo pipefail

usage() { echo "usage: guest.sh <ssh host> <person: a-z, 0-9> <relay name> <page origin, e.g. https://page.example.org>
       guest.sh --remove <ssh host> <person>" >&2; exit 2; }
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
invites="${FRONTDESK_HOME:-$HOME/.frontdesk}/invites"
person_ok() { [[ "$1" =~ ^[a-z][a-z0-9]{0,19}$ ]] || { echo "guest.sh: the person is one short word, a-z and 0-9" >&2; exit 2; }; }

if [ "${1:-}" = --remove ]; then
  [ "$#" -eq 3 ] && [ -n "$2" ] || usage
  person_ok "$3"
  # Their phone and Mac are cut off at once. The data volume holds only sealed messages and tokens.
  ssh "$2" "bash -s -- '$3'" <<'REMOTE'
set -euo pipefail
person="${1:?}"
dir="${HOME:?}/frontdesk-guests/${person:?}"
[ -f "$dir/.env" ] || { echo "guest.sh: there is no relay for $person on the server" >&2; exit 1; }
cd "$dir"
docker compose -p "frontdesk-$person" --env-file .env -f deploy/guest.yaml down --volumes </dev/null
rm -f "${HOME:?}/edge/sites/frontdesk-${person:?}.caddy"
cd "$HOME/edge" && docker compose --env-file versions.env exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile </dev/null
mv "$dir/.env" "$dir/.env.removed"
REMOTE
  rm -f "${invites:?}/${3:?}.txt"
  echo "guest.sh: the relay for $3 is gone, with its data and its invite."
  exit 0
fi

[ "$#" -eq 4 ] || usage
host="$1"; person="$2"; relay="$3"; origin="${4%/}"
[ -n "$host" ] && [ -n "$relay" ] || usage
person_ok "$person"
case "$relay" in *[!A-Za-z0-9.-]*) echo "guest.sh: a host name holds letters, digits, dots and dashes only" >&2; exit 2 ;; esac
[[ "$origin" =~ ^https://[A-Za-z0-9.-]+$ ]] || { echo "guest.sh: the page origin must be https and a host only" >&2; exit 2; }
cd "$repo"
# shellcheck disable=SC1091
. deploy/deploy.sh   # MERGE_JS, PREFLIGHT and resolve; its main does not run
# shellcheck disable=SC1091
. deploy/versions.env

echo "1/5 checking the name and the server"
[ -n "$(resolve "$relay")" ] || { echo "guest.sh: $relay does not resolve yet. Point it at the server, then run this again." >&2; exit 1; }
ssh "$host" "bash -s" <<<"$PREFLIGHT"
# A name that another site uses must not be taken over, the owner's own least of all.
ssh "$host" "bash -s -- '$relay' 'frontdesk-$person.caddy'" <<'REMOTE'
cd "$HOME/edge/sites" 2>/dev/null || exit 0
for f in *.caddy; do
  [ -f "$f" ] && [ "$f" != "$2" ] && grep -qF -- "$1 {" "$f" && { echo "guest.sh: $1 is already the name of another site on the server ($f)" >&2; exit 1; }
done
exit 0
REMOTE

echo "2/5 shipping the relay to ~/frontdesk-guests/$person"
git archive HEAD relay deploy/guest.yaml deploy/guest.caddy deploy/versions.env | ssh "$host" "mkdir -p ~/frontdesk-guests/$person && tar -x -C ~/frontdesk-guests/$person"
ssh "$host" "cd ~/frontdesk-guests/$person && umask 077 && { cat deploy/versions.env; echo 'GUEST=$person'; } > .env"

echo "3/5 writing its config"
volume="frontdesk-$person-data"
ssh "$host" "docker volume create $volume >/dev/null && docker run --rm --user 0 -v $volume:/data --entrypoint chown '$NODE_IMAGE' 1000:1000 /data"
ssh "$host" "docker run --rm -i --user 1000:1000 -v $volume:/data '$NODE_IMAGE' node -e \"\$(cat)\" /data/config.json '$origin'" <<<"$MERGE_JS"

echo "4/5 starting it and giving its site to the shared Caddy"
ssh "$host" "cd ~/frontdesk-guests/$person && docker compose -p frontdesk-$person --env-file .env -f deploy/guest.yaml up -d --pull always --force-recreate"
ssh "$host" "sed -e 's|__RELAY_NAME__|$relay|g' -e 's|__GUEST__|$person|g' ~/frontdesk-guests/$person/deploy/guest.caddy | ~/edge/add-site frontdesk-$person"
ready=""
for _ in $(seq 1 60); do
  if curl -fsS -o /dev/null "https://$relay/healthz" 2>/dev/null; then ready=1; break; fi
  sleep 5
done
[ -n "$ready" ] || { echo "guest.sh: https://$relay/healthz did not answer in 5 minutes." >&2; exit 1; }

echo "5/5 writing the invite"
READ_TOKEN='process.stdout.write(JSON.parse(require("fs").readFileSync("/data/config.json", "utf8")).brokerToken || "")'
mkdir -p "$invites"; chmod 700 "$invites"
# The token goes from the server into the writer's input. It is never printed and never an argument.
ssh "$host" "docker run --rm --user 1000:1000 -v $volume:/data:ro '$NODE_IMAGE' node -e '$READ_TOKEN'" </dev/null \
  | node --input-type=module -e '
import fs from "node:fs";
import { makeInvite } from "./src/setup.mjs";
const [relay, page, file] = process.argv.slice(1);
const line = makeInvite({ relay, page, token: fs.readFileSync(0, "utf8").trim() });
fs.writeFileSync(file, line + "\n", { mode: 0o600 }); fs.chmodSync(file, 0o600);
' "https://$relay" "$origin" "$invites/$person.txt"

echo "guest.sh: the relay for $person answers over https. Two things are left:"
echo "  1. Their page: deploy/page.sh https://$relay <out folder>, then upload that folder to $origin"
echo "  2. Their invite is in $invites/$person.txt. It is a secret: send it only to them, in a private message."
