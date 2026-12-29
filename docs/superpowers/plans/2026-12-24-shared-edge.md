# One Caddy for the Server Implementation Plan

> **For agentic workers:** built task by task. Tasks 1 and 3 each get one Sonnet implementer and may run side by side; the lead builds Tasks 2, 4 and 5 and reviews every task. Steps use checkbox (`- [ ]`) syntax.

**Goal:** The owner's server runs one Caddy that belongs to no app; frontdesk and RunCoach each hand it one site file and join one shared network.

**Architecture:** A new small repo, `vps-edge`, holds the shared Caddy: a compose file, a one-line Caddyfile, and three scripts. The contract with an app is a Docker network named `edge` and one command on the server, `~/edge/add-site <app>`, that checks a site file in a throwaway container before it installs it. Each app fills its names into its own site file on the server.

**Tech Stack:** Bash scripts; Docker Compose; the standard Caddy image; `node:test` for the tests (Node `>= 22`, the standard library only).

**Spec:** `docs/superpowers/specs/2026-12-24-shared-edge-design.md` in frontdesk (approved by the owner on 2026-12-24, after two reviews). Task 1 copies it and this plan into the new repo.

## What the code says (checked 2026-12-24; frontdesk `e6a3658`, RunCoach `f4f5601`)

1. Frontdesk's compose has three services; `caddy` publishes 80 and 443 and has two volumes (`deploy/compose.yaml:6`, `:9`, `:66`).
2. Frontdesk's `deploy.sh` stops when 80 or 443 is busy and the holder is not its own Caddy (`deploy/deploy.sh:24` to `:35`), and starts the services with a forced recreate (`:73`).
3. The bark prefix is made once on the server and kept in `~/frontdesk/.env`, with the two names (`deploy/deploy.sh:63`, `:66`).
4. Frontdesk's Caddy settings take three values from the environment: the relay's name, the push name and the bark prefix (`deploy/Caddyfile`).
5. Six tests in `test/deploy.test.mjs` read the compose file or the Caddyfile: `:43`, `:71`, `:85`, `:99`, `:198`, and the fixtures of `:285`. `CADDY_IMAGE` is named in `deploy/versions.env:4` and in the test at `:73`.
6. The phone sheet asks for "ports 80 and 443 free" (`docs/phone-test-sheet.md:11`).
7. RunCoach's compose has a `caddy` service on 80 and 443 with two volumes (`docker-compose.prod.yml:117` to `:136`). Its Caddyfile has one site, `{$DOMAIN}`, that proxies to `web:3000` (`Caddyfile:6`, `:14`).
8. RunCoach's health check takes its list from the compose file (`scripts/check-health.sh:38`) and posts to a webhook when `ALERT_WEBHOOK_URL` is set.
9. RunCoach's tests are `pnpm -r test`; none reads the compose file or the Caddyfile. Its scheduled runs use `npm test` as their gate.
10. RunCoach's `main` is 24 commits past its last recorded production run, and its guide marks one database change "not yet applied to prod" (`docs/deploy.md`, section 12).
11. RunCoach's handoff says how the server is reached: the user `ubuntu`, with a deploy key that is on this Mac. The server's copy is a clone of RunCoach's remote in `/opt/rundmc`.
12. The Mac has no Docker and no Caddy. `~/mydevelopment/vps-edge` does not exist.

## Decisions for the owner

All answered on 2026-12-24 (the hosting page and the design page).

| # | Decision | Answer |
|---|---|---|
| D1 | How the apps share the server | One shared Caddy |
| D2 | Where its setup lives | A small repo of its own, `~/mydevelopment/vps-edge` |
| D3 | The two names for frontdesk | Two more DuckDNS names; the owner adds and names them |
| D4 | The provider | Stay, with a note on how to rebuild elsewhere |
| D5 | Who makes the move | The lead, over SSH from this Mac, one step at a time while the owner watches |
| D6 | RunCoach's repo | Yes to a commit on a branch, a push of that branch, and the merge into `main` after the move |
| D7 | Where the "Caddy stopped" alert goes | The Bark app, through Bark's public server. Changed by the owner on 2026-12-25: through frontdesk's own push server |
| D8 | RunCoach's 24 waiting commits | Released first, as a normal RunCoach release before the move |

