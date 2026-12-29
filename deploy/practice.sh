#!/usr/bin/env bash
# Writes the practice page as a folder to upload to a static host: the real page, with a pretend
# laptop inside it (practice/laptop.js) and a line that says so. It needs no relay and no Mac.
# usage: practice.sh <out folder>
# Give it a host name of its own, never the real page's.
set -euo pipefail
[ "$#" -eq 1 ] && [ -n "$1" ] || { echo "usage: practice.sh <out folder>" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"; root="$here/.."; out="$1"

# As in page.sh: only committed files reach a phone.
dirty="$(git -C "$root" status --porcelain -- relay/web practice)" || { echo "practice.sh: not a git checkout" >&2; exit 1; }
[ -z "$dirty" ] || [ -n "${FRONTDESK_PRACTICE_DIRTY:-}" ] || { echo "practice.sh: these files differ from the commit. Commit or restore them first:" >&2; echo "$dirty" >&2; exit 1; }

web="$(mktemp -d)"; trap 'rm -r "$web"' EXIT
cp "$root"/relay/web/* "$web/"
# In front of app.js, which imports every function the pretend laptop is given.
{ cat "$root/practice/laptop.js"; echo 'await startPractice({ makeKeyPair, exportPublic, deriveKeys, seal, open, nextCounter });'; cat "$root/relay/web/app.js"; } > "$web/app.js"
line='<main class="shell phone">'
[ "$(grep -cF -- "$line" "$web/index.html")" = 1 ] || { echo "practice.sh: index.html has no single place for the practice line: $line" >&2; exit 1; }
awk -v line="$line" '{ print } index($0, line) { print "  <p class=\"practice\" role=\"note\"><b>Practice page.</b> <span id=\"practiceText\">Everything here is made up, and no tap reaches a Mac. To start again, close it and open it.</span></p>" }' \
  "$root/relay/web/index.html" \
  | sed -e 's|<title>Frontdesk</title>|<title>Frontdesk practice</title>|' -e 's|content="Frontdesk">|content="Practice">|' \
        -e 's|^</style>|  .phone .practice { margin: 0 0 10px; padding: 10px 14px; border-radius: 14px; background: var(--surface-3); color: var(--ink); font-size: 12.5px; line-height: 1.5; }\n</style>|' > "$web/index.html"
FRONTDESK_WEB_DIR="$web" bash "$here/page.sh" https://practice.example "$out" >/dev/null
echo "practice.sh: wrote $out. Upload that folder to a host name of its own, never the real page's."
