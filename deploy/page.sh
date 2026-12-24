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
for f in index.html app.js seal.js system.css; do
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

mkdir -p "$out"
for f in app.js seal.js system.css; do cp "$web/$f" "$out/$f"; done
sed "s|__RELAY_ORIGIN__|$addr|g" "$web/index.html" > "$out/index.html"
if grep -q '__RELAY_ORIGIN__' "$out/index.html"; then echo "page.sh: a placeholder is left in index.html" >&2; exit 1; fi
printf '{"relay":"%s"}\n' "$addr" > "$out/settings.json"
echo "page.sh: wrote $out (relay $addr). Upload that folder to the static host."
echo "Use a host name used by nothing else: any other page on the same host name could use this phone's keys."
