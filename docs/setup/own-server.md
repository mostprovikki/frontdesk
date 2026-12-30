# The web server for your own relay

Frontdesk brings a relay and a push server. It does not bring the web server in front of them: that depends on what
your server already runs. This page says what it must do, then gives a small example with Caddy.

## What you need first

- A server with Docker and its compose plugin, which you reach with `ssh my-server`. That user can run `docker` without `sudo`.
- Two names that point at the server: one for the relay, one for pushes. Below: `relay.example.org`, `push.example.org`.
- Ports 80 and 443 open, in the server's firewall and at the provider.

## What the web server must do

1. **Serve both names over https**, with a certificate that renews by itself.
2. **Reach two containers** on a Docker network named `edge`: `frontdesk-relay:8787` and `frontdesk-bark:8080`. They open
   no port of their own.
3. **Send all of the relay's name to the relay.** Let a request wait for at least 60 seconds: the Mac and the phone ask, and
   the relay answers when there is something.
4. **Tell the relay the caller's address** in `X-Forwarded-For`, as the last or the only one in it. The relay counts requests by
   that address. If a caller can choose it, the limit on guessing a pairing code is gone.
5. **On the push name, pass on only the secret path:** `/<prefix>` and what is under `/<prefix>/`. Everything else gets a 404.
   `deploy.sh` makes the prefix and keeps it in `~/frontdesk/.env` on the server, as `BARK_PREFIX`.
6. **Write no log for the push name.** The address of a push can hold your phone's Bark key.
7. **Start again by itself** after the server restarts.

## What `deploy.sh` expects

- The Docker network `edge`.
- A program `~/edge/add-site`. It is called as `add-site frontdesk`, with a finished Caddy file for both names on its input. It
  ends with 0 when the web server has taken the file, and with anything else when it has not.

**Do you use nginx, Traefik or something else?** Set up the two names there by the list above. `deploy/site.caddy` shows the
same rules in Caddy's words. Then make `~/edge/add-site` a script of two lines, `#!/bin/sh` and `cat > /dev/null`, and make it
executable. After the first deploy, put the prefix into your setup.

## A small example with Caddy

For a server where nothing else uses ports 80 and 443. Read it, then run it on the server.

```bash
mkdir -p ~/edge/sites && chmod 700 ~/edge/sites && cd ~/edge
docker network inspect edge >/dev/null 2>&1 || docker network create edge
echo 'import sites/*.caddy' > Caddyfile

cat > compose.yaml <<'EOF'
name: edge
services:
  caddy:
    image: caddy:2.11-alpine
    restart: unless-stopped
    ports: ["80:80", "443:443"]
    volumes:
      - .:/etc/caddy:ro
      - caddy-data:/data
    networks: [edge]
    logging:
      driver: json-file
      options: { max-size: "4m", max-file: "7" }
volumes:
  caddy-data:
networks:
  edge:
    external: true
EOF

cat > add-site <<'EOF'
#!/usr/bin/env bash
# Takes one app's Caddy file on its input. If Caddy refuses it, the file from before comes back.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
[[ "${1:-}" =~ ^[a-z0-9][a-z0-9-]*$ ]] || { echo "usage: add-site <app> < site-file" >&2; exit 2; }
f="sites/$1.caddy"
cat > "$f.new"
[ ! -f "$f" ] || cp "$f" "$f.before"
mv "$f.new" "$f"
if ! docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile </dev/null; then
  if [ -f "$f.before" ]; then mv "$f.before" "$f"; else rm "$f"; fi
  exit 1
fi
rm -f "$f.before"
EOF
chmod +x add-site

docker compose up -d
```

## Then

Go on with "A server of your own" in the [guide](SETUP.md): it runs `deploy.sh` from your Mac. After that, look at these:

| Do this | It must say |
|---|---|
| `curl -i https://relay.example.org/healthz` | 200 |
| `curl -i https://relay.example.org/` | 404. The relay serves no page |
| `curl -i https://push.example.org/` | 404. Only the secret path is open |

`deploy/check.sh` looks further, also in the logs. It expects the web server's container to be `edge-caddy-1`, as in the example.

**Updates.** `frontdesk update` takes the code from the repo you cloned. To decide yourself what runs on your Mac, make a fork and
clone that one.
