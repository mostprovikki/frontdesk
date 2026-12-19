# Phone actions (Hold, Lift hold, Retry now) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From the phone the owner can hold a LaunchBox project, lift that hold where the Mac allows it, and retry a handed-back bead through LaunchBox's retry-now route, with each refusal sorted into "moved on" or "not now".

**Architecture:** The LaunchBox client gains three calls and keeps the refusal code. `bead.retry` moves from the poll route to the retry-now route and sorts refusals by code. Two new actions, `project.hold` and `project.unhold`, carry no item: the answer names the project and the hold time the page showed, and the broker re-reads LaunchBox just before acting. The relay passes two more fields; the page gets buttons on the Projects rows.

**Tech Stack:** Node (ESM, `.mjs`, standard library only), `node:test`, LaunchBox's loopback HTTP API, Playwright (WebKit) for the page check.

**Spec:** `docs/superpowers/specs/2026-12-19-phone-actions-design.md` (bead `frontdesk-dec`). Parent design: `docs/superpowers/specs/2026-12-17-stage-a-reach-the-owner-design.md`, section 6.1. LaunchBox's side is in `~/mydevelopment/claude-scheduler`: `server.js` and `lib/projects.js`.

## What the code says (checked 2026-12-19; frontdesk `2d4a9cf`, LaunchBox `f7988b5`)

1. **Retry polls the whole project** (`src/actions.mjs:104`). A capped bead never starts that way, and the card closes on any 404 or 409 (`src/actions.mjs:113`), even on a "not now".
2. **The client drops the refusal code** (`src/launchbox.mjs:37`). `pollProject` has one caller in `src/` and one test (`test/launchbox.test.mjs:42`).
3. **LaunchBox already sends `heldAt` and `phoneMayUnhold`** on `GET /api/projects` (read from the live daemon). The broker drops both (`src/broker.mjs:336`).
4. **The relay passes a fixed list of answer fields** (`relay/relay.mjs:141-146`). `projectId` and `heldAt` are not in it.
5. **A hand-back row's `kind` is `handed-back` or `stranded`** (LaunchBox `lib/inbox.js:129`). A card offers Retry and Skip for both today (`src/broker.mjs:126`), and LaunchBox refuses a stranded retry (`server.js:796`).
6. **A hold stops new beads only** (LaunchBox `server.js:2294-2300`). A run in flight goes on.
7. **A lift with the switch off answers 403 `unhold-needs-mac` before any Touch ID sheet** (LaunchBox `server.js:2311`), unless the caller sends `atMac`.
8. **Live right now:** 0 of 8 projects are held, and "Phone may lift a hold" is off on all 8.

## Decisions for the owner

**Owner's answers, 2026-12-19:** the design is approved; D1 to D3 as recommended on the decision page; build may start.

- **D1.** Hold and Lift hold sit on each project row, not on a card.
- **D2.** A Hold that only the Mac can lift takes a second tap, after the button reads "Hold: only the Mac can lift it". Where the switch is on, one tap holds.
- **D3.** A project action names the project and the hold time the page showed. The broker re-reads LaunchBox just before acting. No one-time code.

## Builder's calls (design section 7, and the review of 2026-12-19)

- An unknown refusal code, or an unreachable LaunchBox, keeps the card.
- A stranded card offers Skip only.
- A Hold on a project that is already held is refused with "already on hold".
- Hold is offered only on rows whose project is `active` or `error`.
- No automated check holds a real project; the live proof is the phone sitting.
- From the review: held rows keep their counts and say "N still running"; an unknown project and one outside the profile get the same 404; the broker re-reads the projects right after a project action.
- Rejected from the review: sending the switch state with a Hold. Only the owner can turn that switch off, at the Mac, and the result is a hold.
- The armed state of a one-way Hold lasts 6 seconds.
- Built in this session by the lead, task by task; one fresh reviewer reads the whole change before the commit.

## Global Constraints

