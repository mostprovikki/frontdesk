#!/usr/bin/env bash
# Asks once for the device key that the Bark app shows for our own push server, hidden, and puts
# it where it is needed: this Mac's profile config (bark.server, bark.deviceKey) and the alert
# settings of the server's shared Caddy (~/edge/.env).
# usage: bark-key.sh <ssh host>
# The key and the bark prefix are never printed and never an argument of a command.
set -euo pipefail

[ "$#" -eq 1 ] && [ -n "$1" ] || { echo "usage: bark-key.sh <ssh host>" >&2; exit 2; }

# Runs on the server, with the key on its input. Answers with the push address. It checks first
# and writes last.
REMOTE='
set -euo pipefail
umask 077
IFS= read -r key
get() { sed -n "s/^$1=//p" "$HOME/frontdesk/.env" 2>/dev/null | head -n1; }
push="$(get PUSH_NAME)" || push=""
prefix="$(get BARK_PREFIX)" || prefix=""
[ -n "$push" ] && [ -n "$prefix" ] || { echo "bark-key.sh: ~/frontdesk/.env has no push name or prefix. Run deploy.sh first." >&2; exit 10; }
[ -d "$HOME/edge" ] || { echo "bark-key.sh: the shared Caddy is not set up on the server." >&2; exit 12; }
printf "ALERT_WEBHOOK_URL=http://frontdesk-bark:8080/%s/push\nALERT_CONTAINER=frontdesk-bark-1\nALERT_DEVICE_KEY=%s\n" "$prefix" "$key" > "$HOME/edge/.env.new"
mv "$HOME/edge/.env.new" "$HOME/edge/.env"
printf "https://%s/%s\n" "$push" "$prefix"
'

# Two lines on its input: the push address, then the key.
WRITE_JS='
const fs = require("fs");
const file = process.argv[1];
const [server, deviceKey] = fs.readFileSync(0, "utf8").split("\n");
const c = JSON.parse(fs.readFileSync(file, "utf8"));
c.bark = { ...c.bark, server, deviceKey };
fs.writeFileSync(file + ".tmp", JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
fs.renameSync(file + ".tmp", file);
'

cfg="${FRONTDESK_HOME:-$HOME/.frontdesk}/personal/config.json"
[ -f "$cfg" ] || { echo "bark-key.sh: $cfg is missing. Run: node bin/frontdesk.mjs status" >&2; exit 1; }

IFS= read -rsp "Bark device key (hidden): " key || true
echo
[[ "$key" =~ ^[A-Za-z0-9]{10,64}$ ]] || { echo "bark-key.sh: that is not a device key. It is letters and digits only: the last part of the address the app copies." >&2; exit 1; }

address="$(ssh "$1" "$REMOTE" <<<"$key")" || { echo "bark-key.sh: the server did not take it. Nothing was changed on this Mac." >&2; exit 1; }
[[ "$address" =~ ^https://[A-Za-z0-9.-]+/[A-Za-z0-9]+$ ]] || { echo "bark-key.sh: the server gave no push address. Nothing was changed on this Mac." >&2; exit 1; }
printf '%s\n%s\n' "$address" "$key" | node -e "$WRITE_JS" "$cfg"
echo "bark-key.sh: the key is in this Mac's profile config and in the server's alert settings."