## Builder's calls

- The contract is the network and `add-site`. An app's deploy needs no copy of the new repo.
- `add-site` checks in a throwaway container, so it works with Caddy stopped.
- One join test, in the new repo. It also holds the two checks on RunCoach's files, because RunCoach has no test that reads them and its scheduled gate must not depend on another repo.
- Frontdesk's Caddy image line moves to the new repo; frontdesk's `versions.env` keeps two images.
- The alert is one POST in Bark's public format. The key sits in `~/edge/.env` on the server, mode 600, put there by the owner.
- RunCoach's branch is cut from its `main`: D8 makes `main` the commit the server runs before the move.
- The RunCoach release of D8 is not built here. Task 5 writes it into the sitting's sheet from RunCoach's own guide, and the owner reads it before the sitting.
- No task tracker in the new repo. This plan's tasks are beads under `frontdesk-9ia.4.5`.

## Global Constraints

- Bash for the scripts, with `set -euo pipefail`. Tests are `node:test`, no dependency, no build step.
- Order in every script: validate, then check the live state, then act. A refusal changes nothing.
- No test touches a real server, the real `docker` or the real `ssh`. Stand-ins on the PATH copy the real commands' exit codes.
- A site file is readable by the login user only: mode 600, also while it is a temporary copy.
- Nothing is built or changed on the server by this plan. The move is the sitting.
- No employer, colleague or machine-user names anywhere. Paths in docs use `~`. Sample data uses fictional names and `example.org`. The page host is never named.
- **Commits:** one commit for each task, on a branch: `main` of the new repo for Task 1 (it has no history to protect), `edge` in frontdesk (a worktree, `.worktrees/edge`) and `edge` in RunCoach (a worktree). Before each, `git var GIT_AUTHOR_IDENT` shows the noreply address and `zsh ~/.claude/scripts/employer-scan.sh --staged <repo> <message file>` exits 0. Nothing is pushed and nothing reaches frontdesk's or RunCoach's `main` in this plan, except RunCoach's branch push at the sitting (D6).
- **Gates:** each repo's own suite after its task: `npm test` in the new repo and in frontdesk; in RunCoach nothing new runs, because its suite reads neither changed file. Each new guard is broken once and its test seen red.
- **Implementers:** one task each, at most 150 tool calls, no subagents of their own, "UNVERIFIED" instead of a guess.

## Review Focus

- **Caddy is down when a fix is needed.** `add-site` must still check and install. Test: Task 1, `with Caddy not running the file is installed and nothing reloads`.
- **A reload that fails.** The old file must come back. Test: Task 1, `a reload that fails puts the old file back`.
- **A first site.** There is no old file to keep or restore. Test: Task 1, `a first site that fails its reload is removed again`.
- **A name that is a path.** `add-site ../x` must write nothing. Test: Task 1, `a name with a slash or a dot is refused`.
- **A second `edge.sh`.** It must check the installed sites before it recreates Caddy. Test: Task 1, `edge.sh checks the installed sites before the recreate and stops when one is refused`.
- **A name that points elsewhere.** A certificate attempt would fail and be rate-limited. Test: Task 2, `deploy.sh stops before shipping when a name does not resolve`.
- **The secret path in a site file.** The filled-in file holds the bark prefix. Test: Task 1, `the installed file and the temporary copy are readable by the owner only`.
- **No alert target.** A health check with no webhook tells nobody. Test: Task 1, `health.sh refuses to run without a webhook`.

## File map

