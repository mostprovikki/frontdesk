# One Caddy for the server: design

Date: 2026-12-24. Status: **approved by the owner on 2026-12-24**, with the answers of section 9. Two independent reviews read it on
2026-12-24: the first read all of it (7 P1, 7 P2), the second read the parts the first one
changed (5 P1, 7 P2). Every finding is folded in, and section 7 names what changed. The second
fold was not reviewed again. It lives here until the new repo exists; the plan moves it there.

## 1. Intent

The owner's server already runs RunCoach, and its Caddy holds ports 80 and 443. Frontdesk's
deploy brings a Caddy of its own and stops when those ports are busy, so frontdesk cannot be
deployed there as built. The owner wants this one server to host several personal apps.

So the server gets one Caddy that belongs to no app. Each app hands it one site file and joins
one shared network. Frontdesk and RunCoach are the first two.

The owner's answers (2026-12-24): one shared Caddy; its setup in a small repo of its own; two
more DuckDNS names for frontdesk; stay on the current provider, with a note on how to rebuild
elsewhere.

## 2. Goals, non-goals, anti-goals

**Goals**
1. Frontdesk's relay and push server run on the owner's server beside RunCoach, each under its
   own name with its own certificate.
2. A third app joins by adding one site file and one network line. Nothing in the other apps or
   in the shared Caddy's repo changes for it.
3. RunCoach keeps working, on its present name. The move takes it down for seconds.
4. A wrong site file from one app never takes the other apps down, now or at a later restart.
5. The server can be rebuilt on another machine from the three repos and a written list of
   what each app keeps.

**Non-goals**
- Moving RunCoach's data or changing how RunCoach builds.
- Releasing any other RunCoach change. The move changes its way in, and nothing else.
- A panel, a dashboard, or automatic deploys.
- Changing frontdesk's relay, page or broker.
- A second server or a load balancer.

**Anti-goals**
- An app that needs another app's repo to deploy.
- A deploy that leaves the old Caddy and the new one fighting for the ports.
- A site file that anyone but the server's login user can read. (All apps share that one user,
  so the apps are not walled off from each other on the server; see 5.1.)
- A shared Caddy that stops with nobody told.

## 3. Constraints

- The server: ARM, 2 vCPU, 12 GB, Ubuntu 24.04, Docker and compose installed, login user
  `ubuntu`, both firewalls open for 80 and 443 (`~/mydevelopment/runcoach/docs/deploy.md`).
- RunCoach lives in `/opt/rundmc` there and is deployed by `git pull` and `docker compose -f
  docker-compose.prod.yml up -d --build`. Its Caddy is the `caddy` service of that file; its
  name comes from `DOMAIN` in its `.env`.
- **RunCoach on the server may be behind its `main`.** 24 commits and 60 files changed since the
  last recorded production run (2026-07-26). A cold build of its web image takes about 4 minutes.
- RunCoach's health check (`scripts/check-health.sh`, run from cron) takes the list of what to
  watch from its compose file, so it stops watching Caddy once Caddy leaves that file.
- Frontdesk ships `relay/` and `deploy/` with `git archive` to `~/frontdesk`
  (`deploy/deploy.sh`). Its bark prefix is made once on the server and kept in
  `~/frontdesk/.env`; the push server's registrations are in a volume.
- Frontdesk's `deploy/check.sh` fails until the relay holds a sealed snapshot, so it can pass
  only after the broker runs and a phone is paired.
- There is no Docker and no Caddy on the Mac. A site file can be checked for real only on the
  server.
- Both repos commit only when asked. Nothing is pushed without the owner's word. No employer
  reference anywhere; the page host is never named in a repo.

## 4. Approaches

| Approach | For | Against |
|---|---|---|
| **A. One Caddy for the server, in a repo of its own** (chosen by the owner) | Each app owns only its site file. The third app costs one file. | A new repo, a change to RunCoach's compose, and one shared point of failure. |
| B. Frontdesk's sites inside RunCoach's Caddy | An hour of work. | Frontdesk's deploy depends on RunCoach's files; worse with each app. |
| C. A second small server for frontdesk | No change to RunCoach. | Against one server for everything; no free ARM room left. |