- Node `>= 22`, ESM, the standard library only.
- The broker listens on nothing. The relay judges nothing; the broker checks every answer.
- Order in every action: validate, then check the live state, then act. A refusal changes nothing.
- Nothing about a project outside the profile's folders may reach a snapshot, a push or a log.
- The broker never sends `atMac`.
- Test fakes copy LaunchBox's real shapes from its `server.js` and `lib/`. Do not guess a shape.
- Page: every colour comes from `system.css` tokens; touch targets are at least `44px`; read `~/mydevelopment/skills/dense-product-ui/SKILL.md` before changing the page.
- Wording on the page: Held, Hold, Lift hold. The page-wide "On hold" keeps its name.
- No employer, colleague or machine-user names anywhere. Paths in docs use `~`.
- **No commit and no staging until the owner's OK after Task 5.** Then one commit on `main`; before it `zsh ~/.claude/scripts/employer-scan.sh --staged <repo> <message file>` must exit 0. Nothing is pushed. Skip the commit step of every task.
- Beads mirror this plan: `frontdesk-dec.1` to `frontdesk-dec.5`, chained. Claim a task's bead when starting it; close it with the evidence. Beads stay local.

## Review Focus

- **An answer that waited.** A Hold older than 10 minutes at the relay is refused and calls nothing. Test: Task 3, `a Hold older than 10 minutes is not acted on`.
- **Two taps in one poll.** The first holds; the second is refused, because the projects are re-read for each. Test: Task 3, `two Holds in one poll: the first holds, the second is already on hold`.
- **LaunchBox goes away between the read and the call.** The result is 502 and nothing changes. Test: Task 3, `LaunchBox failing at the call is 502`.
- **A reason that is long or holds a secret.** It is cut and masked before it enters the snapshot. Test: Task 2, `a reason is cut and masked before it leaves`.
- **The hold time is a string, not a date.** The page sends back the string it was given, so a time-zone round trip cannot break the comparison. Check: Task 4, `Lift hold posts project.unhold with the hold time as given`.

## File map

| File | Change | Task |
|---|---|---|
| `src/launchbox.mjs` | the error keeps `code` and `reason`; `retryBead`, `holdProject`, `unholdProject`; `pollProject` goes | 1 |
| `src/actions.mjs` | the two code lists; `bead.retry` on the new route; `project.hold`, `project.unhold`; audit fields | 2, 3 |
| `src/broker.mjs` | Retry now only on a `handed-back` row with a run id; snapshot and answer fields; re-read after a project action | 2, 3 |
| `relay/relay.mjs` | the answer event carries `projectId` and `heldAt` | 3 |
| `test/fakes/launchbox-fake.mjs` | `projectRow`, `projectsBody` | 3 |
| `relay/web/index.html` | Projects rows: counts, Held since, Hold, Lift hold, result note | 4 |
| `scripts/mutants.mjs` | 7 new breaks (18 in all) | 1, 2, 3 |
| `scripts/ui-check.mjs`, `docs/phone-test-sheet.md` | row checks; three new sitting checks | 4 |
| the Stage A design, 6.1 table; `CLAUDE.md` | brought in line | 5 |

---

### Task 1: LaunchBox client

**Files:**
- Modify: `src/launchbox.mjs`, `scripts/mutants.mjs`
- Test: `test/launchbox.test.mjs`

**Interfaces (what Tasks 2 and 3 use):**

| Call | Route | Body | Answers (LaunchBox `server.js`) |
|---|---|---|---|
| `lb.retryBead(projectId, beadId, runId)` | `POST /api/v2/projects/:id/beads/:beadId/retry` | `{ runId }` | 200 `{ ok, projectId, beadId, runId, jobId, capOverridden }`; 409 `{ code, error }`; 503 `{ code: 'busy', error }`; 404 `{ code: 'not-found', error }` |
| `lb.holdProject(projectId)` | `POST /api/v2/projects/:id/hold` | `{}` | 200 `{ ok, projectId, heldAt, phoneMayUnhold }`; 404 `{ error }` |
| `lb.unholdProject(projectId)` | `DELETE /api/v2/projects/:id/hold` | `{}` | 200 `{ ok, projectId, heldAt: null, via }`; 403 `{ code: 'unhold-needs-mac', error }` |

