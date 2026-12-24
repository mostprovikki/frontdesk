# Stage A design: reach the owner on the phone

Date: 2026-12-17. Status: draft for the owner's approval. Working name of the project: **frontdesk**.

## 1. Intent

The owner runs coding agents on one Mac: several Claude Code sessions opened by hand inside
herdr (an agent multiplexer), and LaunchBox (a scheduler that runs task-tracker items, called
beads, as unattended runs). Today an agent that needs the owner waits silently until the owner
looks at the Mac.

Stage A makes the laptop reach the owner. When an agent needs something, the owner's iPhone
shows a push. The owner opens one page, sees what waits and the state of every agent, and
answers: allow, deny, a short typed reply, retry, skip, hold. Nothing else is on the phone: no
terminal, no live output, no voice.

Why now: the owner wants agents to keep working while the owner is away, without being at the
keyboard and without watching them. Stage B (an orchestrator the owner talks to) builds on this
contact path.

## 2. Goals, non-goals, anti-goals

**Goals**

1. A push reaches the locked iPhone when a personal-profile agent needs the owner.
2. One page shows what waits, with the right answer buttons, and an overview of sessions and projects.
3. An answer on the page reaches the right session or LaunchBox item, once, and only if that
   item is still the one the owner saw.
4. The owner controls contact from one policy file on the laptop: classes, digest times, mute, hold.
5. The laptop only makes outbound connections.

**Non-goals in Stage A**

- The orchestrator session, goals, deadlines and bursts (Stage B).
- The work profile and the second LaunchBox instance (Stage C).
- Voice, calls, a native app.
- Merging or releasing from the phone.
- Agents other than Claude Code. The design keeps them possible; herdr already detects several.

**Anti-goals** (the result is a failure if any of these is true, even when it works)

- A flood: more than a handful of pushes an hour in normal use.
- A key press or a reply lands in a session other than the one shown, or on a dialog other than the one shown.
- Content of a session outside the personal folders leaves the laptop.
- The phone path can merge, activate a project, change the policy or run a command of its own.
- LaunchBox becomes reachable from the network.

## 3. Constraints

- **Outbound only.** The laptop is often on a network that allows only outbound connections.
- **No vendor remote feature.** Claude Code's own remote control is not available to the owner.
- **No paid Apple developer account.** So no app of our own; push goes through the Bark app.
- **Bark's public server is for tests only,** with text that says nothing about the purpose.
  Real use needs the owner's own bark-server and encryption.
- **One macOS user.** Profiles are separated by folders and configuration. Stage A serves the
  personal profile: sessions and projects under `~/mydevelopment`.
- **LaunchBox stays loopback-only.** Its design document refuses remote access and activation
  by an agent. Merge stays at the Mac behind Touch ID.
- **The owner's sessions run in permission mode `auto`.** A classifier approves most actions,
  so a classic permission dialog is the less common way a session stops. Ending a turn is the
  common way.
- **Node, no build step, few or no dependencies,** like LaunchBox and the POC. Ports come from
  the owner's port registry and a busy port is an error.

## 4. What the spike proved (2026-12-17)

Run on Claude Code 2.1.349 and herdr 0.9.1, with throwaway sessions. Nothing from it was kept.

| # | Test | Result |
|---|---|---|
| 1 | Headless run, classic mode, a permission hook answers "allow" | The tool ran. |
| 2 | Same, the hook answers "deny" | The tool did not run; the model reported the denial and did not work around it. |
| 3 | Same, the hook gives no answer | The call was refused (a headless run has no dialog). |
| 4 | Headless run in `auto` mode | The tool ran and the hook was never called. |
| 5 | Interactive session, classic mode: the hook waits, an outside "allow" arrives | The dialog was on screen while the hook waited. The tool ran with no key press. |
| 6 | Same, `1` typed at the dialog while the hook waits | The tool ran at once. The hook process kept waiting until its own limit. |
| 7 | Same, Escape typed | The tool did not run. |
| 8 | Session in a herdr pane, no hook: prompt sent with `herdr agent prompt` | herdr reported the session `blocked` on the dialog, and `herdr agent read` returned the dialog text. `herdr agent send-keys <agent> 1` allowed it. |
| 9 | Same, `herdr agent send-keys <agent> esc` | The tool did not run. A further typed prompt was accepted. |