## 5. Design

### 5.1 The contract between the server and an app

1. **A Docker network named `edge`.** The shared Caddy is on it. An app puts on it only the
   services Caddy must reach, each under a name that starts with the app's name
   (`frontdesk-relay`, `frontdesk-bark`, `runcoach-web`). Databases and workers stay off it.
2. **A command on the server, `~/edge/add-site <app>`.** It reads a Caddy site file on its input
   and installs it as `~/edge/sites/<app>.caddy`.
3. **Site files hold names, not variables.** The shared Caddy does not know an app's
   environment, so each app's deploy fills its names in before it sends the file.
4. **Only the prefixed names are used across `edge`.** Compose also gives each service its plain
   name there (`web`, `relay`), and two apps with the same plain name would share it.

**What the network does not give.** Every service on `edge` can reach every other one, around
Caddy. Both RunCoach's login limit and frontdesk's limit take the caller's address from a header
that another container could forge. So each app's own checks must hold without Caddy in front.
This is accepted: these are the owner's own apps on one server. A network for each app would
close it, at the cost of more than one file and one line from each app.

### 5.2 The new repo, `~/mydevelopment/vps-edge`

- `compose.yaml`: one service, `caddy`, the same pinned image frontdesk uses today. It publishes
  80 and 443, mounts `Caddyfile` and `sites/` read-only, and caps its log. The network `edge` is
  declared as made outside compose (`edge.sh` makes it), and the certificate volume has a fixed
  name, so the copy of step 4 in 5.5 lands in the volume Caddy will use.
- `Caddyfile`: nothing but `import sites/*.caddy`.
- `add-site <app>`: validate, then act. A refusal changes nothing.
  1. The app's name is letters, digits and dashes only.
  2. A copy of the whole `sites/` folder is made in a temporary folder, with the new file in
     place of the old.
  3. `caddy validate` runs over that copy in a **throwaway container** of the pinned image, with
     no ports. It needs no running Caddy. So a site can be checked before the ports change
     hands, and a fix can be installed while Caddy is down.
  4. Not valid: nothing is changed, and the command fails with Caddy's message.
  5. Valid: the old file is set aside, the new file goes in with mode 600, and Caddy reloads if
     it is running. The temporary folder and the set-aside file are readable by the login user
     only: a site file can hold a secret path.
  6. The reload fails: the old file is put back, or the new one removed when there was none,
     and the command fails. A file that Caddy refused to load never stays on disk for the next
     restart to find.
- `add-site --check <app>`: steps 1 to 4 only.
- There is no `remove-site`. The README gives the two commands: delete the file, reload.
- `edge.sh <ssh host>`: ships the tracked files to `~/edge`, creates the network `edge`, and
  starts the service with a forced recreate (`Caddyfile` is a bind mount, so compose alone
  would keep the old one). Before the recreate it runs the same throwaway check over the sites
  already installed: a new image or `Caddyfile` that refuses one of them must not take every app
  down. It never touches `~/edge/sites`. It stops with a message when Docker is missing. When 80
  or 443 is held by anything but its own Caddy it ships and creates the network, does not start,
  and names the holder.
- `health.sh`: run from cron on the server. It fails when the shared Caddy's container is not
  running or keeps restarting, and when a name at the start of a site block gives no https
  answer (a certificate that was not renewed shows there). **It needs a webhook, and refuses to
  be set up without one.** The webhook must not run on this server: the server's own push
  address is down whenever Caddy is. (Changed on 2026-12-25, section 9: it asks the push
  container on this server directly, around Caddy.)
- `README.md`: the contract of 5.1, the order of a first setup, the cron line, and "the server
  on another machine" (5.6).

### 5.3 Frontdesk (`deploy/`)

- `compose.yaml` loses the `caddy` service and its volumes. No service publishes a port. `relay`
  and `bark` join `edge` as `frontdesk-relay` and `frontdesk-bark`.