- `LaunchBoxError` gains `.code` and `.reason`: the body's `code` and `error` when each is a string, else `null`.
- `unholdProject` takes one argument and always sends `{}`.
- `pollProject` is removed, with its line in the "write calls" test.

- [ ] **Step 1: Failing tests.**
  - `retryBead posts the run id to the retry-now route`: the body is `{ runId: 'r1' }`.
  - `a refusal carries LaunchBox's code and reason`: a 409 `project-held`, a 503 `busy`, a 500 with no code (`code null`), and an unreachable server (`status 0`).
  - `hold and lift call the project hold route, and a lift never sends atMac`: the DELETE body is `{}` even when a second argument `{ atMac: true }` is passed.
  - `a Mac-only hold refuses with its code`: `status 403`, `code 'unhold-needs-mac'`.
- [ ] **Step 2:** Run `node --test --test-reporter=spec test/launchbox.test.mjs`. Expected: FAIL (`lb.retryBead is not a function`).
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the same file. Expected: all pass. (`npm test` still fails in the two old retry tests of `test/actions.test.mjs`; Task 2 replaces them.)
- [ ] **Step 5: Mutation**, added to `scripts/mutants.mjs`: a lift that sends `{ atMac: true }` turns the third test red.

### Task 2: Retry now

**Files:**
- Modify: `src/actions.mjs`, `src/broker.mjs` (`settleBeads`), `scripts/mutants.mjs`
- Test: `test/actions.test.mjs`, `test/broker.test.mjs`

**Interfaces:**
- `RETRY_STALE` and `RETRY_NOT_NOW`, exported from `src/actions.mjs`, copied from `RETRY_REFUSALS` in LaunchBox `lib/projects.js:30`, with that source in a comment.
- A result may carry extra fields: a refused retry carries `code`. The audit line gains `code`.

| LaunchBox answers | The card | The result |
|---|---|---|
| 200 | closes as answered | 200 |
| a `RETRY_STALE` code | closes as changed | 409, `LaunchBox says the bead moved on (<code>)` |
| a `RETRY_NOT_NOW` code (`busy` comes with a 503) | stays open | 409, `not now: <reason>` |
| anything else | stays open | 502, `LaunchBox refused (<status>)`, plus the reason when there is one |

- The code decides, not the status. The reason is cut and masked (`clip(maskSecrets(...))` from `src/mask.mjs`).
- The guards before the call stay. A card with no run id is refused with 409 and makes no call.
- Skip and Stop the run keep today's behaviour.
- `settleBeads` offers `bead.retry` only when the row's kind is `handed-back` and it has a run id.

- [ ] **Step 1: Failing tests.** The two old poll tests go.
  - `bead.retry calls the retry-now route with the card's run id`: the item ends `answered`.
  - `each moved-on code closes the card as changed`: one case per code in `RETRY_STALE`.
  - `each not-now code keeps the card and says why`: one case per code in `RETRY_NOT_NOW`; a second tap reaches LaunchBox again.
  - `an unknown code or a 500 keeps the card and passes the reason on`.
  - `a reason is cut and masked before it leaves`: a reason with `password=...` and 3000 more characters.
  - `a card without a run id makes no retry call`.
  - `a refused retry writes LaunchBox's code to the audit line`.
  - In `test/broker.test.mjs`: `a handed-back row offers Retry now and Skip; a stranded row offers Skip only`.
- [ ] **Step 2:** Run both test files. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: `fail 0`.
- [ ] **Step 5: Mutations**, added to `scripts/mutants.mjs`:
  - Treating a not-now code as moved-on turns `each not-now code keeps the card` red.
  - Never treating a code as moved-on turns `each moved-on code closes the card` red.

### Task 3: Hold and Lift hold