| File | Change | Task |
|---|---|---|
| `~/mydevelopment/vps-edge/compose.yaml`, `Caddyfile`, `versions.env` | New: the shared Caddy | 1 |
| `~/mydevelopment/vps-edge/add-site`, `edge.sh`, `health.sh` | New: the three scripts | 1 |
| `~/mydevelopment/vps-edge/test/*.test.mjs`, `package.json`, `.npmrc`, `.gitignore`, `README.md` | New | 1 |
| `~/mydevelopment/vps-edge/docs/` | The design and this plan, copied in | 1 |
| frontdesk `deploy/compose.yaml`, `deploy/versions.env` | No `caddy`; two services on `edge` | 2 |
| frontdesk `deploy/Caddyfile` | Becomes `deploy/site.caddy` with three placeholders | 2 |
| frontdesk `deploy/deploy.sh` | No port check; the shared Caddy must be there; names must resolve; the site is filled in on the server | 2 |
| frontdesk `test/deploy.test.mjs`, `docs/phone-test-sheet.md`, the sealing design's "As built" | Follow the above | 2 |
| RunCoach `docker-compose.prod.yml` | No `caddy`; `web` on `edge` as `runcoach-web` | 3 |
| RunCoach `Caddyfile` | Becomes `deploy/site.caddy` with `__DOMAIN__` | 3 |
| RunCoach `scripts/edge-site.sh`, `docs/deploy.md` | New script; the guide follows | 3 |
| `~/mydevelopment/vps-edge/test/join.test.mjs` | New: both apps' site files through the real `add-site` | 4 |
| `~/mydevelopment/vps-edge/docs/move-sheet.md` | New: the sitting, step by step, the RunCoach release first | 5 |

## Order and lanes

- Tasks 1, 2 and 3 do not depend on each other: the contract of design 5.1 is fixed. Task 1 and Task 3 run side by side with one implementer each; the lead builds Task 2 meanwhile.
- Task 4 needs all three. Task 5 needs Task 4.

### Task 1: The new repo and the shared Caddy

**Files:** everything in `~/mydevelopment/vps-edge` named in the file map, but `test/join.test.mjs` and `docs/move-sheet.md`.

**Interfaces (what Tasks 2 to 5 use):**

| Piece | Behaviour |
|---|---|
| `add-site <app>` | Reads a site file on its input. Exit 0: installed as `sites/<app>.caddy`. Exit 1: refused, nothing changed, Caddy's message on stderr. Exit 2: usage or a bad name |
| `add-site --check <app>` | The same check; installs nothing |
| `edge.sh <ssh host>` | Ships the tracked files to `~/edge`, makes the network `edge`, checks the installed sites, starts Caddy with a forced recreate. Exit 3: ports held by something else (shipped, not started; the holder is named) |
| `health.sh` | Exit 0 and silent when Caddy runs and every site's name answers over https; else exit 1 after one POST to the webhook |
| The network | Named `edge`, made by `edge.sh`, declared as external in the compose file |
| The certificate volume | Named `edge-caddy-data` |
| The folder on the server | `~/edge`, with `sites/` (mode 700) that only `add-site` writes |

- `add-site` finds its own folder from its own path, so the tests run it in a temporary copy. The Docker and Caddy commands it runs are `docker run --rm` of the pinned image for the check and `docker compose exec` for the reload.
- `health.sh` reads `ALERT_WEBHOOK_URL` from `.env` beside it and takes the names from the first word of each site block.