| 10 | A session in `auto` mode gets a prompt through herdr and ends its turn | herdr showed `idle`, then `working`, then `done`, and a change counter that rose by one each time. |
| 11 | `herdr agent list` run from an empty environment, as a launchd service would | It listed the same six sessions. |
| 12 | An existing session with no name, addressed by its pane id | `herdr agent get <pane id>` found it. |

Also found: a project-level hook in a folder under an already trusted folder loads without a
prompt; a new, untrusted folder shows a trust dialog whose default answer is "No, exit".

Test 10 read the pane of the finished session but captured only the input box and the status
line at the bottom. The last message is above them; reading it cleanly is the first build task.

Not tested: dialogs with a list of choices, the prompt that `auto` mode falls back to after
repeated refusals, requests from subagents, MCP tool prompts, and dialogs of tools other than
Write (the option list differs per tool; option 1 was "Yes" in the one tested).

## 5. Approaches

**How an answer reaches a session the owner opened**

| Approach | For | Against |
|---|---|---|
| **A. Through herdr** (chosen) | Needs no change to the agent's configuration. Works in `auto` and classic mode. Works for other agents herdr supports. Proven in tests 8 and 9. | Reads the dialog from the terminal, so only dialog shapes we have tested get buttons. herdr is before version 1.0. |
| B. The permission hook that Claude Code documents | Gives the request as structured data. "First answer wins" proven in tests 5 to 7. | Needs a hook in the owner's Claude configuration. Never called in `auto` mode, which the owner uses. Claude Code only. |
| C. Claude Code channels | The only documented relay with a stated "dialog stays live, first answer wins" rule. | A research preview behind a development flag; an organisation switch can block it; Claude Code only. |

A is chosen because it fits the owner's real sessions today. B stays an option to add later
for exact request data in classic-mode sessions.

**How the push and the answer travel**

The owner chose the Bark app for push and a page of our own for answers, over web push, a chat
bot and a native app. Reasons: no cost, a self-hostable server, content that can be hidden from
every third party, and no dependence on a chat service.

**How the laptop and the phone meet**

A small relay on the owner's VPS, which both sides call. The laptop long-polls it. This is the
POC's design. A tunnel into the laptop was rejected: it would make the laptop reachable.

## 6. Parts

```
agent sessions in herdr ─┐
                         ├─> broker (laptop) ──> Bark push ──> iPhone
LaunchBox (loopback) ────┘        │  ▲
                                  ▼  │
                               relay (VPS) <──> page on the iPhone
```

### 6.1 Broker (on the laptop)

One long-running process for the personal profile, started by launchd. It makes outbound
requests only and listens on nothing except a local command socket for its own CLI.

**Watchers**

- **herdr.** Every 5 seconds it reads `herdr agent list`. It keeps only agents whose folder is
  under the profile's folders. It reacts to two changes:
  - a session is `blocked` for longer than the desk grace (default 20 seconds): a *dialog* item;
  - a session goes from `working` to `idle` or `done` after at least 2 minutes of work: a
    *turn ended* item, with the last lines of the session.
- **LaunchBox.** Every 30 seconds it reads the needs-me list (`GET /api/v2/inbox`), the runs
  (`GET /api/runs`), the projects and the usage, with LaunchBox's capability token. New
  handed-back or stranded beads and failed or timed-out runs become items. Unmerged branches are
  shown in the status but do not push: they wait for the Mac.
- **Local command.** `frontdesk notify <class> "<title>"` lets any script raise an item.

**Items.** Each item has an id, a kind, its source (herdr agent and pane, or LaunchBox project
and bead or run), a title, a detail text, the actions it offers, a content hash, herdr's change
counter for the session, a one-time code, a state and times.