**Files:**
- Modify: `src/actions.mjs`, `src/broker.mjs`, `relay/relay.mjs`, `test/fakes/launchbox-fake.mjs`, `scripts/mutants.mjs`
- Test: `test/actions.test.mjs`, `test/broker.test.mjs`, `test/relay.test.mjs`

**Interfaces:**
- `ACTIONS` gains `project.hold` and `project.unhold`. The answer is `{ action, projectId, heldAt }`: `heldAt` is `null` for a Hold and the hold's time string for a Lift hold.
- Snapshot project: `{ id, name, state, running, ready, heldAt, phoneMayUnhold }`.
- Relay answer event: gains `projectId` and `heldAt`, each a string or `null`.
- Fake helpers: `projectRow({...})` with LaunchBox's keys (`id`, `name`, `path`, `state`, `heldAt`, `phoneMayUnhold`, `leases: { held }`, `readyCount`) and `projectsBody(rows)`.

| Step | Check | Refusal |
|---|---|---|
| 1 | `projectId` is a non-empty string; a Hold carries `heldAt: null`; a Lift hold carries a non-empty string | 400, before any call |
| 2 | the projects are read from LaunchBox now | 503 `LaunchBox cannot be reached` |
| 3 | the project exists and is inside the profile | 404 `no such project`, the same for both |
| 4 | Hold: the project is not held | 409 `the project is already on hold` |
| 5 | Lift hold: it is held; its `heldAt` is the one sent; `phoneMayUnhold` is true | 409 `the project is not on hold`; 409 `the hold changed`; 403 `this hold can be lifted only at the Mac` (no call) |
| 6 | act | LaunchBox's `unhold-needs-mac` gives 403; a 404 gives 409; anything else 502 |

- A result from step 4 on carries `projectId`; the audit line records it, and `null` before that.
- After a project action that succeeded, the broker re-reads the projects at once.

- [ ] **Step 1: Failing tests.** In `test/actions.test.mjs` (`p1` in the profile, `p9` outside it and held):
  - `project.hold holds an in-profile project`.
  - `a project outside the profile and an unknown one get the same 404, and nothing is written`: Hold and Lift hold; the audit line has `projectId: null`.
  - `a Hold on a held project is 409 and writes nothing`.
  - `a Hold that names a hold time is 400 before any call`.
  - `a Lift hold with no hold time is 400 before any call`.
  - `project.unhold lifts the hold the page showed, where the switch is on`: the DELETE body is `{}`.
  - `a Lift hold that names another hold time is 409 and calls nothing`.
  - `a Lift hold with the switch off is 403 and LaunchBox is not asked`.
  - `a Lift hold on a project not held is 409`.
  - `LaunchBox's own unhold-needs-mac is 403`.
  - `LaunchBox down is 503`, and `LaunchBox failing at the call is 502`.
  - `a project action writes the project id to the audit line`.
  - In `test/relay.test.mjs`: `an answer carries projectId and heldAt as strings or null`.
  - In `test/broker.test.mjs`: `the snapshot carries heldAt and phoneMayUnhold, for in-profile projects only`; `a Hold from the phone reaches LaunchBox, and the next snapshot shows the hold at once`; `two Holds in one poll: the first holds, the second is already on hold`; `a Hold older than 10 minutes is not acted on`.
- [ ] **Step 2:** Run the three test files. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: `fail 0`.
- [ ] **Step 5: Mutations**, added to `scripts/mutants.mjs`; then `node scripts/mutants.mjs` reports 18, all caught:
  - Skipping the profile check turns the "same 404" test red.
  - Skipping the hold-time comparison turns the "another hold time" test red.
  - Skipping the switch check turns the "switch off" test red.
  - Accepting a Hold that names a hold time turns its 400 test red.

### Task 4: The Projects rows on the page

**Files:**
- Modify: `relay/web/index.html`, `scripts/ui-check.mjs`, `docs/phone-test-sheet.md`

