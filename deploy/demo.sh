#!/usr/bin/env bash
# Writes the demo as a folder to upload to a static host: the real page, with a pretend laptop inside
# it (demo/laptop.js) and a line that says so, and a viewer that shows it as a phone or a laptop
# (demo/view.html). It needs no relay and no Mac. Run it whenever the real page changes.
# usage: demo.sh <out folder>
# Give it a host name of its own, never the real page's.
set -euo pipefail
[ "$#" -eq 1 ] && [ -n "$1" ] || { echo "usage: demo.sh <out folder>" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"; root="$here/.."; out="$1"

# As in page.sh: only committed files reach a phone.
dirty="$(git -C "$root" status --porcelain -- relay/web demo)" || { echo "demo.sh: not a git checkout" >&2; exit 1; }
[ -z "$dirty" ] || [ -n "${FRONTDESK_DEMO_DIRTY:-}" ] || { echo "demo.sh: these files differ from the commit. Commit or restore them first:" >&2; echo "$dirty" >&2; exit 1; }

web="$(mktemp -d)"; trap 'rm -r "$web"' EXIT
cp "$root"/relay/web/* "$web/"
# In front of app.js, which imports every function the pretend laptop is given.
{ cat "$root/demo/laptop.js"; echo 'await startDemo({ makeKeyPair, exportPublic, deriveKeys, seal, open, nextCounter });'; cat "$root/relay/web/app.js"
  # The build id is made from the page's files, so a change of the viewer alone must show in one.
  echo "// viewer $(cat "$root/demo/view.html" "$root/demo/view.js" | shasum -a 256 | cut -c1-12)"; } > "$web/app.js"
line='<main class="shell phone">'
[ "$(grep -cF -- "$line" "$web/index.html")" = 1 ] || { echo "demo.sh: index.html has no single place for the demo line: $line" >&2; exit 1; }
awk -v line="$line" '{ print } index($0, line) { print "  <p class=\"demo\" role=\"note\"><b>Demo.</b> <span id=\"demoText\">Everything here is made up, and no tap reaches a Mac. <a href=\"view.html\">See it on a laptop</a></span></p>" }' \
  "$root/relay/web/index.html" \
  | sed -e 's|<title>Frontdesk</title>|<title>Frontdesk demo</title>|' -e 's|content="Frontdesk">|content="Demo">|' \
        -e 's|^</style>|  .phone .demo { margin: 0 0 10px; padding: 10px 14px; border-radius: 14px; background: var(--surface-3); color: var(--ink); font-size: 12.5px; line-height: 1.5; }\n  .demo a { color: var(--info-ink); font-weight: 600; }\n</style>|' > "$web/index.html"
FRONTDESK_WEB_DIR="$web" bash "$here/page.sh" https://demo.example "$out" >/dev/null
id="$(sed -n 's/.*"build":"\([^"]*\)".*/\1/p' "$out/settings.json")"; [ -n "$id" ] || { echo "demo.sh: the build id is missing" >&2; exit 1; }
for p in '<meta name="build" content="">' 'href="system.css"' 'src="view.js"' 'href="icon.png"'; do
  [ "$(grep -cF -- "$p" "$root/demo/view.html")" = 1 ] || { echo "demo.sh: view.html has no single place for the build id: $p" >&2; exit 1; }
done
sed -e "s|<meta name=\"build\" content=\"\">|<meta name=\"build\" content=\"$id\">|" -e "s|href=\"system.css\"|href=\"system.css?v=$id\"|" \
  -e "s|src=\"view.js\"|src=\"view.js?v=$id\"|" -e "s|href=\"icon.png\"|href=\"icon.png?v=$id\"|" "$root/demo/view.html" > "$out/view.html"
cp "$root/demo/view.js" "$out/view.js"
echo "demo.sh: wrote $out. Upload that folder to a host name of its own, never the real page's."
