# Sealing and the VPS Implementation Plan

> **For agentic workers:** built task by task, one Sonnet implementer for each task, two at most at once; the lead reviews each task and one fresh reviewer reads the whole change (owner, 2026-12-23). Steps use checkbox (`- [ ]`) syntax.

**Goal:** The relay runs on a VPS and holds only sealed messages; the page is served from a separate static host; the broker runs as a launchd service.

**Architecture:** One sealing module (`relay/web/seal.js`) is loaded by the page and by the broker. Pairing swaps public keys through the relay in a fixed commit-then-reveal order, and the owner compares six letters once. The relay becomes a mailbox of envelopes it cannot open, behind Caddy, beside the owner's own bark-server.

**Tech Stack:** Node `>= 22`, ESM, the standard library only (`crypto.subtle`). The page: plain JavaScript, WebCrypto, IndexedDB. The VPS: Docker Compose, the standard Caddy image, the bark-server image.

**Spec:** `docs/superpowers/specs/2026-12-23-sealing-and-vps-design.md` (reviewed twice on 2026-12-23, the second time with this plan; findings folded in; design and plan approved by the owner on 2026-12-23).

## What the code says (checked 2026-12-23; frontdesk `d8149e5`, LaunchBox `f7988b5`)

1. The relay stores the snapshot and the queued answers as plain JSON (`relay/relay.mjs:53`), copies named fields out of each answer (`:141`), and serves the page (`:193`).
2. Pairing hands the phone one fixed token from `relay/config.json` (`relay/relay.mjs:124`, `:224`).
3. The relay listens on `127.0.0.1`, or on every interface with `--lan` (`relay/relay.mjs:254`).
4. The broker publishes with `relay.putSnapshot(snap)` and reads with `relay.poll(since, wait)` (`src/broker.mjs:311`, `:318`; the client is `src/relay-client.mjs:29`).
5. The 10-minute rule reads the relay's time `ev.at` (`src/broker.mjs:324`). A result carries the relay's number `ev.seq` (`:331`), and the page matches by it (`relay/web/index.html:186`).
6. The broker's state file is read as "anything wrong means empty" (`src/broker.mjs:57`).
7. The page is one file with an inline script (`relay/web/index.html:136` to `548`), keeps its token in localStorage (`:140`), and takes "offline" from the relay's word (`relay/relay.mjs:135`).
8. A typed reply may go to any idle session of the profile (`src/actions.mjs:60`).
9. `frontdesk pair` asks the relay for a code and prints a link (`bin/frontdesk.mjs:110`).
10. Broker tests run against a real relay and a real client (`test/broker.test.mjs:79`). The page checks start their own relay with a clock they control (`scripts/ui-check.mjs:23`).
11. `scripts/mutants.mjs` breaks one line at a time by exact text, in any file, and runs `npm test` (`scripts/mutants.mjs:17`, `:66`). It does not run the page checks.
12. `relay/config.json` and `relay/data/` are git-ignored and exist on this Mac, with tokens and a plain snapshot (`.gitignore:3`). The pattern `config.json` ignores a file of that name in any folder.
13. LaunchBox has one token (`lib/token.js:12`) and keys its Touch ID grace window to it (`lib/approval.js:214`). The broker calls 12 routes (`src/launchbox.mjs:48` to `69`).
14. A LaunchBox bead run cannot start WebKit; `npm test` passes there, 260 of 260 (`frontdesk-px5`, 2026-12-23).
15. Node's `crypto.subtle` and WebKit's gave the same results in the probe of 2026-12-23 (design 4.1).
16. The page reads the state every 5 seconds; the broker sends an unchanged snapshot again only after 60 seconds (`src/broker.mjs:16`, `:304`). So the page reads the same snapshot many times.
17. The profile names herdr as `herdr`, found through PATH (`~/.frontdesk/personal/config.json`, `src/herdr.mjs:19`); a LaunchAgent's PATH does not hold its folder.
18. A push carries a link to `<publicUrl>/#item=<id>` (`src/broker.mjs:208`).
19. The relay writes its config, with both tokens, beside `relay.mjs` (`relay/relay.mjs:220`), outside the data folder.

## Decisions for the owner

Answered by the owner on 2026-12-23, on the night-1 page and the page that explained sealed messages.