- The hash of a dialog item covers the dialog block only: from the tool's heading line to the
  last numbered option, with colour codes, the selection mark, trailing spaces and the line of
  key hints removed. Spinners, clocks and the status line are outside the block. The owner sees
  exactly this block.
- The text of a *turn ended* item is the session's last message. The builder takes it from the
  session's transcript file when that file can be matched to the session (same folder, changed
  within seconds of the status change), and otherwise from the pane text above the input box.
- The broker is the only authority on an item's state and on its one-time code. An item closes when it is answered, when
its source no longer needs the owner ("answered at the desk"), or when it expires.

**Policy.** One file for the profile, edited by the owner, readable by the owner only.

- Classes: `urgent`, `normal`, `low`.
  - Dialog, handed-back bead, failed run, turn ended with a question: `normal`.
  - Turn ended without a question, finished bead: `low`.
  - A hand-back LaunchBox will retry by itself (not capped, not stranded) is shown on the page
    and never pushed, not even in the digest (owner, 2026-12-18, D13 of the LaunchBox changes
    plan). A capped or stranded one is pushed as `normal`.
- `normal` goes at once. `low` goes into a digest at fixed times (default 13:00 and 19:00).
- At the desk: if the Mac had keyboard or pointer input in the last 60 seconds (the system's
  idle time, read with `ioreg`), a push waits 2 minutes and is dropped if the item closed meanwhile.
- Rate limit: 12 pushes an hour; beyond that, one "N more items" push.
- Mute for a duration, hold (no pushes and LaunchBox paused in its hold mode), resume.
- The personal profile has no quiet hours by default: the owner said personal work may contact
  at any time.

**Fixed actions.** An answer from the page names an item, an action and the item's one-time
code. The broker accepts it only when the item is open, the code matches and the action is one
the item offers. Then:

| Action | What the broker does | Guard just before acting |
|---|---|---|
| `dialog.allow` | `herdr agent send-keys <agent> 1` | The agent is still `blocked`, its change counter is the item's, and the dialog block read now has the item's hash. |
| `dialog.deny` | `herdr agent send-keys <agent> esc` | The same. |
| `session.reply` | `herdr agent prompt <agent> "<text>"`, with the text passed as one argument and never through a shell | The agent is `idle` or `done`. Never while `blocked` or `working`. |
| `bead.retry` | Calls LaunchBox's retry-now route with the card's run id; it steps past the retry cap once. A "moved on" refusal closes the card; a "not now" refusal keeps it and shows the reason (phone-actions design, 2026-12-19). | The bead is still handed back, from the same run. |
| `bead.skip` | Sets LaunchBox's per-bead hold (it exists today) | The bead is still handed back. |
| `project.hold`, `project.unhold` | LaunchBox's per-project hold (6.5). The answer names the project and the hold time the page showed (phone-actions design, 2026-12-19). | The project is inside the profile. Unhold only where the owner switched it on at the Mac, and only the hold the page showed. |
| `run.stop` | LaunchBox's stop route | The run is still running. |
| `policy.mute`, `policy.resume` | Changes the broker's own state | - |

Every accepted and every refused action is written to an append-only log on the laptop.

**Dialog reading.** The broker reads the last 40 lines of the pane. It offers Allow and Deny
only for a dialog shape that has a test: a line "Do you want to ...?" followed by an option
"1. Yes". Any other blocked state becomes an item that says the session waits at the desk, with
the text and no buttons. Each new dialog shape is added with a recorded sample and a test.

**What leaves the laptop.** Item text is cut to a fixed length and passed through a secret
mask (key and token patterns, long encoded strings, values after `password=` and similar)
before it is encrypted for the page. A push says "Test" and an id, with or without encryption; encryption hides the id and the link (owner, 2026-12-17).

### 6.2 Relay (on the VPS)

The POC's relay, changed into a mailbox:

- it keeps two queues of sealed messages (to the phone, to the laptop) and one sealed status
  blob, on disk for 7 days, so a restart loses nothing;
