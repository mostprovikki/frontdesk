#!/usr/bin/env bash
# Reads the relay's broker token on the server and writes it, with the relay's address, into the
# profile config on this Mac (relay.url and relay.brokerToken; every other key stays).
# usage: token.sh <ssh host>
# The token is never printed and never an argument of a command: it is held in one variable and
# goes to the writer on its input.
set -euo pipefail

USAGE="usage: token.sh <ssh host>"

# Runs on the server. Two lines come back: the relay's name, then its broker token.
read -r -d '' REMOTE <<'EOF' || true
set -euo pipefail
img="$1"
name="$(sed -n 's/^RELAY_NAME=//p' "$HOME/frontdesk/.env" 2>/dev/null | head -n1)"
[ -n "$name" ] || { echo "token.sh: no RELAY_NAME in ~/frontdesk/.env on the server. Run deploy.sh first." >&2; exit 10; }
printf '%s\n' "$name"
docker run --rm --user 1000:1000 -v frontdesk-relay-data:/data:ro "$img" node -e '
const c = JSON.parse(require("fs").readFileSync("/data/config.json", "utf8"));
if (!c.brokerToken) { console.error("token.sh: the relay has made no broker token yet. Is it running?"); process.exit(11); }
console.log(c.brokerToken);
'
EOF

# Runs here. Reads the two lines on its input and writes the profile config; a wrong answer
# changes nothing.
WRITE_JS='
const fs = require("fs");
const path = require("path");
const file = process.argv[1];
const lines = fs.readFileSync(0, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
const [name, token] = lines;
if (lines.length !== 2 || !/^[A-Za-z0-9.-]+$/.test(name) || !/^[A-Za-z0-9_-]{16,200}$/.test(token)) {
  console.error("token.sh: the server did not answer with a relay name and a token. Nothing was written.");
  process.exit(1);
}
let c = {};
try { c = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) {
  if (e.code !== "ENOENT") { console.error("token.sh: " + file + " is not readable as JSON: " + e.message); process.exit(1); }
}
const relay = c.relay && typeof c.relay === "object" && !Array.isArray(c.relay) ? c.relay : {};
c.relay = { ...relay, url: "https://" + name, brokerToken: token };
fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
fs.writeFileSync(file + ".tmp", JSON.stringify(c, null, 2) + "\n", { mode: 0o600 });
fs.renameSync(file + ".tmp", file);
fs.chmodSync(file, 0o600);
console.log("token.sh: relay.url is https://" + name + ", and relay.brokerToken is set, in " + file);
'

main() {
  [ "$#" -eq 1 ] && [ -n "$1" ] || { echo "$USAGE" >&2; exit 2; }
  local host="$1" here cfg answer
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  # shellcheck disable=SC1091
  . "$here/versions.env"
  cfg="${FRONTDESK_HOME:-$HOME/.frontdesk}/personal/config.json"
  # The whole answer first: an ssh that fails writes nothing, whatever it printed.
  answer="$(ssh "$host" "bash -s -- $(printf '%q' "$NODE_IMAGE")" <<<"$REMOTE")" \
    || { echo "token.sh: could not read the relay's config on $host. Nothing was written." >&2; exit 1; }
  # printf is a shell builtin, so the token is in no command line.
  printf '%s\n' "$answer" | node -e "$WRITE_JS" "$cfg"
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then main "$@"; fi