- [ ] **Step 1: Failing tests** (`test/compose.test.mjs`, `test/add-site.test.mjs`, `test/edge.test.mjs`, `test/health.test.mjs`).
  - `only caddy publishes ports, and only 80 and 443`
  - `the image is pinned, the log is capped, and the network is the external one named edge`
  - `the Caddyfile only imports the sites`
  - `a valid file is installed with mode 600 and Caddy reloads`
  - `with Caddy not running the file is installed and nothing reloads`
  - `a file Caddy refuses changes nothing and fails with its message`
  - `a reload that fails puts the old file back`
  - `a first site that fails its reload is removed again`
  - `--check installs nothing, whatever the file`
  - `a name with a slash or a dot is refused`: nothing is written, exit 2.
  - `the installed file and the temporary copy are readable by the owner only`
  - `the check runs over a copy of the whole folder, with the new file in place of the old`
  - `edge.sh ships tracked files only and never touches sites`
  - `edge.sh checks the installed sites before the recreate and stops when one is refused`
  - `edge.sh ships and makes the network but does not start when the ports are held, and names the holder`
  - `edge.sh stops with usage when its argument is missing`
  - `health.sh is silent when Caddy runs and every name answers`
  - `health.sh posts once and fails when the container is absent or a name does not answer`
  - `health.sh refuses to run without a webhook`
- [ ] **Step 2:** Run `npm test`. Expected: FAIL (the files are missing).
- [ ] **Step 3:** Implement. `git init`, the `.npmrc` with the public registry, and the design and this plan copied into `docs/`.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5: Breaks, each by hand:** skipping the check turns the sixth test red; not restoring after a failed reload turns the seventh red; accepting any name turns the tenth red; skipping the check in `edge.sh` turns the fourteenth red.
- [ ] **Step 6:** `README.md`: the contract, a first setup, the two commands that remove an app's site, the cron line, and "the server on another machine" (design 5.6). Commit.

### Task 2: Frontdesk joins the shared Caddy

**Files:** frontdesk, in `.worktrees/edge` on the branch `edge`: `deploy/compose.yaml`, `deploy/versions.env`, `deploy/Caddyfile` (becomes `deploy/site.caddy`), `deploy/deploy.sh`, `test/deploy.test.mjs`, `docs/phone-test-sheet.md`, `docs/superpowers/specs/2026-12-23-sealing-and-vps-design.md`.

**Interfaces:**
- Consumes: `~/edge/add-site frontdesk` and the network `edge` (Task 1).
- Produces: `deploy/site.caddy` with `__RELAY_NAME__`, `__PUSH_NAME__`, `__BARK_PREFIX__`; the upstreams `frontdesk-relay:8787` and `frontdesk-bark:8080`. `deploy.sh` keeps its four arguments.

- [ ] **Step 1: Failing tests.**
  - `no service publishes a port, and both are on edge under frontdesk names`
  - `every image is pinned`: two images now.
  - `every service has a cap on its log size`: two services now.
  - `the site file names the two upstreams and has the three placeholders`
  - `the push site has no access log, and the relay site keeps its own`: read from `site.caddy`.
  - `the filled-in site file holds no placeholder and no {$`
  - `deploy.sh stops before shipping when the server has no add-site`
  - `deploy.sh stops before shipping when a name does not resolve`: also when the two names point at different addresses.
  - `deploy.sh fills the site in on the server and gives it to add-site`: seen in the stand-in's record.
- [ ] **Step 2:** Run `node --test test/deploy.test.mjs`. Expected: FAIL (the compose file still has `caddy`).
- [ ] **Step 3:** Implement. The tests that read `deploy/Caddyfile` move to `site.caddy`; none is dropped.
- [ ] **Step 4:** `npm test`. Expected: all pass.
- [ ] **Step 5: Breaks:** publishing a port again turns the first test red; skipping the `add-site` check turns the seventh red; skipping the name check turns the eighth red.
- [ ] **Step 6:** The phone sheet ("the shared Caddy is set up" in place of "ports 80 and 443 free", and one deploy line more) and a pointer in the sealing design's "As built". Commit.

### Task 3: RunCoach joins the shared Caddy

**Files:** RunCoach, in a worktree on the branch `edge` cut from `main`: `docker-compose.prod.yml`, `Caddyfile` (becomes `deploy/site.caddy`), `scripts/edge-site.sh` (new), `docs/deploy.md`.

**Interfaces:**
- Consumes: `~/edge/add-site runcoach` and the network `edge` (Task 1).
- Produces: `deploy/site.caddy` with `__DOMAIN__` and the upstream `runcoach-web:3000`; `scripts/edge-site.sh [--check]`, which reads `DOMAIN` from `.env` beside the compose file, fills the site in and pipes it into `~/edge/add-site`.