- it cannot read them (6.4), so it enforces nothing about items. The item rules the POC's relay
  has today (one answer, the code, the offered actions) move into the broker, with their tests;
- each side has its own bearer token. The phone gets its token through the pairing code. Each
  sealed message carries a counter, and the broker refuses an old one;
- `frontdesk pair --reset` on the laptop makes a new phone token and new sealing keys, for a
  lost phone;
- TLS and a rate limit in front (Caddy), and the pairing rules the POC already has;
- a heartbeat from the broker; the page shows "laptop offline since ..." after 3 minutes without one.

**As built (2026-12-24; design `docs/superpowers/specs/2026-12-23-sealing-and-vps-design.md`):**

- The relay holds one sealed snapshot and one queue of sealed answers. Results travel inside the
  snapshot, named by the answer's own counter.
- It serves no page. The page is on a separate static host and may call the relay from that one
  origin only.
- The rate limit and the queue cap are in the relay itself. Caddy is the standard image and adds TLS.
- "Laptop offline" comes from the laptop's own time inside the sealed snapshot, not from the relay.
- The same-Wi-Fi mode (`--lan`) is removed.

### 6.3 Page (on the iPhone)

The POC's page, added to the Home Screen, plus:

- it opens the sealed messages in the browser;
- **Needs you:** one card per item with its text and buttons; a dialog card shows the dialog as read;
- **Sessions:** each herdr session in the profile, with one status word and how long;
- **Projects:** each LaunchBox project with its state, what runs, how many beads are ready, and the usage left;
- **Nudge:** a text box and a target: an idle session, which gets the text as a typed reply;
- the designed empty, loading, offline and "answered at the desk" states.

### 6.4 Sealing between the laptop and the page

At pairing, the page and the broker each make a key pair and exchange public keys through the
relay. Both show a short check code; the owner compares them once. All later messages are
sealed with a key derived from that exchange. The relay holds only sealed data. This needs the
relay's TLS address: the same-Wi-Fi test mode of the POC stays unsealed and is for dummy text only.

**As built (2026-12-24, same design):**

- The laptop sends a commitment first and reveals its key only after it holds the phone's. Both
  sides show six letters and both confirm: "They match" on the phone, `y` at the Mac.
- Every pairing gets a new phone token. `frontdesk pair --reset` cuts a lost phone off.
- There is no unsealed mode and no switch for one. Without a pairing the broker publishes
  nothing, and the phone sitting runs against the VPS.

### 6.5 LaunchBox changes

Kept in the LaunchBox repo, each as its own bead there.

1. **Per-project hold.** A flag separate from the project's state. A held project starts no new
   bead; running ones finish. Setting it needs the capability token. Lifting it from the broker
   is allowed only for a project where the owner switched "the phone may lift a hold" on at the
   Mac, behind Touch ID. Activation is unchanged and still needs Touch ID.
2. `.github/` joins the protected merge paths.
3. The broker's folder and its token files join the bead-run read deny-list.
4. Keep-awake is set to automatic.
5. LaunchBox's own failing gate (bead `3m6`) is fixed.
6. A licence file is added (the owner picks the licence).

## 7. Where the existing code is

- **The POC:** `~/mydevelopment/playground/agent-phone-poc`, not a git repo. It has the relay
  (two bearer tokens; a 6-digit pairing code that lasts 10 minutes, works once and dies after 5
  wrong tries; JSON-only writes; a 16 KB body limit; state in memory), the Bark sender (plain or
  AES-128-CBC; in frontdesk the text stays vague with or without encryption, in `bark.mjs`), a test broker, the page, and 23
  tests. Its same-Wi-Fi mode is `node relay.mjs --lan`.