| # | Decision | Assumed | Answer |
|---|---|---|---|
| D1 | How the sealing is built (design A1) | The browser's own crypto | As assumed |
| D2 | A taken-over VPS could run commands on the Mac (A2) | The page on a separate static host | As assumed: a separate static host |
| D3 | A proof per Hold tap (A3) | None; sealing is the proof | As assumed (no objection) |
| D4 | The broker's own LaunchBox token (A4) | Later. None of the broker's 12 routes raises an approval today, so the gain is least privilege only. Task 10 stays here as optional | Later |
| D5 | Run Task 1 through LaunchBox, unattended | Yes: it needs `npm test` only, and no unattended bead has yet edited and committed under the fixed sandbox. The run works on its own branch from `main`; the lead merges that branch into `window/2026-12-23` (new files only) and adds the two breaks to `scripts/mutants.mjs`. Its bead carries the whole task, because the run cannot see this plan | Yes. Labelled on 2026-12-23; LaunchBox started the run the same evening |
| D6 | The shape of the commits on `main` | One commit for this plan, as before; the task commits stay on the branch until then | As assumed (no objection) |
| D7 | Which static host serves the page | The owner names it. It must give the page a host name used by nothing else: any other page on the same host name could use the phone's keys (review of 2026-12-24) | open |
| D8 | The two host names on the VPS | The owner names them, or allows names that embed the server's address | open |
| D9 | What a push tap opens | The push keeps its link; a page with no keys offers no pairing and says to open Frontdesk from the Home Screen. Decided again after Task 0 | Built as assumed. On 2026-12-24 the owner chose to build Task 6 before the phone probe; the probe's answer may still drop that state. Probe of 2026-12-26: a link opens the default browser, whose storage is apart, so the state stays |

## Builder's calls (design section 7, and the review of 2026-12-23)

- Commit first, then reveal, in the order of design 5.2. The laptop and the phone each enforce their half; the relay enforces it too, but is not trusted to.
- A random `iv`. The counter is the larger of "the last one plus 1" and the clock in milliseconds, and is only for replay.
- The check code is six letters in two groups, from an alphabet without I and O.
- Results name the answer's own counter. The relay's number stays only as the mailbox position.
- The relay never serves the page, in tests too. The page checks serve it from a second local address.
- The page's settings file is `settings.json`, because `config.json` is git-ignored everywhere (finding 12).
- The rate limit and the queue cap live in the relay. Caddy is the standard image.
- Page guards are broken by a second list in `scripts/mutants.mjs` whose gate is the page checks.
- `--lan` and the unsealed path are removed. No flag brings them back.
- A snapshot may be opened again with the same counter; an answer may not. The last accepted answer counter is kept for each pairing.
- The phone confirms too: "They match" or "They differ". Every pairing gets a new phone token.
- The relay's config path is a setting, so on the VPS it lives in the data volume.
- Task 4 is one switch, not two: a half-sealed step in between would be the unsealed path this plan forbids. Its implementer gets 300 tool calls.

## Global Constraints

- Node `>= 22`, ESM, the standard library only. No build step.
- The broker listens on nothing. Local commands get an argument list, never a shell string.
- There is no unsealed path and no switch for one. Without a pairing the broker publishes nothing.
- A key, a shared key, a counter or a pairing value never reaches a log, a snapshot, a push or the audit file. A refused envelope is logged by its reason word only.
- The relay judges nothing about items. The broker checks every answer after it opens it.
- Order in every action: validate, then check the live state, then act. A refusal changes nothing.
- A push says only "Test" and an id.
- Test fakes copy real shapes. A fake relay is used only where a test needs a relay that cheats.
- Page: every colour comes from `system.css` tokens; touch targets are at least `44px`; text goes on the page as text, never as HTML; read `~/mydevelopment/skills/dense-product-ui/SKILL.md` before changing the page.
- No employer, colleague or machine-user names anywhere. Paths in docs use `~`. Sample data uses fictional names and `example.com`.
- **Commits:** one commit for each task on the branch `window/2026-12-23`, in the worktree `.worktrees/window`. Before each, `git var GIT_AUTHOR_IDENT` shows the noreply address and `zsh ~/.claude/scripts/employer-scan.sh --staged <worktree> <message file>` exits 0. Nothing reaches `main` and nothing is pushed without the owner's OK.
- **Gates:** `npm test` after every task. `node scripts/ui-check.mjs` where a task says so; it cannot run in a LaunchBox bead run. `node scripts/mutants.mjs` is run by the lead only, when no implementer works in that worktree: it rewrites sources for about 7 minutes.
- **Implementers:** one task each, at most 150 tool calls (300 for Task 4), no subagents of their own, "UNVERIFIED" instead of a guess.
- Beads mirror this plan: `frontdesk-9ia.3.1` to `.11`, chained, and `frontdesk-9ia.3.12` for Task 0. Claim a task's bead when starting it; close it with the evidence. Beads stay local.

## Review Focus

