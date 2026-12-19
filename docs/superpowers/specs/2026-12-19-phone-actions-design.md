# Phone actions on LaunchBox's routes: Hold, Lift hold, Retry now

Bead `frontdesk-dec`. Short design, written and approved by the owner on 2026-12-19. An
independent review the same day said fix then ship; its findings are folded in (the running
count on held rows, one 404 for unknown and out-of-profile projects, the re-read after a tap).
It fills in the `project.hold`, `project.unhold` and `bead.retry` rows of the action table in
the Stage A design, section 6.1 (`2026-12-17-stage-a-reach-the-owner-design.md`).

## 1. Intent

From the phone the owner can hold a LaunchBox project, lift that hold where they allowed it at
the Mac, and retry a handed-back bead now. A push is only worth sending if one guarded answer
can go back. Today Retry from the phone polls the whole project, which never starts a capped
bead, and the card closes on any 404 or 409, even when LaunchBox only said "not now".

## 2. Goals, non-goals, anti-goals

**Goals**
- Retry now uses LaunchBox's retry-now route, which steps past the 3-tries cap once.
- A refusal is sorted: "the bead moved on" closes the card; "not now" keeps it and says why.
- Hold and Lift hold work from the Projects rows of the phone page.

**Non-goals**
- Flipping "Phone may lift a hold" from the phone. It stays at the Mac behind Touch ID.
- Hold from a handed-back card. Lifting a hold from a card after a `project-held` refusal.
- Any change to Skip or Stop the run.
- The triage fields of the Inbox (`frontdesk-pbp`). Sealing and the VPS (design 6.4).
- Any LaunchBox change. Its routes are live on main `f7988b5`.

**Anti-goals**
- An action that lands on a project outside the profile's folders.
- A phone tap that raises a Touch ID sheet at the Mac, or lifts a Mac-only hold.
- A card closed on a "not now".

## 3. Constraints

- The broker listens on nothing. The relay judges nothing; the broker checks every answer.
- Order in every action: validate, then check the live state, then act. A refusal changes nothing.
- Test fakes copy LaunchBox's real response shapes from its `server.js` and `lib/`, not a guess.
- Every guard has a mutant in `scripts/mutants.mjs` that must turn a test red.
- The page follows the dense product UI system (`relay/web/system.css`); read that skill first.
- No commit before the owner's OK. `employer-scan.sh --staged` must exit 0 before any commit.

## 4. Approaches (how the broker guards a project action)

A project row is not a card, so it has no one-time code.

| | Approach | Trade-off |
|---|---|---|
| **A, picked** | The answer names the project and the hold time the page showed. The broker re-reads LaunchBox just before acting. | Small. Same pattern as the nudge, which names the session's change counter. |
| B | A one-time code per project row, in the snapshot. | Stronger proof the tap came from the current page. Adds a second code store and expiry rules, while LaunchBox enforces the switch itself. |
| C | A held project becomes a card. | Reuses the card guard. But a held project does not need the owner, and Hold would still need another path. |

The owner picked A on the decision page (2026-12-19), along with: Hold and Lift hold sit on each
project row; a one-way Hold needs a second tap.

## 5. Design

### 5.1 LaunchBox client (`src/launchbox.mjs`)

- `LaunchBoxError` also carries `code` and `reason`, read from the response body's `code` and
  `error` when they are strings. Today both are dropped.
- New calls:
  - `retryBead(projectId, beadId, runId)`: `POST /api/v2/projects/:id/beads/:beadId/retry`, body `{ runId }`.
  - `holdProject(projectId)`: `POST /api/v2/projects/:id/hold`, body `{}`.
  - `unholdProject(projectId)`: `DELETE /api/v2/projects/:id/hold`, body `{}`. It takes no
    options, so `atMac` cannot be sent.
- `pollProject` has no other caller in `src/`; remove it and its test in `test/launchbox.test.mjs`.

### 5.2 Retry now (`bead.retry` in `src/actions.mjs`)

The guards before the call stay: the item is open, the code matches, the action is offered, and
the Inbox still shows the bead handed back from the same run. Then `lb.retryBead` with the
card's run id.

| LaunchBox answers | Codes | What happens |
|---|---|---|
| 200 | - | Card closes as answered. The page says Retried. |
| The bead moved on | `not-found`, `not-handed-back`, `stranded`, `changed`, `not-ready`, `scheduler-created` | Card closes as changed. Result 409 with the code. |
| Not now | `project-not-active`, `project-held`, `paused`, `busy` (503), `project-error`, `at-limit`, `guard`, `refused` | Card stays open. Result 409 with LaunchBox's reason. Retry can be tapped again. |
| Anything else | unknown code, `invalid`, `unavailable`, `error`, no code, unreachable | Card stays open. Result 502, "LaunchBox refused", with LaunchBox's reason when it gave one. |

- The code decides, not the status: `busy` arrives with a 503 and is still "not now".
- The two code lists are copied from `RETRY_REFUSALS` in LaunchBox's `lib/projects.js:30`, with
  that source named in a comment.
- LaunchBox's reason is cut and masked like item text before it goes into the snapshot.
- Retry now is offered only on a card whose hand-back kind is `handed-back` and that has a run
  id. A stranded card offers Skip only: LaunchBox refuses a stranded retry and wants it handled
  at the Mac, so offering the button would only close the card.