- **LaunchBox:** `~/mydevelopment/claude-scheduler`. Every `/api` route needs the capability
  token (`~/.launchbox/token`, owner-only), a loopback Host and Origin, and JSON for writes.
  Routes this stage reads or calls, with their lines in `server.js` at commit `f1dcbe5`:
  needs-me list `GET /api/v2/inbox` (2071), runs `GET /api/runs` (809), projects
  `GET /api/projects` (1091), usage `GET /api/usage` (902), overview `GET /api/v2/overview`
  (1583), stop a run `POST /api/runs/:id/stop` (781), per-bead hold
  `POST /api/v2/projects/:id/beads/:beadId/hold` (2085), poll a project
  `POST /api/projects/:id/poll` (1280), pause `PUT /api/pause` (851). The per-project hold route
  does not exist; this stage designs it.
- **herdr:** `herdr --skill` prints its command guide. An agent is addressed by its name or its pane id.

## 8. Calls I made (correct any of them)

- **Name and place:** a new repo at `~/mydevelopment/frontdesk`. The name is a working name.
- **Language:** Node 24, ESM, the standard library only, as in the POC.
- **The POC becomes the start of the repo:** its relay, Bark sender, page and 23 tests move in.
- **Long-polling, not WebSockets,** between broker and relay: no dependency, and good enough for seconds.
- **Polling herdr and LaunchBox,** not their internal events: nothing to change in either.
- **Sealing is in Stage A.** About one day. It can be cut to "TLS to your own VPS only" if you prefer speed.
- **Turn-ended items** are `low` unless the last lines end with a question mark. A simple rule to start with.
- **No herdr integration is installed** and herdr is not upgraded: its terminal detection was enough in the spike.
- **Buttons only for tested dialog shapes.** Everything else is view-only at first.
- **Filing a new bead from the phone moves to Stage B,** where the orchestrator takes your idea
  and plans it. In Stage A a nudge is a typed reply to an idle session.
- **The relay is a mailbox that cannot read anything;** the broker enforces every rule.
- **The bark-server on your VPS is part of this stage,** set up before real use. The tests before
  that use Bark's public server with vague text.
- **Digest times 13:00 and 19:00, 12 pushes an hour, 20 seconds desk grace.** All in the policy file.

## 9. Tests

- Unit tests for the policy, the dialog reader (recorded pane samples), the secret mask, the
  action guards and the sealing.
- Each guard is broken on purpose once, and a test must turn red: hash not compared, state not
  checked, code reused, a folder outside the profile accepted.
- End-to-end on the Mac with a fake `herdr` command and a fake LaunchBox, both recording what
  they were asked to do.
- A live check against the real herdr, run on request: it opens one temporary pane, as the spike did.
- One sitting on the real phone, from a test sheet.

## 10. Done when

1. With the phone locked, a `blocked` personal session produces a push within the desk grace
   plus 10 seconds; the page shows the dialog; Allow runs the tool and Deny refuses it.
2. If the dialog changed between the push and the tap, the tap is refused and the page says so.
3. A dialog answered at the desk within the grace sends no push; one answered later closes the item on the page.
4. A handed-back bead and a failed run each produce one push and offer retry and skip. (Owner, 2026-12-18, D13: only a capped or stranded hand-back is pushed; one LaunchBox will retry by itself shows on the page only.) (Owner, 2026-12-17: a failed run's card is a notice with no buttons, because the run has finished; retrying a run waits for the LaunchBox plan.)
5. A session outside `~/mydevelopment` never appears on the page or in a push.
6. A muted profile stays silent, and a `low` item appears only in the digest.
7. A reply typed on the page arrives in the chosen idle session, and is refused for a working or blocked one.
8. The relay's stored data is unreadable without the pairing keys.
9. Each of 1 to 8 was watched to fail before it passed.

## 11. Left to the builder

- The file format of the policy and of the item store.
- The exact wording and layout of the page, inside the owner's dense product UI rules.
- The secret-mask patterns beyond the ones named.
- How the broker's launchd service is installed and updated.
- The order of work, as long as the guards and their tests come before any real key is sent.

## 12. Needs the owner

- **Task tracking:** set up beads in the new repo, kept local, as in the owner's other repos.
- **The VPS:** either the owner runs prepared commands in one sitting, or gives a way in.
- **The licence** for LaunchBox (change 6).
- **The phone sitting** of the POC, tests T1 to T5, with the Bark device key.