- `Caddyfile` becomes `site.caddy`: the same two sites, with the placeholders `__RELAY_NAME__`,
  `__PUSH_NAME__` and `__BARK_PREFIX__`, and the upstream names above. The push site still has
  no access log.
- `deploy.sh`:
  - the check for free ports goes; in its place, the server must have `~/edge/add-site` and the
    network `edge`, or it stops and says to set up the shared Caddy first;
  - both names must resolve, and to the same address, before anything is shipped. A site whose
    name points elsewhere fails its certificate, and failed attempts are rate-limited for an hour;
  - after the services are up, the site file is filled in **on the server**, where the bark
    prefix lives, and piped into `~/edge/add-site frontdesk`;
  - the rest stays: tracked files only, the config in the volume, the forced recreate, the wait
    for `/healthz`.
- `check.sh`, `token.sh`, `page.sh`: unchanged.
- `docs/phone-test-sheet.md`: "ports 80 and 443 free" becomes "the shared Caddy is set up", and
  the deploy section says so.
- The sealing design's "As built" section gets a pointer here: it still says three services.

### 5.4 RunCoach

- **The change sits on a branch cut from the commit the server runs**, so the move changes
  RunCoach's way in and nothing else. The owner chose to release what waits on `main` first, as
  a normal RunCoach release before the move (section 9). After that release the server runs
  `main`, and the branch is cut from it.
- `docker-compose.prod.yml` loses the `caddy` service and its two volumes. `web` joins `edge` as
  `runcoach-web` and stays on its own network for the database.
- `Caddyfile` becomes a site file with `__DOMAIN__` in place of `{$DOMAIN}` and
  `reverse_proxy runcoach-web:3000`. Its headers and `trusted_proxies` lines stay.
- A small script fills `DOMAIN` in from `/opt/rundmc/.env` on the server and pipes the file into
  `~/edge/add-site runcoach`.
- `docs/deploy.md`: sections 1.3, 2, 5, 8, 9 and 11, and the comments in the compose file, say
  "the shared Caddy" where they say "caddy"; section 9 points at the shared Caddy's own check.
  It also says that `git pull` and `up` do not send the site file again: run the site script
  after a change to it.
- **The branch is merged into RunCoach's `main` as soon as RunCoach answers after the move.**
  Until then no release goes out from `main`: `main` still has the old Caddy, and a release from
  it would take `web` off `edge` and start a Caddy that cannot get its ports.
- `scripts/check-health.sh` is not changed. The shared Caddy is watched by `health.sh` of the
  new repo.

### 5.5 The move on the live server

**Before the swap.** RunCoach stays up, apart from one restart of `web` in step 6.

0. The RunCoach release the owner asked for: `main` goes out by RunCoach's own guide, and
   RunCoach is checked. It is its own step, done and checked before anything below starts.
1. Read what the server runs: `git -C /opt/rundmc rev-parse HEAD`. It must be RunCoach's `main`
   now. RunCoach's branch is cut from that commit.
2. Each of the three names must print the server's address (`dig +short <name>`).
3. `edge.sh`: ships `~/edge` and creates the network. It does not start: the ports are busy.
4. Copy RunCoach's certificates from its old Caddy volume, mounted read-only, into the shared
   Caddy's volume. Then no new certificate is needed in the swap.
5. Push RunCoach's branch to its remote (the server's copy is a clone of it), fetch it in
   `/opt/rundmc` and check it out. Nothing restarts.
6. `docker compose -f docker-compose.prod.yml up -d --no-build --no-deps web`: `web` comes back
   on both networks within seconds, and the old Caddy still serves it.
7. RunCoach's site script: `add-site` checks the file in a throwaway container and installs it.
   Nothing reloads, because the shared Caddy is not running yet.

**The swap.** Seconds.

8. Remove RunCoach's old Caddy container by its name (the new compose file no longer knows that
   service), then start the shared Caddy with `edge.sh` again.

**After.**

9. RunCoach's name answers over https as before. Then RunCoach's branch is merged into its
   `main` (5.4).
10. The webhook and the cron line for `health.sh`. Stop the shared Caddy by hand once: the alert
    must arrive on the phone.