### 5.3 Hold and Lift hold (`project.hold`, `project.unhold` in `src/actions.mjs`)

The answer is `{ action, projectId, heldAt }`, with no item and no code. `heldAt` is what the
page showed: `null` for a Hold, the hold's time for a Lift hold.

Order:
1. Validate: `projectId` is a non-empty string. A Hold must carry `heldAt: null`; a Lift hold
   must carry a non-empty string. Else 400.
2. Read the projects from LaunchBox now. Unreachable: 503.
3. The project exists and its path is inside the profile. Else 404, "no such project", the
   same answer for both, so nothing about a project outside the profile reaches the snapshot.
4. Hold: the project is not held now (else 409, "already on hold").
5. Lift hold: the project is held (else 409); its `heldAt` equals the one sent (else 409, "the
   hold changed"); `phoneMayUnhold` is true (else 403, "this hold can be lifted only at the
   Mac"). A refusal here makes no call to LaunchBox.
6. Act. LaunchBox's own 403 `unhold-needs-mac` gives the same 403. A 404 gives 409. Anything
   else gives 502.
7. After a project action that succeeded, the broker re-reads the projects at once, so the next
   snapshot shows the new state and a second tap does not meet a stale row.

### 5.4 Snapshot, relay, audit

- `src/broker.mjs`: each project in the snapshot gains `heldAt` and `phoneMayUnhold`. LaunchBox
  already sends both. Only in-profile projects are in the snapshot, as today. The answer's
  `projectId` and `heldAt` are passed to the actions.
- `relay/relay.mjs`: the answer event gains `projectId` and `heldAt`, passed on as strings or `null`.
- Audit line: gains LaunchBox's code on a refused retry (as `lbCode`: the log drops any field
  named `code`, so a one-time item code can never be written), and `projectId` only when the project
  is inside the profile (`null` otherwise).

### 5.5 Page (`relay/web/index.html`)

```
Projects                                             3
trip-planner   0 running · 2 ready            Active  [Hold]
frontdesk      1 still running · 0 ready      Held since 20:24  [Lift hold]
runcoach       0 running · 0 ready            Held since 09:10 · lift at the Mac
```

- A Hold stops new beads only; a bead that is running goes on to its end. So every row keeps
  its counts, and a held row with a run in flight says "N still running". The phone has no Stop
  for a running bead today.
- Not held: a Hold button. Where `phoneMayUnhold` is false, the first tap turns the button into
  "Hold: only the Mac can lift it" and the second tap sends. Where it is true, one tap sends.
- Held, switch on: "Held since" and a Lift hold button, one tap.
- Held, switch off: "Held since ... · lift at the Mac", no button.
- After a tap the button is disabled and the row shows "Done at" or "Not done: reason" from the
  snapshot's answers, as cards do.
- Wording: Held, Hold, Lift hold. The page-wide "On hold" (no pushes, LaunchBox paused) keeps
  its name.
- A refused Retry needs no new page logic: the card unlocks and shows the reason, as today.

## 6. Tests

- The LaunchBox fake gains the three routes, with bodies copied from LaunchBox `server.js`
  (`retryBead` near line 786, the routes near lines 2272 to 2325).
- One test row per code in both lists, plus an unknown code and an unreachable LaunchBox.
- A test reads the body the fake received for a Lift hold and finds no `atMac`.
- New mutants, each of which must turn a test red:
  1. a "not now" code closes the card;
  2. a "moved on" code keeps the card;
  3. the profile is not checked on a project action;
  4. `heldAt` is not compared on a Lift hold;
  5. the switch is not checked before the call;
  6. the client sends `atMac`;
  7. a Hold that names a hold time is accepted.
- `node scripts/ui-check.mjs` covers the three row states at iPhone size.
- `docs/phone-test-sheet.md` gains the steps for Hold, Lift hold and Retry now.
- The Stage A design's action table (6.1) is brought in line: the `bead.retry` row names the
  retry-now route, and the hold rows name this guard.

## 7. Calls I made (correct any of them)

- An unknown code or an unreachable LaunchBox keeps the card. A card closed by mistake loses the
  handle on the bead; a card kept by mistake costs one more tap.
- A stranded card offers no Retry now (5.2).
- A Hold on a project that is already held is refused with "already on hold", not reported as done.
- Hold is offered only on rows whose project is `active` or `error`, the states that start
  beads. A held row always shows its hold.
- No automated check holds a real project. A real Hold can be lifted only at the Mac, so the
  live proof is the owner's phone sitting.

## 8. Left to the builder

- How long the armed "Hold: only the Mac can lift it" state lasts, and how it is cancelled.
- The date form of "Held since" for a hold older than today.

## 9. Done when

1. Retry now on a capped hand-back calls the retry-now route with the card's run id, and the card closes as Retried.
2. Each "moved on" code closes the card; each "not now" code keeps it with the reason; an unknown code keeps it.
3. Hold from the phone holds an in-profile project. With the switch off it takes two taps.
4. Lift hold works only with the switch on and the hold time shown. With the switch off, LaunchBox is not called.
5. `npm test` is green, all 18 mutants are caught (11 today plus 7), and `ui-check` passes.
6. The phone test sheet has the new steps.