**Interfaces:**
- The page posts `{ action: 'project.hold', projectId, heldAt: null }` and `{ action: 'project.unhold', projectId, heldAt }`, with `heldAt` the snapshot's string unchanged.

| Row | Shows |
|---|---|
| not held, `active` or `error` | counts, state, a Hold button |
| not held, any other state | counts, state, no button |
| held, switch on | counts ("N still running" when a run is going), "Held since", a Lift hold button |
| held, switch off | the same, " · lift at the Mac", no button |

- A Hold where the switch is off arms at the first tap ("Hold: only the Mac can lift it") and sends at the second. The armed state ends after 6 seconds or a tap on another button.
- After a tap the button is off and the row says "Sent at", then "Done at" or "Not done: reason" from the snapshot's answers; a refusal turns the button on again. An armed or sent row keeps its state across a snapshot.

- [ ] **Step 1:** Read `~/mydevelopment/skills/dense-product-ui/SKILL.md` and the row and button patterns already on the page.
- [ ] **Step 2: Failing checks** in `scripts/ui-check.mjs`, with four project rows (one per table row above):
  - `a row not held offers Hold; a paused project offers none`.
  - `Hold with the switch off posts nothing at the first tap and warns`.
  - `the second tap posts project.hold with no hold time`.
  - `Hold with the switch on posts at one tap`.
  - `a held row keeps its counts and says still running`.
  - `Lift hold posts project.unhold with the hold time as given`.
  - `a held row with the switch off has no button and says where to lift it`.
  - `project buttons are at least 44px tall`.
  - `a refused project action says why, and the button works again`.
- [ ] **Step 3:** Run `node scripts/ui-check.mjs`. Expected: the new checks FAIL.
- [ ] **Step 4:** Implement.
- [ ] **Step 5:** Run `node scripts/ui-check.mjs`. Expected: every check passes. Look at the Projects screenshot in `shots/`: no clipped text, no sideways scroll.
- [ ] **Step 6:** Add three checks to `docs/phone-test-sheet.md`: a two-tap Hold lifted at the Mac; a one-tap Hold and a Lift hold with the switch on; Retry now on a handed-back card, and on a held project.

### Task 5: Whole check and documents

**Files:**
- Modify: the Stage A design's 6.1 table, `CLAUDE.md` (kept out of git)

- [ ] **Step 1:** `npm test`: `fail 0`. `node scripts/mutants.mjs`: 18 of 18 caught. `node scripts/ui-check.mjs`: all pass.
- [ ] **Step 2:** One fresh reviewer reads the whole change against the spec.
- [ ] **Step 3:** Bring the Stage A action table in line: the `bead.retry` row names the retry-now route and the two kinds of refusal; the hold rows name the guard of D3.
- [ ] **Step 4:** Check the spec's "Done when", items 1 to 6, each against a named test or check.
- [ ] **Step 5:** Update `CLAUDE.md`: phone actions are done; next are the phone sitting and `frontdesk-pbp`.
- [ ] **Step 6:** Ask the owner for the commit. After the OK: stage the changed files by name, run the employer scan, commit once on `main`, close `frontdesk-dec` with the test counts and the commit id.

## Not in this plan

- Flipping "Phone may lift a hold" from the phone. It stays at the Mac behind Touch ID.
- Hold from a handed-back card, and lifting a hold from a card after a `project-held` refusal.
- A Stop for a running bead from the phone. A Hold does not stop one.
- The triage fields of the Inbox (`frontdesk-pbp`). Sealing and the VPS (design 6.4).
- Any LaunchBox change.

## Notes (UNVERIFIED)

- Whether `maskSecrets` hides every secret shape a LaunchBox reason can carry. The test covers `password=`.
- Checked after the build (2026-12-19), through the real client against the live daemon, with two calls that change nothing: a lift on a project that is not held answers 200 `via: 'none'`, so the DELETE body is parsed; a retry of an unknown bead answers 404 with `code: 'not-found'`.
- A real Hold, Lift hold and Retry now from the phone: that is the phone sitting.