- **The same snapshot read twice.** The page reads it every 5 seconds and after every reload; it must show, with no error. Test: Task 1, `a snapshot with the same counter opens again, and an answer does not`; Task 6, `after a reload the current snapshot shows`.
- **The service's environment.** Under launchd herdr must be found, or no dialog is ever pushed. Test: Task 8, `install resolves herdr to an absolute path and refuses when it is not found`.
- **A relay that reorders the pairing requests.** It must get no reveal and no key early. Test: Task 3, `the phone's key is refused before the commitment was fetched`; Task 5, `a relay that holds back the commitment until after the reveal gets no reveal`.
- **A lost or restored state file on the laptop.** The phone must keep opening snapshots. Test: Task 4, `a deleted state file does not stop the phone from opening the next snapshot`.
- **A phone whose clock is wrong.** Its answers are refused with a reason the owner can act on. Test: Task 4, `an answer whose own time is 3 minutes ahead is refused and says the phone's clock`.
- **Two taps in quick succession.** Both are performed, in order. Check: Task 6, `two quick taps arrive in order`.
- **The Mac's test files on the VPS.** The deploy ships tracked files only. Test: Task 9, `the shipped file list holds nothing that git ignores`.
- **Junk from a leaked phone token.** The mailbox refuses past its cap and loses nothing real. Test: Task 7, `the queue refuses past its cap and drops nothing`.

## File map

| File | Change | Task |
|---|---|---|
| `relay/web/seal.js` | New: keys, commitment, check code, seal, open, counter | 1 |
| `relay/web/index.html`, `relay/web/app.js` | The script moves to `app.js`; a Content-Security-Policy; then pairing, sealed state and answers | 2, 6 |
| `relay/relay.mjs` | No page, one allowed origin, listen address; pairing requests; envelopes only; limits | 2, 3, 4, 7 |
| `src/pairing.mjs` | New: read, write and delete `pairing.json`; the derived keys | 4 |
| `src/relay-client.mjs`, `src/broker.mjs` | Seal the snapshot, open the answers, the phone's own time, results by counter | 4 |
| `src/pair.mjs`, `bin/frontdesk.mjs` | New: the laptop's side of pairing; `pair`, `pair --reset`, `service` | 5, 8 |
| `src/service.mjs` | New: the LaunchAgent file and its install | 8 |
| `deploy/` | New: Compose file, Caddyfile, `deploy.sh`, `page.sh`, `check.sh` | 9 |
| `scripts/ui-check.mjs` | The page on a second local address; a test laptop that pairs and seals | 2, 6 |
| `scripts/mutants.mjs` | New breaks; a second list gated by the page checks | 1, 3, 4, 5, 6, 7 |
| `test/*.test.mjs` | `seal`, `pairing`, `pair`, `service`, `deploy` new; `relay`, `relay-client`, `broker`, `cli` changed | 1 to 9 |
| `docs/phone-test-sheet.md`, `CLAUDE.md`, the Stage A design | Rewritten or noted for the VPS and sealing | 11 |
| LaunchBox `lib/token.js`, `server.js`, `lib/approval.js` | The broker's own token (other repo, own worktree) | 10 |

## Order and lanes

- **Task 0 comes before Task 6:** the page is not built on facts no iPhone has checked. Changed by the owner on 2026-12-24: Task 6 is built first, and the probe then confirms or changes it. The risk taken: if the iPhone cannot keep a key that cannot be exported, the key storage is built again.
- **Lane A, in `.worktrees/window`:** Tasks 1, 2, 3, 4, 5, 6, 7, 8, 11. Task 3 was started before Task 2, on 2026-12-23, while D2 was still open; the two change `relay/relay.mjs` in different places.
- **Lane B, beside lane A:** Task 9 in its own worktree (new files only), and Task 10 in a LaunchBox worktree.
- `npm test` passes after every task. `node scripts/ui-check.mjs` passes after Tasks 2 and 3, **fails after Tasks 4 and 5**, and passes again from Task 6.

### Task 0: The phone probe (the owner's hands, 15 minutes, before Task 6)