- [ ] **Step 1:** The checks on these files are in Task 4's join test (finding 9). Here: `docker compose -f docker-compose.prod.yml config` cannot run on the Mac, so read the file for shape by hand and say so in the report.
- [ ] **Step 2:** Implement: the `caddy` service and its two volumes go; `web` gets the network `edge` (external) with the name `runcoach-web` and keeps the default network; the site file keeps the compression, the three headers and the `trusted_proxies` line.
- [ ] **Step 3:** `scripts/edge-site.sh` refuses when `DOMAIN` is empty, and passes `--check` through.
- [ ] **Step 4:** `docs/deploy.md`: sections 1.3, 2, 5, 8, 9 and 11 and the comments in the compose file say "the shared Caddy"; one new paragraph says that `git pull` and `up` do not send the site again.
- [ ] **Step 5:** `pnpm -r test` still passes (it reads neither file). Commit on the branch. Nothing is pushed.

### Task 4: The join test

**Files:** `~/mydevelopment/vps-edge/test/join.test.mjs`.

**Interfaces:** reads frontdesk's site file from `FRONTDESK_DIR` (default `~/mydevelopment/frontdesk/.worktrees/edge`, then `~/mydevelopment/frontdesk`) and RunCoach's from `RUNCOACH_DIR` (default its `edge` worktree, then its main checkout).

- [ ] **Step 1: Failing tests.**
  - `frontdesk's filled-in site lands under its name through the real add-site`
  - `RunCoach's filled-in site lands under its name through the real add-site`
  - `the two sites name different upstreams, each with its app's name in front`
  - `RunCoach's compose has no caddy, publishes no port, and puts web on edge as runcoach-web`
  - `frontdesk's compose publishes no port`
  - `a missing app folder fails the test and names the folder`
- [ ] **Step 2:** Run it before Tasks 2 and 3 are in. Expected: FAIL (the site files are missing).
- [ ] **Step 3:** With Tasks 2 and 3 in: `npm test` in the new repo. Expected: all pass.
- [ ] **Step 4: Break:** giving RunCoach's `web` a port again turns the fourth test red. Commit.

### Task 5: The sitting's sheet

**Files:** `~/mydevelopment/vps-edge/docs/move-sheet.md`.

- [ ] **Step 1:** Read RunCoach's guide for a release from `main`: its sections 4, 5, 9 and 12, the 24 commits, and the change marked "not yet applied to prod". Write step 0 of the sheet from it: the backup first, then the release, then its own checks. Anything the guide leaves open goes on the sheet as a question for the owner, not as a guess.
- [ ] **Step 2:** Steps 1 to 12 of design 5.5, each with its exact command, what its output must show, and the way back.
- [ ] **Step 3:** What the owner brings: the two names, the Bark key for `~/edge/.env`, the answer on the account type.
- [ ] **Step 4:** The owner reads the sheet before the sitting. Commit.

## Not in this plan

- The move itself, the RunCoach release, and frontdesk's first deploy: the sitting, with the owner watching each step.
- Frontdesk's phone sitting (`docs/phone-test-sheet.md`).
- The merge of each branch into its `main`: RunCoach's right after the move (D6); frontdesk's and the new repo's with the owner's OK after the sitting.
- Traefik, or any other front door.
- A network for each app.

## Notes (UNVERIFIED)

- Everything about real Docker and real Caddy: whether an empty `sites/` starts, whether `caddy validate` needs more than the settings, whether copied certificates are picked up. The sheet's first steps show each before the swap.
- Whether Bark's public server takes the POST the way its docs say. The sheet tests the alert once (design 5.5, step 10).
- Whether the deploy key on this Mac still opens the server.
- What RunCoach's waiting database change needs on the live server. Task 5 reads it; the owner decides at the sheet.