10b. Once, for the rebuild: RunCoach's backups leave the server (its guide, section 9), and a
    copy of each app's `.env` is kept off the server.
11. Frontdesk: `deploy.sh` (it ends on the relay's https answer), then `token.sh`.
12. `check.sh` comes later, in the phone sitting: after the page is uploaded, the broker runs
    and a phone is paired.

**The way back,** until step 9 passes: stop the shared Caddy; check out RunCoach's previous
commit; `docker compose -f docker-compose.prod.yml up -d --no-build caddy web`. The old
certificate volume was only read, never changed.

### 5.6 The server on another machine

Written into the new repo's README, as the owner asked. What each part keeps:

| Part | What it keeps | On a new machine |
|---|---|---|
| The names | Three DuckDNS names | Point each at the new address first |
| The shared Caddy | Certificates only | Nothing to carry: they are issued again |
| RunCoach | Its `.env` (not in git), its database, its data volume | Its own guide: the `.env` from the copy kept off the server, the database from a backup that left the server. Both are checked once at the move (5.5, step 10b); without them this row cannot be done |
| Frontdesk, carried over | `~/frontdesk/.env` (the bark prefix), the bark volume, the relay's volume | Nothing changes on the Mac or the phone |
| Frontdesk, started fresh | Nothing | `token.sh`; `frontdesk pair` again; in the Bark app add the new push address; put the new `bark.server` and `bark.deviceKey` into the profile config |

Then, in order: a machine with Docker and 80 and 443 open; `edge.sh`; each app's own deploy;
each app's site.

## 6. Tests

- **vps-edge** (no network, stand-ins for `ssh` and `docker`):
  - only `caddy` publishes ports, and only 80 and 443; the image is pinned; the log is capped;
    the network is named `edge`;
  - `add-site` with a valid file and Caddy running: installed with mode 600, reloaded;
  - with Caddy not running: installed, nothing reloaded, success;
  - with a file Caddy refuses: the folder is as it was, nothing reloads, the command fails;
  - with a reload that fails: the old file is back, the command fails; the same when there was
    no old file;
  - `--check` changes nothing, whatever the file;
  - a name with a slash or a dot is refused, and nothing is written;
  - `edge.sh` never deletes or lists `sites/`, forces the recreate, and stops with usage when
    its argument is missing;
  - `health.sh` fails when the container is absent or restarting, and is silent when it runs.
- **frontdesk** (`test/deploy.test.mjs`):
  - no service publishes a port, and `relay` and `bark` are on `edge` under names that start
    with `frontdesk-`;
  - the site file names those two upstreams, has the three placeholders, and has no access log
    on the push site;
  - `deploy.sh` stops when the server has no `add-site`, and when a name does not resolve,
    before it ships anything;
  - the filled-in site file holds no placeholder and no `{$`.
- **RunCoach:** its compose has no `caddy` and publishes no port; its site file names
  `runcoach-web:3000`.
- **One join test, in the new repo:** it reads frontdesk's and RunCoach's site files from their
  main checkouts (the two folders can be named by variables), fills them in with sample names,
  and gives each to the real `add-site` with a stand-in for `docker`. A missing folder fails the
  test and is named; it does not skip. The apps' own suites do not need the new repo, so a
  worktree or a scheduled run of an app is not turned red by it.
- `edge.sh` checks the installed sites before it recreates Caddy, and stops when one is refused.
- `health.sh` refuses to be set up without a webhook, and fails when a site's name gives no
  https answer.
- **Live, at the move:** `add-site --check` passes for RunCoach before the swap; RunCoach answers
  after it; a deliberately wrong site file is refused and both apps keep answering. Frontdesk's
  `check.sh` belongs to the phone sitting.
- Each guard is broken once and its test seen red.

## 7. Calls I made (correct any of them)

Changed by the review of 2026-12-24:

- **A site file is checked in a throwaway container**, not in the running Caddy. The first draft
  could not check RunCoach's site until RunCoach was already down.
- **The move is not a RunCoach release.** Its change goes on top of the commit the server runs,
  and nothing is built in the swap. The first draft would have pulled 24 waiting commits and
  built them while RunCoach was down.
- **RunCoach's certificates are copied, not issued again.** The swap then needs nothing from
  outside the server.
- **A reload that fails puts the old file back.**
- **The shared Caddy has its own health check.** RunCoach's check stops watching Caddy once
  Caddy leaves its compose file.

Changed by the second review of 2026-12-24:

- **RunCoach's branch is merged into its `main` right after the move**, and is pushed for the
  move. Without that, the next ordinary release would have undone the move.
- **The alert needs a webhook that is not on this server**, and the move tests it once.
- **One join test, in the new repo**, not one in each app.
- **The rebuild checks that RunCoach's backup and each `.env` exist off the server.**
- `edge.sh` checks the installed sites before a recreate; the health check also asks each name.
- **Every service on `edge` can reach every other.** Accepted and written down (5.1).
- **The rebuild note lists what each app keeps.** The first draft lost push delivery: a new
  server makes a new push address.
- **`check.sh` is not part of the move.** It cannot pass before a phone is paired.
- **No `remove-site`.** Two commands in the README do it.

Unchanged:

- The contract is a network and one command on the server. An app's deploy needs no copy of the
  new repo on the Mac.
- Site files are filled in by each app's deploy, on the server where its secrets are.
- No task tracker in the new repo. Its tasks sit in frontdesk's tracker, under the sitting.
- The new repo's tests are `node:test`, like frontdesk's.
- The work goes on a branch in each of the three repos; nothing reaches a main branch or the
  server without the owner's word.

## 8. Left to the builder

- The exact wording of each script's messages.
- How RunCoach's site script is named and where it sits.
- How `edge.sh` finds what holds a port (`docker ps` is likely better than `ss` without root).
- The schedule of the health check.

## 9. The owner's answers (2026-12-24), and what is still owed

Answered:

- The design: **approved**.
- **Who makes the move:** the lead runs each step over SSH from this Mac and shows its output
  before the next; the owner watches and can stop at any step.
- **In the RunCoach repo:** yes to a commit on the branch, a push of that branch, and the merge
  into `main` once RunCoach answers after the move.
- **Where the alert goes:** changed by the owner on 2026-12-25: through frontdesk's own push
  server, asked directly on the network `edge`, around Caddy. Bark's public server is not used.
  It cannot tell that the whole server is down. (Before: Bark's public server.)
- **RunCoach's waiting changes:** released **first**, as a normal RunCoach release before the
  move. The move then starts from `main`.

Still owed by the owner:

- The two DuckDNS names for frontdesk.
- How to reach the server by SSH from this Mac.
- The key of the Bark app's public server, put into the server's settings by the owner.
- The account type in the provider's console, once: free tier or pay as you go.

## 10. Done when

1. RunCoach answers on its name through the shared Caddy.
2. Frontdesk's relay and push server answer on their two names. `check.sh` passes in the phone
   sitting, after pairing.
3. A wrong site file is refused on the live server while both apps keep answering.
4. Neither app's compose publishes a port.
5. With the shared Caddy stopped by hand, the alert arrives on the phone.
6. The README's "the server on another machine" was read by the owner, and RunCoach's backup
   and both `.env` copies exist off the server.
7. RunCoach's `main` holds the change.
8. Each of 2, 3 and 5 was watched to fail before it passed. Item 1 is not broken on purpose:
   RunCoach is live.

## 11. Notes (UNVERIFIED)

- Whether `import sites/*.caddy` starts cleanly when the folder is empty. If not, the repo ships
  an empty placeholder site.
- Whether `caddy validate` needs anything beyond the Caddyfile and the sites (it must not try to
  open ports or reach the certificate authority).
- Whether the shared Caddy picks up certificates copied from RunCoach's volume. If it does not,
  it issues a new one in the swap, which takes seconds when the names are right.
- Whether RunCoach's `web` restarts cleanly with `--no-build --no-deps` on the branch.
- Whether Caddy writes a failed push's address, which holds the device key, into its error log.
  That is so today as well.
- Whether DuckDNS and the certificate authority accept three names on one address without delay.
