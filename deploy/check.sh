#!/usr/bin/env bash
# The live checks after a deploy.
# usage: check.sh <ssh host> <relay name> <marker>
set -euo pipefail

usage() { echo "usage: check.sh <ssh host> <relay name> <marker text that must not be stored>" >&2; exit 2; }
[ "$#" -eq 3 ] || usage
host="$1"; relay="$2"; marker="$3"
[ -n "$host" ] && [ -n "$relay" ] && [ -n "$marker" ] || usage
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck disable=SC1091
. "$here/versions.env"
fail=0

code="$(curl -sS -o /dev/null -w '%{http_code}' "https://$relay/healthz" || true)"
if [ "$code" = 200 ]; then echo "ok   the relay answers over https"; else echo "FAIL the relay's /healthz gave '$code'"; fail=1; fi

code="$(curl -sS -o /dev/null -w '%{http_code}' "https://$relay/" || true)"
if [ "$code" = 404 ]; then echo "ok   the relay answers 404 for /"; else echo "FAIL / on the relay gave '$code', not 404"; fail=1; fi

code="$(curl -sS -o /dev/null -w '%{http_code}' -H 'Origin: https://another-origin.example.org' "https://$relay/healthz" || true)"
if [ "$code" = 403 ]; then echo "ok   a request from another origin is refused"; else echo "FAIL a request from another origin gave '$code', not 403"; fail=1; fi

# The marker goes to the server as an argument to a remote script, and is read there with grep -F.
# A search that could not run must not read as "nothing found": the folder must be there, the
# volume must hold a sealed snapshot (so the search has something it could find the marker in),
# and docker's own failures (a status above 1) are told apart from "no match" (status 1).
remote='m="$1"; img="$2"
[ -d "$HOME/frontdesk" ] || { echo "nofolder"; exit 0; }
n=$(grep -rlF -- "$m" "$HOME/frontdesk" | wc -l)
docker run --rm -v frontdesk-relay-data:/data:ro --entrypoint grep "$img" -q "\"sealed\"" /data/relay.json >/dev/null 2>&1 || { echo "nocontrol"; exit 0; }
out=$(docker run --rm -v frontdesk-relay-data:/data:ro --entrypoint grep "$img" -rlF -- "$m" /data 2>/dev/null); s=$?
[ "$s" -le 1 ] || { echo "nosearch $s"; exit 0; }
v=$(printf "%s" "$out" | grep -c . || true)
echo "found $n $v"
# What the three containers print. A container with no log (bark) has nothing to search.
for c in edge-caddy-1 frontdesk-relay-1 frontdesk-bark-1; do
  d=$(docker inspect -f "{{.HostConfig.LogConfig.Type}}" "$c" 2>/dev/null) || { echo "unread $c"; continue; }
  [ "$d" = none ] && continue
  l=$(docker logs "$c" 2>&1 | grep -cF -- "$m"; echo "${PIPESTATUS[0]}"); set -- $l
  echo "lines $c $(docker logs "$c" 2>&1 | wc -l)"
  if [ "${2:-1}" != 0 ]; then echo "unread $c"; elif [ "${1:-1}" != 0 ]; then echo "inlog $c"; fi
done'
res="$(ssh "$host" "bash -s -- $(printf '%q' "$marker") $(printf '%q' "$NODE_IMAGE")" <<<"$remote")" || { echo "FAIL the ssh search could not run"; exit 1; }
logs="$(tail -n +2 <<<"$res")"
set -- $(head -n 1 <<<"$res")
case "${1:-}" in
  found)
    if [ "${2:-x}" = 0 ] && [ "${3:-x}" = 0 ]; then echo "ok   the marker is nowhere under ~/frontdesk or in the relay's volume"
    else echo "FAIL the marker was found (files: ${2:-?}, volume: ${3:-?})"; fail=1; fi
    # A container made a moment ago has a short log: the counts say how much was searched.
    if ! grep -qE '^(inlog|unread) ' <<<"$logs"; then echo "ok   the marker is in no log of the web server, the relay or the push server"; fi
    while read -r what name lines; do
      case "$what" in
        '') ;;
        lines) echo "     searched $lines lines of $name" ;;
        inlog) echo "FAIL the marker was found in the log of $name"; fail=1 ;;
        *) echo "FAIL the log of $name could not be read"; fail=1 ;;
      esac
    done <<<"$logs" ;;
  nofolder) echo "FAIL ~/frontdesk is missing on the server: nothing was deployed there"; fail=1 ;;
  nocontrol) echo "FAIL the relay's volume holds no sealed snapshot to search. Start the broker, pair, then run this again"; fail=1 ;;
  nosearch) echo "FAIL the search of the relay's volume could not run (docker gave ${2:-?})"; fail=1 ;;
  *) echo "FAIL the server's answer to the search was not understood"; fail=1 ;;
esac
[ "$fail" -eq 0 ] || exit 1
echo "all checks passed"
