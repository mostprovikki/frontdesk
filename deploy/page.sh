#!/usr/bin/env bash
# Writes the phone page as a folder to upload to a static host.
# usage: page.sh <relay address> <out folder>
# The web folder is $FRONTDESK_WEB_DIR, else relay/web beside the repo root.
set -euo pipefail

usage() { echo "usage: page.sh <relay address, e.g. https://relay.example.com> <out folder>" >&2; exit 2; }
[ "$#" -eq 2 ] || usage
addr="${1%/}"; out="$2"
[ -n "$addr" ] && [ -n "$out" ] || usage
case "$addr" in
  https://*|http://localhost*|http://127.0.0.1*) ;;
  *) echo "page.sh: the relay address must start with https://" >&2; exit 1 ;;
esac
case "$addr" in
  *[[:space:]\"\\\|\&]*) echo "page.sh: the relay address has a character that is not allowed" >&2; exit 1 ;;
esac

here="$(cd "$(dirname "$0")" && pwd)"
web="${FRONTDESK_WEB_DIR:-$here/../relay/web}"
for f in index.html app.js seal.js look.js system.css icon.png; do
  [ -f "$web/$f" ] || { echo "page.sh: $web/$f is missing" >&2; exit 1; }
done
grep -q '__RELAY_ORIGIN__' "$web/index.html" || { echo "page.sh: index.html has no __RELAY_ORIGIN__ placeholder" >&2; exit 1; }

# The page is what the phone trusts, so it is built from committed files only: an edit not yet
# committed, or a break left behind by a killed break-it run, must not reach the phone.
if [ -z "${FRONTDESK_WEB_DIR:-}" ]; then
  dirty="$(git -C "$here/.." status --porcelain -- relay/web 2>/dev/null)" \
    || { echo "page.sh: $here/.. is not a git checkout, so the page's files cannot be checked against a commit" >&2; exit 1; }
  [ -z "$dirty" ] || { echo "page.sh: these files differ from the commit. Commit or restore them first:" >&2; echo "$dirty" >&2; exit 1; }
fi

# The build id. A static host may let the phone keep a file for a year, so a fix would never
# arrive: each build gets new addresses for its files, and the page compares its own id with the
# one in settings.json, which it always asks the host for.
for p in 'index.html:<meta name="build" content="">' 'index.html:href="system.css"' 'index.html:src="app.js"' 'index.html:href="icon.png"' "app.js:'./seal.js'"; do
  [ "$(grep -cF -- "${p#*:}" "$web/${p%%:*}")" = 1 ] || { echo "page.sh: ${p%%:*} has no single place for the build id: ${p#*:}" >&2; exit 1; }
done
# The page may not load look.js yet. Once app.js names it, that is one import the build id can reach.
if grep -qF 'look.js' "$web/app.js" && [ "$(grep -cF -- "'./look.js'" "$web/app.js")" != 1 ]; then
  echo "page.sh: app.js has no single place for the build id: './look.js'" >&2; exit 1
fi
id="$( { (cd "$web" && shasum -a 256 index.html app.js seal.js look.js system.css icon.png); echo "$addr"; } | shasum -a 256 | cut -c1-12)"

mkdir -p "$out"
for f in seal.js look.js system.css icon.png; do cp "$web/$f" "$out/$f"; done
sed -e "s|'./seal.js'|'./seal.js?v=$id'|" -e "s|'./look.js'|'./look.js?v=$id'|" "$web/app.js" > "$out/app.js"
sed -e "s|__RELAY_ORIGIN__|$addr|g" -e "s|<meta name=\"build\" content=\"\">|<meta name=\"build\" content=\"$id\">|" \
  -e "s|href=\"system.css\"|href=\"system.css?v=$id\"|" -e "s|src=\"app.js\"|src=\"app.js?v=$id\"|" -e "s|href=\"icon.png\"|href=\"icon.png?v=$id\"|" "$web/index.html" > "$out/index.html"
if grep -q '__RELAY_ORIGIN__' "$out/index.html"; then echo "page.sh: a placeholder is left in index.html" >&2; exit 1; fi
printf '{"relay":"%s","build":"%s"}\n' "$addr" "$id" > "$out/settings.json"
echo "page.sh: wrote $out (relay $addr). Upload that folder to the static host."
echo "Use a host name used by nothing else: any other page on the same host name could use this phone's keys."