**Files:**
- Create: `scripts/phone-probe/index.html` (one self-contained page, no data of the owner's in it)

**What it shows on the phone, each as a line that says yes or no:**
- the browser's crypto is there over https; a key pair that cannot be exported is made and kept in IndexedDB;
- the key is still there after the page is closed and opened again;
- opened from the Home Screen: whether it sees what Safari stored (a marker written in Safari first);
- whether the page runs as a Home Screen page or in the browser.

- [ ] **Step 1:** Build the page from the thrown-away probe of design 4.1. Check it in WebKit at iPhone size first.
- [ ] **Step 2:** The owner uploads it to the static host (D7) and opens it in Safari, then adds it to the Home Screen and opens it there.
- [ ] **Step 3:** The owner taps one test push whose link points at the probe page, and says where it opened.
- [ ] **Step 4:** Write the answers into section 11 of the design and into D9. If a Home Screen page shares Safari's storage and a push opens it, the "no pairing from a link" state of Task 6 is dropped.

### Task 1: The sealing module

**Files:**
- Create: `relay/web/seal.js`, `test/seal.test.mjs`
- Modify: `scripts/mutants.mjs`

**Interfaces (what Tasks 3 to 6 use):**

| Call | Gives |
|---|---|
| `makeKeyPair({ extractable })` | an ECDH P-256 pair `{ publicKey, privateKey }` |
| `exportPublic(key)`, `importPublic(text)` | the public key as base64url text, and back |
| `exportPrivate(key)`, `importPrivate(jwk)` | the laptop's private key as JWK, and back |
| `commitment(publicText, nonceText)` | base64url SHA-256 of both |
| `checkCode(laptopPublicText, phonePublicText)` | six letters, as `ABC DEF` |
| `deriveKeys(privateKey, peerPublicText, laptopPublicText, phonePublicText)` | `{ pid, toPhone, toLaptop }` |
| `seal(key, { dir, pid, n }, value)` | the envelope `{ v: 1, pid, n, iv, ct }` |
| `open(key, { dir, pid, last, allowEqual }, envelope)` | `{ ok: true, value, n }`, or `{ ok: false, reason }`; `allowEqual` is true only for a snapshot |
| `nextCounter(last, nowMs)` | the larger of `last + 1` and `nowMs` |
| `isEnvelope(body)` | true for the envelope shape with bounded lengths |

- `dir` is `'to-phone'` or `'to-laptop'`. `reason` is one of `shape`, `version`, `pairing`, `seal`, `counter`.
- The file runs unchanged in Node and in the page: it uses `globalThis.crypto.subtle` and nothing from Node.

- [ ] **Step 1: Failing tests.**
  - `a value sealed for the phone opens with the phone's keys`
  - `a value sealed for the laptop opens with the laptop's keys`
  - `an envelope moved to the other direction is refused`: reason `seal`.
  - `an envelope of another pairing is refused`: reason `pairing`.
  - `a changed counter, iv or text is refused`: reason `seal`.
  - `a counter not above the last accepted is refused`: reason `counter`.
  - `a snapshot with the same counter opens again, and an answer does not`: `allowEqual` true and false; a lower one is refused in both.
  - `a body that is not an envelope is refused`: reason `shape`, also for a `ct` over the limit.
  - `two seals of the same value differ`
  - `the check code for fixed keys is the same six letters on both sides`
  - `a different phone key gives different letters`
  - `a commitment matches its key and bytes, and a changed byte fails`
  - `a counter after a lost state is still higher`: `nextCounter(0, now)` is `now`.
  - `the laptop's private key survives a save and a load; a key made as not exportable refuses export`
- [ ] **Step 2:** Run `node --test --test-reporter=spec test/seal.test.mjs`. Expected: FAIL (the module is missing).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same file, then `npm test`. Expected: all pass.
- [ ] **Step 5: Mutations**, added to `scripts/mutants.mjs`: leaving the direction out of the bound data turns the third test red; skipping the counter check turns the sixth red; treating every message as a snapshot turns the seventh red.
- [ ] **Step 6:** Commit.

### Task 2: The page leaves the relay

**Files:**
- Create: `relay/web/app.js`
- Modify: `relay/web/index.html`, `relay/relay.mjs`, `bin/frontdesk.mjs`, `scripts/ui-check.mjs`, `scripts/mutants.mjs`
- Test: `test/relay.test.mjs`, `test/cli.test.mjs`

**Interfaces:**
- `createRelay({ ..., allowOrigin })`. A request with that `Origin` gets the CORS answer; another `Origin` is refused with 403; a request with no `Origin` (the broker) passes to the token check as before.
- The relay's config gains `listen` (default `127.0.0.1`), `allowOrigin` and `trustProxy`. Its path comes from `FRONTDESK_RELAY_CONFIG`, else it stays beside `relay.mjs`. When that variable is set, the data file is `relay.json` in the same folder as the config, because on the VPS the `relay/` folder is mounted read-only (Task 9, built: `deploy/compose.yaml` sets `/data/config.json` and port 8787). `--lan` and `lanAddresses` are removed.
- The page reads `settings.json` beside it, `{ relay: "<address>" }`, and sends every request there.
- The page's Content-Security-Policy carries the literal `__RELAY_ORIGIN__` where the relay's address goes. `deploy/page.sh` (Task 9) and the static server of the page checks replace it; a page that still carries the placeholder cannot reach any relay.
- `frontdesk pair` prints `<publicUrl>/#pair=<code>` and stops with a message when `publicUrl` is empty.

- [ ] **Step 1: Failing tests** (`test/relay.test.mjs`, `test/cli.test.mjs`).
  - `the relay serves no page`: `/`, `/index.html` and `/system.css` are 404.
  - `the allowed origin gets the CORS answer and another origin is refused`: 403.
  - `a preflight from the allowed origin answers 204 with the methods and headers the page uses`
  - `a request with no origin still needs its token`
  - `the listen address comes from the config, and --lan is refused as an unknown flag`
  - `the config path comes from the environment, and the tokens are written there`
  - `pair without a public address says to set publicUrl`
- [ ] **Step 2:** Run both files. Expected: FAIL (the page is still served).
- [ ] **Step 3:** Implement. Move the script as it is; change no behaviour of the page.
- [ ] **Step 4: Page checks.** `scripts/ui-check.mjs` serves `relay/web/` and a `settings.json` from a second local address. Every existing check passes, plus: `the page has no inline script and carries a Content-Security-Policy`; `the page talks only to the relay named in settings.json`.
- [ ] **Step 5: Mutation:** answering every origin as allowed turns the second test red.
- [ ] **Step 6:** `npm test`, then commit.

### Task 3: The pairing requests on the relay

**Files:**
- Modify: `relay/relay.mjs`, `src/relay-client.mjs`, `bin/frontdesk.mjs`, `scripts/mutants.mjs`
- Test: `test/relay.test.mjs`, `test/relay-client.test.mjs`

**Interfaces (what Tasks 5 and 6 use):**

| Side | Request | Body | Answers |
|---|---|---|---|
| laptop | `POST /b/pairing` | `{ commit }` | 200 `{ code, validForSeconds }` |
| phone | `POST /api/pair` | `{ code }` | 200 `{ token, commit }`; 403 wrong code; 410 no code active |
| phone, with the token | `POST /api/pair/key` | `{ pub }` | 200 `{ ok }`; 409 before the commitment was fetched, or when a key is there |
| laptop | `GET /b/pairing?wait=` | | 200 `{ pub }`, `pub` null while none |
| laptop | `POST /b/pairing/reveal` | `{ pub, nonce }` | 200 `{ ok }`; 409 before the phone's key is there |
| phone, with the token | `GET /api/pair/reveal?wait=` | | 200 `{ pub, nonce }`, nulls while none |
| laptop | `POST /b/pairing/cancel` | `{}` | 200 `{ ok }`, and a new phone token |
| laptop | `POST /b/reset` | `{}` | 200 `{ ok }`: a new phone token, the snapshot and the queue emptied, the pairing cleared |

- The phone token moves into the data file. `config.json`'s value is used once, when the data file has none. **Every pairing gets a new phone token** when the right code is given, so an earlier phone's token stops working.
- The relay prints no pairing code at start (`relay/relay.mjs:259`): a code needs a commitment.
- The client's `newPairingCode()` becomes `startPairing(commit)`. `frontdesk pair` says it is being rebuilt and exits 1 until Task 5.
- The pairing code keeps its rules: 6 digits, 10 minutes, one use, dead after 5 wrong tries.

- [ ] **Step 1: Failing tests.**
  - `a pairing code comes only with a commitment`
  - `the right code gives the token and the commitment, once`
  - `the phone's key is refused before the commitment was fetched`
  - `a reveal is refused until the phone's key is there`
  - `the laptop's wait ends when the phone's key arrives`
  - `cancel drops the pairing and the old phone token stops working`
  - `reset gives a new phone token and empties the snapshot and the queue`
  - `the phone token survives a restart of the relay`
  - `each pairing gives a new phone token and the old one stops working`
  - `startPairing sends the commitment and gives six digits` (`test/relay-client.test.mjs`).
  - `five wrong codes cancel the code`
- [ ] **Step 2:** Run the file. Expected: FAIL (`POST /api/pair/key` is 404).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test`. Expected: all pass. The old `/api/pair` answer shape changes; the page's old pairing still works because it reads only `token`, so the page checks still pass with a commitment given by their harness.
- [ ] **Step 5: Mutation:** accepting a reveal before the phone's key turns the fourth test red.
- [ ] **Step 6:** Commit.

### Task 4: The switch: the relay stores envelopes, the broker seals and opens

**Files:**
- Create: `src/pairing.mjs`, `test/pairing.test.mjs`
- Modify: `relay/relay.mjs`, `src/relay-client.mjs`, `src/broker.mjs`, `bin/frontdesk.mjs`, `scripts/mutants.mjs`
- Test: `test/relay.test.mjs`, `test/relay-client.test.mjs`, `test/broker.test.mjs`

**Interfaces:**
- `pairing.json` in the profile folder, mode 600: `{ pid, laptopPrivate, laptopPublic, phonePublic, pairedAt }`.
- `loadPairing(dir)` gives `{ pid, toPhone, toLaptop }` or `null`. `savePairing(dir, values)`. `deletePairing(dir)`.
- Relay: `PUT /b/snapshot` takes `{ sealed }`. `GET /api/state` gives `{ sealed, now, laptopSeenAt }`, `sealed` null before the first. `POST /api/answer` takes `{ sealed }` and answers 202 `{ queued, seq }`. Events are `{ seq, at, sealed }`. A body that fails `isEnvelope` is 400.
- A sealed answer's value is today's answer fields plus `sentAt`, the phone's clock in milliseconds.
- A result in the snapshot is `{ n, ok, status, error, at }`, `n` being the answer's counter.
- The broker's state file gains the last snapshot counter and, for each `pid`, the last accepted answer counter.
- The test harness in `test/broker.test.mjs` gains a paired test phone: `phone.seal(answer)` and `phone.open(state)`.

- [ ] **Step 1: Failing tests.**
  - `no pairing means no snapshot is sent, and status says to run frontdesk pair`
  - `the snapshot at the relay is an envelope and opens with the phone's keys`
  - `an answer sealed by the phone is performed`
  - `an unsealed answer is refused and performs nothing`
  - `a Hold posted with the phone token and no key is refused` ("Done when" 5).
  - `a replayed answer is refused`: reason `counter`.
  - `an answer sealed for the other direction is refused`
  - `an answer whose own time is over 10 minutes old is refused`, with a fresh relay time.
  - `an answer whose own time is 3 minutes ahead is refused and says the phone's clock`
  - `a result names the answer's own counter`
  - `a deleted state file does not stop the phone from opening the next snapshot`
  - `plain JSON is refused on the snapshot and on an answer`: 400.
  - `the relay's data file holds no marker text after a dialog, a reply and a hold` ("Done when" 1); the stored snapshot, opened with the phone's keys, holds it.
  - `a new pairing starts its answer counter afresh`: a high counter of an earlier pairing does not refuse the new phone.
  - `no key, counter or pairing value appears in the log or the audit file`
- [ ] **Step 2:** Run the three files. Expected: FAIL (the relay still stores plain JSON).
- [ ] **Step 3:** Implement. Every existing broker test now goes through the paired test phone. This task's implementer gets 300 tool calls.
- [ ] **Step 4:** `npm test`. Expected: all pass. `node scripts/ui-check.mjs` fails from here until Task 6.
- [ ] **Step 5: Mutations:** performing an answer that did not open turns the fourth test red; ignoring the phone's own time turns the eighth red; storing a body without the envelope check turns the twelfth red; not keeping the last counter turns the sixth red.
- [ ] **Step 6:** Commit.

### Task 5: `frontdesk pair` and `frontdesk pair --reset`

**Files:**
- Create: `src/pair.mjs`, `test/pair.test.mjs`
- Modify: `bin/frontdesk.mjs`, `src/relay-client.mjs`, `scripts/mutants.mjs`
- Test: `test/cli.test.mjs`

**Interfaces:**
- `runPairing({ relay, dir, ask, say, now, waitMs, pageUrl })` gives `{ ok: true, pid }` or `{ ok: false, reason }`. `ask(question)` gives the typed line. Before it asks, it prints the page host and "pair only in Frontdesk on the Home Screen".
- The relay client gains `startPairing(commit)`, `phoneKey(waitMs)`, `reveal(pub, nonce)`, `cancelPairing()`, `reset()`.
- A reset that could not reach the relay leaves a file `reset-owed` in the profile folder.

- [ ] **Step 1: Failing tests.**
  - `pair reveals only after the phone's key arrived`: a fake relay records the order.
  - `y writes pairing.json with mode 600`
  - `anything but y cancels: no pairing.json, and the relay is told`
  - `a relay that swaps the phone's key gives letters that differ from the phone's`
  - `a relay that holds back the commitment until after the reveal gets no reveal`
  - `no phone within 10 minutes ends with no pairing`
  - `pair prints the page host before it asks`
  - `pair --reset deletes pairing.json first, then resets the relay, then pairs`
  - `pair --reset with the relay unreachable still deletes pairing.json and says the reset is owed`
  - `the next pair does the owed reset first`
  - `after a reset the old phone opens nothing and its answers are refused` ("Done when" 4).
- [ ] **Step 2:** Run `node --test --test-reporter=spec test/pair.test.mjs`. Expected: FAIL (the module is missing).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test`. Expected: all pass.
- [ ] **Step 5: Mutations:** revealing before the phone's key is held turns the first test red; saving the pairing without asking turns the third red; keeping `pairing.json` on a reset turns the eleventh red.
- [ ] **Step 6:** Commit.

### Task 6: The page pairs and seals

**Files:**
- Modify: `relay/web/app.js`, `relay/web/index.html`, `scripts/ui-check.mjs`, `scripts/mutants.mjs`

**Interfaces:**
- The page's IndexedDB holds the key pair, the laptop's public key and the counters. The token stays in localStorage.
- The page's side of pairing, in order: the code, then the token and the commitment, then its own keys, then its key sent, then the reveal checked against the commitment, then the letters shown.
- `scripts/ui-check.mjs` gains a test laptop: Node code that pairs with the page through the real relay and seals snapshots.
- `scripts/mutants.mjs` gains a second list whose gate is `node scripts/ui-check.mjs`.

- [ ] **Step 1: Failing page checks.**
  - `pairing shows six letters and they match the laptop's`
  - `the letters stay until They match is tapped and the first sealed snapshot opens`
  - `They differ unpairs the phone and shows nothing of the laptop`
  - `the phone sends its key only after it has the commitment`: read from the relay's request log.
  - `a reveal that does not match the commitment stops the pairing and says so`
  - `a sealed snapshot opens, and every earlier check passes on it`
  - `the same snapshot read twice shows with no error`
  - `after a reload the current snapshot shows`
  - `an older snapshot is refused with its own text, not as laptop offline`
  - `offline comes from the sealed laptop time`
  - `a key that no longer matches says to pair again`
  - `an answer leaves the phone sealed, with its own time and counter`
  - `two quick taps arrive in order`
  - `a result is matched by the answer's counter`
  - `without crypto.subtle the page says sealing needs https`
  - `Unpair this phone removes the token, the keys and the counters`
  - `a page with no keys and no pairing link offers no pairing and says to open Frontdesk from the Home Screen`
- [ ] **Step 2:** Run `node scripts/ui-check.mjs`. Expected: FAIL at the first check (the page cannot read `sealed`).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run it again, then `npm test`. Expected: all pass.
- [ ] **Step 5: Mutations**, in the page list: sending the key with the pairing code turns `the phone sends its key only after it has the commitment` red; skipping the commitment check turns `a reveal that does not match the commitment stops the pairing and says so` red; accepting an older snapshot turns `an older snapshot is refused with its own text, not as laptop offline` red.
- [ ] **Step 6:** Commit.

### Task 7: The relay's limits

**Files:**
- Modify: `relay/relay.mjs`, `scripts/mutants.mjs`
- Test: `test/relay.test.mjs`

**Interfaces:** `createRelay({ ..., rate: { pairPerMin, perMin }, queueMax, trustProxy })`. Over a limit the answer is 429 with `retry-after`. With `trustProxy` on, the client address is the value of `X-Forwarded-For`, which the Caddyfile of Task 9 sets to the one real address.

- [ ] **Step 1: Failing tests.**
  - `the pairing requests are limited for each address`
  - `other requests have a looser limit`
  - `a limited address does not slow another one`
  - `the address comes from the proxy header only when trustProxy is on`
  - `the queue refuses past its cap and drops nothing`
- [ ] **Step 2:** Run the file. Expected: FAIL (no limit).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test`, then `node scripts/ui-check.mjs`. Expected: all pass.
- [ ] **Step 5: Mutations:** never counting a request turns the first test red; never checking the cap turns the fifth red.
- [ ] **Step 6:** Commit.

### Task 8: The broker as a launchd service

**Files:**
- Create: `src/service.mjs`, `test/service.test.mjs`
- Modify: `bin/frontdesk.mjs`
- Test: `test/cli.test.mjs`

**Interfaces:**
- `plist({ label, node, bin, profile, logFile, path })` gives the file's text. The label is `local.frontdesk.broker.<profile>`. `path` is the service's PATH and holds the folder of herdr.
- `install`, `uninstall` and `status` take an injected `exec(file, args)`; each call is an argument list.
- `frontdesk service install | uninstall | status`.

- [ ] **Step 1: Failing tests.**
  - `the plist names the absolute paths of node and of this repo, starts at login and restarts when it dies`
  - `install writes the plist and boots it, as an argument list`
  - `install twice replaces the first`
  - `uninstall boots it out and removes the file`
  - `status says running, stopped or not installed, and when the node it named is gone`
  - `install resolves herdr to an absolute path and refuses when it is not found`
  - `the plist's PATH holds the folder of herdr`
  - `install refuses to run from a worktree`
  - `the log is cut to its last part at start`
- [ ] **Step 2:** Run `node --test --test-reporter=spec test/service.test.mjs`. Expected: FAIL (the module is missing).
- [ ] **Step 3:** Implement. No test touches the real `launchctl` or `~/Library`.
- [ ] **Step 4:** `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit. The real install is the owner's, at the sitting.

### Task 9: The deploy folder (lane B)

**Files:**
- Create: `deploy/compose.yaml`, `deploy/Caddyfile`, `deploy/deploy.sh`, `deploy/page.sh`, `deploy/check.sh`, `test/deploy.test.mjs`

**Interfaces:**
- `deploy/deploy.sh <ssh host> <relay name> <push name> <page origin>`: ships the tracked files of `relay/` and `deploy/`, writes the relay's config in the data volume (`allowOrigin`, `listen`, `trustProxy`), starts the three services, waits for `/healthz` over https. With a missing argument it prints its usage and exits 2. Before it starts anything it stops with a message when Docker is missing or when port 80 or 443 is taken on the server; it never installs Docker by itself.
- `deploy/page.sh <relay address> <out folder>`: writes the page's files and `settings.json` there, and puts the relay's address into the page's Content-Security-Policy.
- `deploy/check.sh <ssh host> <relay name> <marker>`: the live checks of design section 6.

- [ ] **Step 1: Failing tests** (no network, no SSH).
  - `the shipped file list holds nothing that git ignores`: it names neither `relay/config.json` nor `relay/data`.
  - `only caddy publishes ports, and only 80 and 443`
  - `the relay service runs as a non-root user with its data in a volume`
  - `every image is pinned`
  - `bark-server gets a URL prefix from the environment and no published port`
  - `every service has a cap on its log size`
  - `page.sh writes the page's files and a settings.json that names the relay`
  - `page.sh puts the relay's address into the page's Content-Security-Policy`
  - `the relay's config and tokens live in the data volume, so a second deploy keeps them`
  - `deploy.sh writes the page origin, the listen address and trustProxy into the relay's config`
  - `each script passes a syntax check and stops with usage when an argument is missing`
- [ ] **Step 2:** Run `node --test --test-reporter=spec test/deploy.test.mjs`. Expected: FAIL (the folder is missing).
- [ ] **Step 3:** Implement. Nothing here is run against a real server in this task.
- [ ] **Step 4:** `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit.

### Task 10: The broker's own LaunchBox token (optional; lane B, LaunchBox repo; only if the owner answers D4 with "in this build")

**Files (LaunchBox, in a worktree there):** `lib/token.js`, `server.js`, `lib/approval.js`, their tests. frontdesk: `docs/phone-test-sheet.md` names the new `launchbox.tokenFile`.

**Interfaces:** a second token in `~/.launchbox/frontdesk.token`, mode 600, made at start. Its scope is the 12 routes of finding 13.

- [ ] **Step 0:** Read LaunchBox's token check and approval code and write the findings into this task before any test (the design read only two lines of it).
- [ ] **Step 1: Failing tests.**
  - `the broker token is accepted on each of its 12 routes`
  - `the broker token is refused on any other route`: 403.
  - `a call with the broker token never raises an approval; the route answers refused`
  - `a grace window earned with the Mac token does not open for the broker token`
  - `the broker token file is made with mode 600, inside the data folder`
- [ ] **Step 2 to 4:** Red, implement, `npm test` there with Node 26.
- [ ] **Step 5: Mutations:** letting the broker token through on every route turns the second test red; keying the grace window to "any valid token" turns the fourth red.
- [ ] **Step 6:** Commit on the LaunchBox branch. Merge and the daemon restart wait for the owner's OK.

### Task 11: Whole check and documents

- [ ] **Step 1:** `npm test`; `node scripts/ui-check.mjs`; `node scripts/mutants.mjs` with both lists. Every break is caught and every source is restored.
- [ ] **Step 1b: Two gaps left by Task 9.** `deploy/token.sh <ssh host>`: reads the relay's broker token on the server and writes it, with the relay's address, into the profile config on the laptop, without printing it; a test with a fake ssh. And the push site in `deploy/Caddyfile` loses its access log: an encrypted push carries the Bark device key in its path.
- [ ] **Step 2:** Rewrite `docs/phone-test-sheet.md` for the VPS: add to the Home Screen first, then pair; the letters; the sealing checks; `frontdesk service install`; the "After" steps with `pair --reset`.
- [ ] **Step 3:** Update `CLAUDE.md` (what the repo is, build and test, the rules that are easy to break) and note sections 6.2 and 6.4 of the Stage A design as built.
- [ ] **Step 4:** One fresh reviewer reads the whole change, with no word of the earlier reviews. Fold the findings.
- [ ] **Step 5:** The page for the owner: what was built, the gates, the review, the open decisions, and the commit to `main` for the owner's OK.

## Not in this plan

- The VPS deploy itself and the phone sitting (`frontdesk-9ia.4`): the owner's SSH host, host names, static host and phone.
- "Typed text off unless switched on at the Mac", unless the owner picks it under D2.
- Stop from the phone, Hold from a card, Stage B (`frontdesk-9ia.6`, `.5`, `.7`).
- Key rotation, a second phone, a change to the push text.
- Letting WebKit start inside a LaunchBox bead run.

## Notes (UNVERIFIED)

- Whether WebKit in the page checks allows the page on one local address to call the relay on another with the CORS answer of Task 2. If not, the checks need two host names.
- Whether a Content-Security-Policy written in the page is enough for the two font hosts the page loads from, and on the chosen static host.
- Whether the page list of `scripts/mutants.mjs` (about 2 minutes for each break) is fast enough to run in Task 11, or needs to be cut to the three breaks of Task 6.
- Everything in section 11 of the design: real Safari, Home Screen storage, the bark-server facts, a certificate for a host name that embeds an address.
- Task 10's file list: LaunchBox's check was read only at `lib/token.js` and `lib/approval.js:214`.
- Whether a push tap opens the browser or the Home Screen page: Task 0 answers it.
- Whether a device key leaked from the VPS lets anyone send pushes from elsewhere for good.
