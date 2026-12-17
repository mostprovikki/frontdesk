# frontdesk core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A broker on the Mac that turns "an agent needs the owner" into a push and an item on a phone page, and turns the owner's answer into one guarded action, proven on the Mac with fakes and with one live herdr check.

**Architecture:** A broker process polls herdr (open agent sessions) and LaunchBox (unattended runs), keeps items, applies the owner's contact policy, sends a Bark push, and publishes one snapshot to a relay. The relay is a mailbox: it holds the snapshot for the page and queues the phone's answers for the broker. The broker is the only authority on items and performs a fixed list of actions behind guards.

**Tech Stack:** Node (ESM, `.mjs`, standard library only), `node:test`, herdr's command-line interface, LaunchBox's loopback HTTP API, the Bark push API.

**Spec:** `docs/superpowers/specs/2026-12-17-stage-a-reach-the-owner-design.md`

**This plan covers** spec sections 6.1, 6.3 and the mailbox part of 6.2, and done-when items 1 to 7 and 9. Two more plans follow, each working software on its own:
- *LaunchBox changes* (spec 6.5), in the LaunchBox repo. The actions `project.hold` and `project.unhold` arrive with it.
- *Sealing and the VPS* (spec 6.4, the rest of 6.2, the bark-server, done-when 8). `frontdesk pair --reset` and the launchd service arrive with it.

## Global Constraints

- Node `>= 22`, ESM, the standard library only. (The spec says Node 24. This Mac's default is 22.23.4 and nothing here needs more.)
- The broker listens on nothing. It makes outbound requests and runs local commands only.
- Local commands run with an argument list, never through a shell. The owner's text is always one argument.
- Only agents whose folder is inside the profile's folders are read, shown or pushed. Nothing about any other agent may appear in a snapshot, a push or a log.
- Actions are a fixed list: `dialog.allow`, `dialog.deny`, `session.reply`, `bead.retry`, `bead.skip`, `run.stop`, `policy.mute`, `policy.resume`. Anything else is refused. `run.stop` stays in the list, but no item offers it: a failed run's card is a notice (owner, 2026-12-17).
- Keys sent to a session are `1` and `esc` only.
- Allow and Deny are offered only for a dialog shape that has a recorded sample and a test.
- A push says only `Test` and an id, with or without Bark encryption (`src/bark.mjs`, `pushText`). Encryption hides the id and the link (owner, 2026-12-17).
- Files that hold tokens, items, policy or the audit log are mode `0600`.
- The relay's development port is `43000` (the scratch block of the owner's port registry). A busy port is an error; nothing moves to another port.
- Policy defaults: digest at `13:00` and `19:00`; `12` pushes an hour; desk grace `20` s; desk idle `60` s; desk delay `120` s; minimum work before a turn-ended item `120` s.
- Page: every colour comes from `system.css` tokens; touch targets are at least `44px`; the empty, loading, offline, changed and answered-at-the-desk states are designed.
- No employer, colleague or machine-user names anywhere in the repo. Paths in docs use `~`. `.npmrc` keeps the public registry.
- **Owner's choices for carrying this out (2026-12-17):**
  - It is built in a session with superpowers:executing-plans, task by task, in order.
  - **One commit at the end, after Task 15.** Skip the commit step of every task, and do not stage or commit before then. Before that one commit, `zsh ~/.claude/scripts/employer-scan.sh --staged <repo> <message file>` must exit 0, and nothing is pushed.
  - Beads mirror this plan: epic `frontdesk-i7u`, one bead per task (`frontdesk-i7u.1` to `frontdesk-i7u.15`), chained in order. Claim a task's bead when starting it (`bd update <id> --claim`), and close it with the evidence when its done-when passes (`bd close <id> --reason "<what passed>"`). Beads stay local: never `bd dolt push` or `bd sync`.
  - The two steps that use the real herdr (Task 3 step 7 and Task 15 step 2) may run when reached. Each opens one temporary pane and closes it.

## Review Focus

1. **herdr is not running, or its command fails.** The broker keeps running, the snapshot says herdr cannot be reached, and no key is ever sent. Tests: Task 3 (client), Task 9 (watcher), Task 13 (broker).
2. **A dialog too long for the lines read, so its top is cut off.** No buttons; the item is view-only. Test: Task 4.
3. **Two sessions in the same folder.** Items are keyed by pane id, and an ambiguous transcript match falls back to the pane text. Tests: Task 5, Task 9.
4. **The relay cannot be reached for minutes.** Items stay, the push still goes, the snapshot is retried, no push is repeated after reconnect, and a late answer meets the guards. Test: Task 13.
5. **The Mac sleeps and wakes.** One push for a session that stayed blocked, not many; one digest for the digest times missed. Tests: Task 8, Task 9.

## File Structure

```
package.json  .npmrc  .gitignore  README.md
bin/frontdesk.mjs            command line: run, pair, status, notify, mute, hold, resume
src/config.mjs               profile config, the profile's folders, private files
src/exec.mjs                 run one command with an argument list and a time limit
src/herdr.mjs                herdr client: list agents, read a pane, send a key, submit a prompt
src/dialog.mjs               read a permission dialog out of pane text; its block and hash
src/lastmessage.mjs          the last message of a finished turn; "does it end with a question"
src/mask.mjs                 hide secrets, cut text to length
src/items.mjs                the item store and its answer rules
src/policy.mjs               classes and the push decision; digest times
src/presence.mjs             seconds since the owner last touched the Mac
src/watch-herdr.mjs          agent list changes -> events
src/launchbox.mjs            LaunchBox client
src/watch-launchbox.mjs      needs-me list and runs -> events
src/actions.mjs              the fixed actions and their guards
src/audit.mjs                append-only log
src/relay-client.mjs         the broker's side of the relay
src/spool.mjs                files the command line leaves for the running broker
src/broker.mjs               the loop that wires all of it
src/bark.mjs                 Bark sender (from the POC)
relay/relay.mjs              the mailbox relay (from the POC, changed in Task 12)
relay/web/index.html  relay/web/system.css   the phone page
scripts/record-samples.mjs   records real pane samples through herdr (run on request)
scripts/live-herdr-check.mjs one live run against the real herdr (run on request)
scripts/mutants.mjs          breaks each guard; every break must turn a test red
scripts/ui-check.mjs         drives the page in WebKit at iPhone size
test/*.test.mjs  test/fakes/herdr-fake.mjs  test/fakes/launchbox-fake.mjs  test/fixtures/
```

**Shared types** (plain objects)

```
Agent  { id, name, tool, status, cwd, seq, title }        status: idle|working|blocked|done
Dialog { heading, question, options:[{n,label}], block, hash }
Item   { id, key, kind, source, title, detail, actions, hash, seq, cls, code, state,
         created, closedAt, answer, result }
         kind: dialog|turn|bead|run|note      cls: urgent|normal|low
         state: open|answered|desk|changed|expired|replaced
         source: {type:'herdr', agentId, cwd} | {type:'launchbox', projectId, beadId, runId}
Event  {type:'dialog', agent, paneText} | {type:'turn', agent, text, question}
       | {type:'bead', projectId, projectName, beadId, runId, title, kind, reason}
       | {type:'run', runId, jobId, status} | {type:'gone', key}
       | {type:'herdr-down'} | {type:'herdr-up'} | {type:'launchbox-down'} | {type:'launchbox-up'}
Result { ok, status, error }
```

Item keys: `dialog:<agentId>`, `turn:<agentId>`, `bead:<projectId>:<beadId>:<runId>`, `run:<runId>`.

---

### Task 1: The repo, started from the POC

**Files:**
- Create: `package.json`, `.gitignore`, `README.md`
- Copy from `~/mydevelopment/playground/agent-phone-poc`: `relay.mjs` to `relay/relay.mjs`; `web/` to `relay/web/`; `bark.mjs` to `src/bark.mjs`; `test/relay.test.mjs`, `test/bark.test.mjs` to `test/`; `test/ui-check.mjs` to `scripts/ui-check.mjs`; `broker.mjs` to `scripts/demo-broker.mjs`

**Interfaces:**
- Produces: `npm test` as the one test command; `relay/relay.mjs` exports `createRelay`, `loadConfig`, `lanAddresses`; `src/bark.mjs` exports `barkCiphertext`, `barkRequest`, `sendBark`, `pushText`, `isEncrypted`.

- [ ] **Step 1: Copy the files and fix the import paths** in the two tests, `scripts/demo-broker.mjs` and `scripts/ui-check.mjs`.
- [ ] **Step 2: Write `package.json`**: `"name": "frontdesk"`, `"private": true`, `"type": "module"`, `"engines": {"node": ">=22"}`, `"scripts": {"test": "node --test --test-reporter=spec test/*.test.mjs"}`.
- [ ] **Step 3: Write `.gitignore`**: `node_modules/`, `config.json`, `relay/config.json`, `relay/data/`, `shots/`.
- [ ] **Step 4: Run the tests.** Run: `npm test`. Expected: `pass 23`, `fail 0`.
- [ ] **Step 5: Write `README.md`**: what frontdesk is (three lines), the test command, and a pointer to the spec and this plan.
- [ ] **Step 6: Commit.** `git add -A && git commit -m "Start frontdesk from the phone POC"`

### Task 2: Config and the profile's folders

**Files:**
- Create: `src/config.mjs`, `test/config.test.mjs`

**Interfaces:**
- Produces:
  - `loadConfig({ home, profile = 'personal' }) -> Config`, where `home` defaults to `process.env.FRONTDESK_HOME` or `~/.frontdesk`. Config: `{ profile, dir, folders, herdrBin, relay: {url, brokerToken}, publicUrl, bark, launchbox: {url, tokenFile}, policyFile, itemsFile, auditFile, spoolDir, projectsDir }`.
  - `inProfile(cfg, dir) -> boolean`
  - `ensurePrivate(file) -> void` (sets mode `0600`)

- [ ] **Step 1: Write the failing tests** in `test/config.test.mjs`:

```js
test('a missing config is created private, with no folders', ...)   // mode & 0o777 === 0o600; cfg.folders deep-equals []
test('with no folders, nothing is in the profile', ...)             // inProfile(cfg, os.tmpdir()) === false
test('a folder inside a profile folder is in the profile', ...)     // folders ['<tmp>/proj']; '<tmp>/proj/a/b' -> true
test('a sibling with the same prefix is not', ...)                  // '<tmp>/proj2' -> false
test('the match ignores letter case and follows symlinks', ...)     // '<TMP>/PROJ/a' -> true; a symlink into proj -> true
test('a path that does not exist is not in the profile', ...)
test('a leading ~ in a folder is the home folder', ...)
```

- [ ] **Step 2: Run them.** Run: `node --test test/config.test.mjs`. Expected: FAIL, `Cannot find module`.
- [ ] **Step 3: Implement `src/config.mjs`.** The config file is `<home>/<profile>/config.json`. Defaults: `herdrBin: 'herdr'`, `launchbox.url: 'http://127.0.0.1:43400'`, `launchbox.tokenFile: '~/.launchbox/token'`, `projectsDir: '~/.claude/projects'`, `relay.url: 'http://127.0.0.1:43000'`. `inProfile` compares `fs.realpathSync.native` of both sides, lower-cased, on a path-separator boundary.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Add profile config and the folder check"`

### Task 3: herdr client, a fake herdr, and the sample recorder

**Files:**
- Create: `src/exec.mjs`, `src/herdr.mjs`, `test/fakes/herdr-fake.mjs`, `test/herdr.test.mjs`, `scripts/record-samples.mjs`, `test/fixtures/panes/write-dialog.txt`

**Interfaces:**
- Produces:
  - `run(cmd, args, { timeoutMs = 10000 } = {}) -> Promise<{ code, stdout, stderr }>`; a missing program gives `code: 127`.
  - `createHerdr({ bin = 'herdr', run }) -> { listAgents(): Promise<Agent[]>, read(id, lines = 40): Promise<string>, sendKeys(id, key): Promise<void>, prompt(id, text): Promise<void> }`
  - `class HerdrError extends Error { code }`; `code` is `'unavailable'` when the program cannot run, else the code in herdr's error JSON.
- The fake: `node test/fakes/herdr-fake.mjs <args>` reads the JSON file named by `HERDR_FAKE_STATE` (`{ agents: [...herdr's own field names], panes: { <id>: <text> } }`) and appends its argument list as one JSON line to the file named by `HERDR_FAKE_LOG`. `agent list` prints `{"result":{"agents":[...]}}`; `agent read <id> ...` prints the pane text; `agent send-keys` and `agent prompt` print `{"result":{"type":"ok"}}`; an unknown id prints `{"error":{"code":"agent_not_found"}}` on stderr and exits 1.

herdr's commands, as used: `agent list`; `agent read <id> --source recent-unwrapped --lines <n>`; `agent send-keys <id> <key>`; `agent prompt <id> <text>`. herdr's agent fields: `pane_id`, `name`, `agent`, `agent_status`, `cwd`, `state_change_seq`, `terminal_title_stripped`.

- [ ] **Step 1: Write `test/fixtures/panes/write-dialog.txt`** with this text, kept exactly (it was read from a real session on 2026-12-17; the rule lines are longer in the original):

```
 Create file
 out-h2.txt
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
  1 spike
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 Do you want to create out-h2.txt?
 ❯ 1. Yes
   2. Yes, and switch to accept edits (auto-approve file edits and common
      file commands) for this session (shift+tab)
   3. No
 tab to amend · ctrl+x r to report unwanted prompt · esc to cancel
```

- [ ] **Step 2: Write the fake and the failing tests** in `test/herdr.test.mjs`:

```js
test('listAgents maps herdr fields', ...)
  // -> [{ id:'w1:p1', name:null, tool:'claude', status:'blocked', cwd:'/x', seq:186, title:'Claude Code' }]
test('read returns the pane text', ...)
test('sendKeys accepts only 1 and esc', ...)      // 'enter', '2', 'y' reject; the fake's log stays empty
test('prompt passes the text as one argument', ...)
  // text: `say "hi" $(rm -rf x); echo ok` -> the logged argument list's last element equals the text
test('prompt turns line breaks into spaces', ...)
test('prompt refuses empty text and text over 2000 characters', ...)
test('a missing herdr is HerdrError unavailable', ...)    // bin '/nonexistent/herdr'
test('an error from herdr carries its code', ...)         // unknown id -> code 'agent_not_found'
```

- [ ] **Step 3: Run them.** Expected: FAIL, `Cannot find module`.
- [ ] **Step 4: Implement `src/exec.mjs` and `src/herdr.mjs`** with `execFile`.
- [ ] **Step 5: Run them.** Expected: PASS.
- [ ] **Step 6: Write `scripts/record-samples.mjs`.** It needs the real herdr and costs a few cents. Sequence, in a new folder `<repo>/.samples-work` (git-ignored; deleted at the end):
  1. `herdr pane split --current --direction right --cwd <folder> --no-focus`; read `.result.pane.pane_id`; wait 2 seconds.
  2. `herdr agent start fd-sample --kind claude --pane <id> -- --permission-mode default --model haiku`.
  3. For each sample, `herdr agent prompt fd-sample "<prompt>" --wait --timeout 60000`, then `herdr agent read fd-sample --source recent-unwrapped --lines 60`, saved under `test/fixtures/panes/`:
     - `write-dialog-full.txt`: "Use the Write tool to create sample.txt containing the line: sample." Then `herdr agent send-keys fd-sample esc`.
     - `bash-dialog.txt`: "Use the Bash tool to run: mkdir sample-dir". Then `esc`.
     - `finished-turn.txt`: "Count from 1 to 5, one number per line. Then ask me which number I prefer."
  4. Copy the session's newest transcript line set (the last 20 lines of the newest `.jsonl` under `<projectsDir>/<slug of the folder>`) to `test/fixtures/transcripts/sample.jsonl`.
  5. `herdr pane close <id>`; delete the work folder.
- [ ] **Step 7: Run the recorder once.** Run: `node scripts/record-samples.mjs`. Expected: four new fixture files. Read each one: it must hold no secret and no text from another session.
- [ ] **Step 8: Commit.** `git commit -m "Add the herdr client, its fake and recorded pane samples"`

### Task 4: The dialog reader

**Files:**
- Create: `src/dialog.mjs`, `test/dialog.test.mjs`

**Interfaces:**
- Consumes: the fixtures of Task 3.
- Produces: `parseDialog(paneText) -> Dialog | null`.

- [ ] **Step 1: Write the failing tests**:

```js
test('reads the write dialog', ...)
  // question === 'Do you want to create out-h2.txt?'; heading === 'Create file'
  // options.length === 3; options[0] deep-equals {n:1,label:'Yes'}; options[2].label === 'No'
  // options[1].label starts with 'Yes, and switch to accept edits' and ends with 'for this session (shift+tab)'
  // block does not contain 'tab to amend'; hash matches /^[0-9a-f]{64}$/
test('the hash ignores what is outside the dialog', ...)
  // same hash with: 5 lines added above the heading; the mark ❯ moved to option 2; trailing spaces; colour codes
test('the hash follows what is inside the dialog', ...)
  // different hash with 'out-h3.txt' in place of 'out-h2.txt'; different with '1 other' in place of '1 spike'
test('reads the recorded full write dialog and the bash dialog', ...)    // non-null, option 1 is 'Yes'
test('no dialog in a finished turn', ...)                                // finished-turn.txt -> null
test('options without a "Do you want" line are not a dialog', ...)       // -> null
test('a dialog whose first option is not Yes gets no reading', ...)      // -> null
test('a dialog whose top is cut off gets no reading', ...)               // write-dialog-full.txt minus its first 3 dialog lines -> null
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `parseDialog`.** Rules the tests do not fully fix:
  - Remove colour codes first. Work on the last line that matches `^\s*Do you want to .+\?\s*$`.
  - Options are the lines after it that match `^\s*(?:❯\s*)?(\d)\.\s+(.*)$`; an indented line that follows an option continues its label (joined with one space).
  - The dialog begins after the nearest line above the question that is made only of `─` characters. The heading is the first non-empty line of the dialog. No such line in the text: return null. **Check this rule against `write-dialog-full.txt` and `bash-dialog.txt`. If the real top edge differs, change the rule and the "cut off" test together.**
  - `block` is the dialog from the heading to the last option: each line right-trimmed, the mark `❯` removed, runs of spaces collapsed, empty lines dropped. `hash` is the SHA-256 of `block`, in hex.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Read a permission dialog and hash its block"`

### Task 5: The last message of a finished turn

**Files:**
- Create: `src/lastmessage.mjs`, `test/lastmessage.test.mjs`

**Interfaces:**
- Produces:
  - `lastFromPane(paneText, maxLines = 30) -> string`
  - `slugFor(cwd) -> string` (every character outside `A-Za-z0-9` becomes `-`)
  - `lastFromTranscript({ cwd, changedAtMs, projectsDir, windowMs = 15000 }) -> string | null`
  - `endsWithQuestion(text) -> boolean`

- [ ] **Step 1: Write the failing tests**:

```js
test('lastFromPane drops the input box and the lines under it', ...)
  // finished-turn.txt: result contains '5' and the question; contains no '─' rule and no status line
test('lastFromPane is empty when nothing is above the box', ...)
test('slugFor', ...)                    // '/Users/x/my dev/p.q' -> '-Users-x-my-dev-p-q'
test('lastFromTranscript reads the last assistant text', ...)
  // sample.jsonl copied to <tmp>/<slug>/a.jsonl, mtime = changedAtMs -> the recorded last message
test('lastFromTranscript is null when two transcripts changed in the window', ...)
test('lastFromTranscript is null when none changed in the window', ...)
test('endsWithQuestion', ...)
  // 'Which do you prefer?\n\n' -> true; 'Why? Because it is.' -> false; '' -> false
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** The input box is the last pair of lines made only of `─`; everything from the upper one down is dropped. A transcript line is JSON; an assistant entry has `type: 'assistant'` and `message.content`, a list whose `text` parts are joined. **Check both against the recorded fixtures before trusting them.**
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Read the last message of a finished turn"`

### Task 6: Hide secrets and cut text

**Files:**
- Create: `src/mask.mjs`, `test/mask.test.mjs`

**Interfaces:**
- Produces: `maskSecrets(text) -> string`; `clip(text, max = 1500) -> string`.

- [ ] **Step 1: Write the failing tests**:

```js
test('hides key and token shapes', ...)
  // 'sk-' + 20 chars; 'ghp_' + 36 chars; 'AKIA' + 16 capitals; a PEM private key block -> each becomes '[hidden]'
test('hides the value after a secret word', ...)
  // 'password = hunter2' -> 'password = [hidden]'; also passwd, secret, token, api_key, api-key, with = or :
test('hides a long encoded run', ...)        // 40 characters of [A-Za-z0-9+/=_-] -> '[hidden]'
test('leaves ordinary text and short hex alone', ...)   // a sentence; a 39-character hex string
test('clip keeps the end', ...)               // 'a'*2000 + 'END', max 1500 -> starts with '…', ends with 'END', length 1500
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `src/mask.mjs`.**
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Hide secrets and cut item text"`

### Task 7: The item store

**Files:**
- Create: `src/items.mjs`, `test/items.test.mjs`

**Interfaces:**
- Produces: `createItems({ file, now = Date.now, ttlMs = 86400000 }) ->`
  - `open({ key, kind, source, title, detail, actions, hash, seq, cls }) -> Item` (an open item with the same key is closed as `replaced` first)
  - `get(id) -> Item | null`, `byKey(key) -> Item | null`, `listOpen() -> Item[]`, `recent(n = 10) -> Item[]`
  - `check({ id, action, code }) -> Result & { item }`: `404` unknown id, `409` not open, `403` wrong code, `400` action not offered, else `ok`
  - `close(id, state, result) -> void`; `state` is `answered`, `desk`, `changed`, `expired` or `replaced`
  - `expire() -> Item[]` (closes open items older than `ttlMs`)

- [ ] **Step 1: Write the failing tests**:

```js
test('open gives an id and a 32-hex code', ...)
test('a second open with the same key replaces the first', ...)      // first.state === 'replaced'; codes differ
test('check: unknown id 404, wrong code 403, unknown action 400', ...)
test('check passes for the right code and an offered action', ...)
test('a closed item is 409', ...)
test('a wrong code leaves the item open', ...)
test('items survive a reload from the file', ...)
test('the file is mode 0600', ...)
test('a broken file starts empty and is kept beside as .bad-<time>', ...)
test('expire closes items older than a day', ...)
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Compare codes with `crypto.timingSafeEqual` over SHA-256 digests. Write the file to a temporary name, then rename.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Add the item store and its answer rules"`

### Task 8: Policy and presence

**Files:**
- Create: `src/policy.mjs`, `src/presence.mjs`, `test/policy.test.mjs`, `test/presence.test.mjs`

**Interfaces:**
- Consumes: `endsWithQuestion` (Task 5) is applied by the watcher; an Item of kind `turn` arrives with `source.question` already set.
- Produces:
  - `DEFAULT_POLICY = { digestTimes: ['13:00','19:00'], ratePerHour: 12, deskGraceSec: 20, deskIdleSec: 60, deskDelaySec: 120, minWorkSec: 120 }`
  - `loadPolicy(file) -> Policy` (missing keys take the defaults; the file is made private)
  - `classify(item) -> 'urgent' | 'normal' | 'low'`
  - `decide(item, { nowMs, idleSec, pushesLastHour, muteUntilMs }, policy) -> 'push' | 'digest' | 'wait' | 'collapse' | 'silent'`
  - `digestDue(nowMs, lastDigestMs, times) -> boolean`
  - `idleSeconds({ run }) -> Promise<number>`

- [ ] **Step 1: Write the failing tests**:

```js
test('classes', ...)   // dialog, bead, run -> normal; turn with a question -> normal; turn without -> low; note keeps its own
test('muted is silent, whatever the class', ...)
test('low goes to the digest', ...)
test('normal waits while the owner is at the desk', ...)        // idleSec 30, item age 60 s -> 'wait'
test('normal goes once the desk delay has passed', ...)         // idleSec 30, item age 121 s -> 'push'
test('normal goes at once when the owner is away', ...)         // idleSec 600 -> 'push'
test('the 13th push in an hour collapses', ...)                 // pushesLastHour 12 -> 'collapse'
test('urgent skips the desk wait and the rate limit', ...)
test('digestDue', ...)
  // 12:59 with last at 08:00 -> false; 13:00 -> true; 20:30 with last at 12:00 yesterday -> true (once)
test('idleSeconds reads HIDIdleTime', ...)    // '"HIDIdleTime" = 1234567890' -> 1.23 (within 0.01)
test('idleSeconds is Infinity when ioreg fails', ...)
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** `idleSeconds` runs `ioreg -c IOHIDSystem`; the value is in nanoseconds.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Add the contact policy and desk presence"`

### Task 9: The herdr watcher

**Files:**
- Create: `src/watch-herdr.mjs`, `test/watch-herdr.test.mjs`

**Interfaces:**
- Consumes: `createHerdr` (Task 3), `inProfile` (Task 2), `lastFromPane`, `lastFromTranscript`, `endsWithQuestion` (Task 5).
- Produces: `createHerdrWatcher({ herdr, cfg, now, graceSec = 20, minWorkSec = 120 }) -> { tick(): Promise<Event[]>, agents(): AgentView[] }`. `agents()` is the last list of agents in the profile, each `{ id, name, folder, status, sinceMs }`; `folder` is the last part of the agent's folder path.

- [ ] **Step 1: Write the failing tests** (fake herdr, a clock the test moves):

```js
test('blocked for 19 s gives nothing; at 20 s one dialog event', ...)     // event.agent.id, event.paneText
test('still blocked gives no second event', ...)
test('leaving blocked gives gone for dialog:<id>', ...)
test('working 119 s then done gives nothing', ...)
test('working 120 s then done gives a turn event with its text', ...)     // question true for the recorded sample
test('a session that starts working again gives gone for turn:<id>', ...)
test('an agent outside the profile gives no event and its pane is never read', ...)
  // the fake's log holds no 'agent read' for that id
test('two agents in one folder are tracked by id', ...)
test('herdr failing gives herdr-down once, then herdr-up when it returns', ...)
test('a 3-hour clock jump while blocked still gives one dialog event', ...)
test('an agent first seen blocked starts its grace then', ...)
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement.** Keep, per agent id: status, when it began, when work began, the change counter, and what was reported. A turn's text comes from `lastFromTranscript` (with the time of the status change) and falls back to `lastFromPane(await herdr.read(id, 60))`.
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Watch herdr for blocked sessions and finished turns"`

### Task 10: LaunchBox client and watcher

**Files:**
- Create: `src/launchbox.mjs`, `src/watch-launchbox.mjs`, `test/fakes/launchbox-fake.mjs`, `test/launchbox.test.mjs`, `test/watch-launchbox.test.mjs`

**Interfaces:**
- Produces:
  - `createLaunchBox({ url, tokenFile, fetchFn = fetch }) -> { inbox(), runs({ status, limit }), projects(), usage(), stopRun(runId), holdBead(projectId, beadId), pollProject(projectId) }`, all returning promises of the parsed JSON.
  - `class LaunchBoxError extends Error { status }`
  - `createLaunchBoxWatcher({ lb, now }) -> { tick(): Promise<Event[]> }`

LaunchBox, as it is at commit `f1dcbe5`: every request needs `Authorization: Bearer <token>` (the token is the trimmed content of the token file); a write needs `Content-Type: application/json`. `GET /api/v2/inbox` returns `{ asOf, count, waiting, handedBack, errors }`; a `handedBack` row is `{ kind, projectId, projectName, beadId, title, runId, finishedAt, status, reason }` with `kind` `handed-back` or `stranded`. `GET /api/runs?status=&limit=` returns `{ runs }`; a run has `id, jobId, status, startedAt, finishedAt, exitCode, beadOutcome`. Writes: `POST /api/runs/:id/stop`, `POST /api/v2/projects/:id/beads/:beadId/hold`, `POST /api/projects/:id/poll`.

- [ ] **Step 1: Write the fake** (an `http` server on port 0 that records each request's method, path and headers, and serves rows the test sets) **and the failing tests**:

```js
test('every request carries the bearer token', ...)
test('a write carries the JSON content type', ...)
test('a missing token file is an error before any request', ...)      // the fake saw 0 requests
test('a 401 is LaunchBoxError with status 401', ...)
test('the first tick reports nothing that was already there', ...)
test('a new handed-back row gives one bead event', ...)                // key fields and reason copied
test('a row that leaves gives gone for its key', ...)
test('a run that fails after the start gives one run event', ...)      // status 'fail' or 'timeout', beadOutcome null
test('a failed bead run gives no run event', ...)                      // beadOutcome set: the bead row covers it
test('LaunchBox down gives launchbox-down once, then launchbox-up', ...)
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement both files.**
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Read LaunchBox and watch its needs-me list"`

### Task 11: The actions, their guards, the audit log, the mutants

**Files:**
- Create: `src/actions.mjs`, `src/audit.mjs`, `test/actions.test.mjs`, `scripts/mutants.mjs`

**Interfaces:**
- Consumes: `createHerdr`, `parseDialog`, `createItems`, `createLaunchBox`, `inProfile`.
- Produces:
  - `createAudit({ file, now }) -> { write(entry): void }` (one JSON line per call, file opened for append, mode `0600`)
  - `createActions({ herdr, lb, items, cfg, mute, audit, now }) -> { perform({ id, action, code, text, agentId, minutes }): Promise<Result> }`; `mute` is `{ until: number }`, owned by the broker.

| Action | Needs | Does | Refuses with |
|---|---|---|---|
| `dialog.allow`, `dialog.deny` | `id`, `code`; the item is a dialog | fresh `listAgents`; the agent is `blocked` and its `seq` is the item's; `read` then `parseDialog`; its `hash` is the item's; `sendKeys(id, '1')` or `'esc'`; close as `answered` | not blocked: close as `desk`, `409`; `seq` or hash differs, or no dialog read: close as `changed`, `409` |
| `session.reply` | `text`; `id` and `code` of a turn item, or `agentId` | the agent is in the profile and `idle` or `done`; `prompt(id, text)`; close the item as `answered` when there is one | not in the profile `403`; `working` or `blocked` `409`; empty or over 2000 characters `400` |
| `bead.skip` | `id`, `code`; a bead item | `lb.holdBead`; close as `answered` | LaunchBox error: `502`, the item stays open |
| `bead.retry` | `id`, `code`; a bead item | `lb.pollProject`; close as `answered` | as above |
| `run.stop` | `id`, `code`; a run item | `lb.stopRun`; close as `answered` | as above |
| `policy.mute` | `minutes` from 1 to 1440 | `mute.until = now() + minutes * 60000` | out of range `400` |
| `policy.resume` | - | `mute.until = 0` | - |

- [ ] **Step 1: Write the failing tests**, one per row and per refusal above, plus:

```js
test('a wrong code makes no herdr call at all', ...)             // the fake's log is empty
test('allow sends exactly one key, 1', ...)
test('deny sends exactly one key, esc', ...)
test('a changed dialog sends no key', ...)                        // the pane text changed after the item was made
test('a reply keeps quotes, $() and emoji as typed', ...)
test('an action outside the list is 400', ...)                    // 'merge', 'project.activate', 'shell'
test('every call writes one audit line with its result', ...)
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `src/audit.mjs` and `src/actions.mjs`.**
- [ ] **Step 4: Run them.** Expected: PASS.
- [ ] **Step 5: Write `scripts/mutants.mjs`.** It changes one source file at a time, runs `npm test`, and restores the file. Each of these must fail at least one test. In `src/actions.mjs`: the hash is not compared; the status is not checked; the profile is not checked on a reply; the change counter is not compared. In `src/items.mjs`: the code is not checked; a closed item is accepted again. In `src/watch-herdr.mjs`: an agent outside the profile is kept. It exits 1 if a change survives.
- [ ] **Step 6: Run it.** Run: `node scripts/mutants.mjs`. Expected: seven lines `RED`, exit 0, and `git diff --stat src/` empty.
- [ ] **Step 7: Commit.** `git commit -m "Add the guarded actions, the audit log and the mutant check"`

### Task 12: The relay becomes a mailbox

**Files:**
- Modify: `relay/relay.mjs`, `test/relay.test.mjs`
- Create: `src/relay-client.mjs`, `test/relay-client.test.mjs`

**Interfaces:**
- Produces, on the relay:
  - broker side (broker token): `PUT /b/snapshot` (a JSON object, at most 256 KB, stored whole); `GET /b/poll?since=<seq>&wait=<ms>` returning `{ events, seq }`, each event `{ seq, at, type: 'answer', id, action, code, text, agentId, minutes }`; `POST /b/pairing`.
  - phone side (phone token): `GET /api/state` returning the last snapshot plus `laptopSeenAt` and `offline` (true when no snapshot arrived for 180 s); `POST /api/answer` (at most 16 KB) returning `202 { queued: true, seq }`; `POST /api/pair` as today.
  - removed: `/b/state`, `/b/items`, `/b/talk`, `/api/items/:id/answer`, `/api/nudge`, `/api/talk`.
  - `createRelay({ phoneToken, brokerToken, dataFile, now, pollMaxMs, pairTtlMs })`; the snapshot and the undelivered answers are kept in `dataFile` and events older than 7 days are dropped.
- Produces: `createRelayClient({ url, token, fetchFn = fetch }) -> { putSnapshot(snapshot), poll(since, waitMs), newPairingCode() }`.

- [ ] **Step 1: Rewrite the item tests** in `test/relay.test.mjs` as mailbox tests (the token, pairing, JSON-only and long-poll tests stay):

```js
test('the page reads the snapshot the broker put', ...)
test('an answer is queued and reaches the broker poll in order', ...)
test('the relay does not judge an answer', ...)        // an unknown id and a wrong code are queued all the same
test('a snapshot over 256 KB is 413; an answer over 16 KB is 413', ...)
test('offline turns true 180 s after the last snapshot', ...)
test('a restart keeps the snapshot and the answers not yet delivered', ...)   // two relays on one dataFile
test('the removed routes are 404', ...)
```

- [ ] **Step 2: Run them.** Expected: the new tests FAIL.
- [ ] **Step 3: Change `relay/relay.mjs`** and write `src/relay-client.mjs` with its tests (a real relay on port 0).
- [ ] **Step 4: Run all tests.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Turn the relay into a mailbox that judges nothing"`

### Task 13: The broker loop, the pushes, the command line

**Files:**
- Create: `src/broker.mjs`, `src/spool.mjs`, `bin/frontdesk.mjs`, `test/broker.test.mjs`

**Interfaces:**
- Consumes: every module above.
- Produces:
  - `createSpool({ dir }) -> { put(entry): void, take(): entry[] }` (one JSON file per entry; `take` reads and deletes)
  - `createBroker({ cfg, herdrWatcher, lbWatcher, lb, items, actions, policy, mute, relay, push, idle, spool, now }) -> { tick(kind): Promise<void>, snapshot(): object, start(): void, stop(): void }`; `kind` is `herdr` (every 5 s), `launchbox` (every 30 s), `relay` (the poll loop), `minute`. `push(payload)` sends one Bark push; `idle()` returns seconds.
  - The snapshot: `{ laptopAt, herdr: 'ok'|'down', launchbox: 'ok'|'down', agents: [{ id, name, folder, status, sinceMs }], projects: [{ id, name, state, running, ready }], usage, items: [{ id, kind, title, detail, actions, code, cls, created, state }], recent: [{ id, kind, title, state, result, closedAt }], muteUntil }`. `folder` is the last part of the agent's folder path.
  - `bin/frontdesk.mjs`: `run`, `pair`, `status`, `notify <urgent|normal|low> "<title>"`, `mute <minutes>`, `hold`, `resume`. `notify`, `mute`, `hold` and `resume` leave a spool entry.

The broker puts a snapshot whenever it changes and at least every 60 s; that is the heartbeat. It also writes each snapshot to `<cfg.dir>/snapshot.json` (mode `0600`), which `frontdesk status` prints.

Titles: a dialog item's title is the dialog's question; a turn item's is `<folder>: asks you something` or `<folder>: finished`; a bead item's is `Handed back: <title>`; a run item's is `Run failed: <jobId>`. `detail` is the dialog block, the last message, or the reason, through `maskSecrets` then `clip`.

A push: `pushText({ id })`, which is always `Test` and the id, plus `level: 'timeSensitive'` for `normal` and `urgent`, and `url: <publicUrl>/#item=<id>`.

- [ ] **Step 1: Write the failing tests** (every fake, a clock the test moves, a `push` that records). These are the spec's done-when items 1 to 7:

```js
test('1. a blocked session gives one push after the grace, and a dialog item with allow and deny', ...)
test('1. allow reaches herdr as one key 1; deny as esc', ...)
test('2. a dialog that changed after the push is refused and shows as changed', ...)
test('3. answered at the desk inside the grace: no push', ...)
test('3. answered at the desk later: the item closes as desk', ...)
test('4. a handed-back bead and a failed run give one push each; skip and retry reach LaunchBox', ...)
test('5. an agent outside the folders is in no snapshot and no push', ...)
  // JSON.stringify of every snapshot and every push payload holds neither its folder nor its pane text
test('6. a muted profile sends nothing; a low item goes only into the digest', ...)
test('7. a reply reaches an idle session; it is refused for a working or a blocked one', ...)
test('the owner at the desk delays a push by 120 s and drops it if the item closed', ...)
test('the 13th push in an hour is one "more items" push', ...)
test('the relay down: items stay, the push goes, the snapshot is sent on return, no push twice', ...)
test('an answer that arrives late meets the guards', ...)
test('herdr down shows in the snapshot and sends no key', ...)
test('a spooled mute silences the next push; a spooled note becomes an item', ...)
test('a snapshot goes out at least every 60 s, and to snapshot.json with mode 0600', ...)
```

- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement `src/spool.mjs`, `src/broker.mjs`, `bin/frontdesk.mjs`.** `hold` is `policy.mute` with no end plus LaunchBox's pause in hold mode (`PUT /api/pause` with `{ "mode": "hold" }`); `resume` undoes both. Check the pause body against LaunchBox's `server.js:851` before use.
- [ ] **Step 4: Run all tests.** Run: `npm test`. Expected: PASS.
- [ ] **Step 5: Commit.** `git commit -m "Add the broker loop, the pushes and the command line"`

### Task 14: The page

**Files:**
- Modify: `relay/web/index.html`, `scripts/ui-check.mjs`

**Interfaces:**
- Consumes: `GET /api/state`, `POST /api/answer`, `POST /api/pair` (Task 12); the snapshot of Task 13.

- [ ] **Step 1: Extend `scripts/ui-check.mjs`** (WebKit, iPhone 14, a relay on port 0 fed by the test) with these checks, which fail before the page changes:
  - a dialog item shows its block in a mono block, and Allow and Deny, each at least 44px tall;
  - Allow posts `{ id, action: 'dialog.allow', code }` and nothing else;
  - a turn item shows its text, a reply box and Send; Send posts `session.reply` with the text;
  - a bead item shows Retry and Skip; a run item is a notice with no buttons (owner, 2026-12-17: a failed run has finished, so Stop does nothing; retrying a run waits for the LaunchBox plan);
  - Sessions lists each agent with one status word; Projects lists each project;
  - the nudge target lists only agents that are `idle` or `done`;
  - items in state `changed` and `desk` show as text with no buttons;
  - `offline: true` shows the banner with the time of `laptopSeenAt`;
  - a detail of 1500 characters does not make the page scroll sideways;
  - `grep -oE '#[0-9A-Fa-f]{3,6}\b' relay/web/index.html` finds nothing.
- [ ] **Step 2: Run it.** Run: `node scripts/ui-check.mjs`. Expected: the new checks FAIL.
- [ ] **Step 3: Change the page.** One primary button per card. Mute offers 1 hour, until tomorrow 07:00, and resume.
- [ ] **Step 4: Run it.** Expected: `all checks passed`. Look at the screenshots it saves.
- [ ] **Step 5: Commit.** `git commit -m "Show dialogs, sessions and projects on the page"`

### Task 15: The live check and the phone sheet

**Files:**
- Create: `scripts/live-herdr-check.mjs`, `docs/phone-test-sheet.md`

**Interfaces:**
- Consumes: the real `herdr`; `createHerdr`, `createHerdrWatcher`, `createItems`, `createActions`.

- [ ] **Step 1: Write `scripts/live-herdr-check.mjs`.** It opens one temporary pane as `scripts/record-samples.mjs` does, with the folder added to a temporary profile, and drives the real code path with a grace of 2 s:
  1. a write prompt; the watcher gives a dialog event; an item opens; `dialog.allow` runs; the file exists;
  2. a write prompt; `dialog.deny`; the file does not exist;
  3. a write prompt; the test presses `1` itself through herdr; `dialog.allow` is then refused as `desk`;
  4. a counting prompt in `auto` mode with `minWorkSec: 0`; the watcher gives a turn event whose text holds the question;
  5. it closes the pane and deletes its folder. It prints one line per step and exits 1 on the first failure.
- [ ] **Step 2: Run it.** Run: `node scripts/live-herdr-check.mjs`. Expected: five `ok` lines. A temporary pane shows for about two minutes.
- [ ] **Step 3: Write `docs/phone-test-sheet.md`**: how to start the relay with `--lan` and the broker, how to pair, and one row per check: push when locked; push under a Focus; tap opens the item; Allow and Deny on a real session; a typed reply; a handed-back bead; mute; the digest. Each row has "do this", "pass when" and an empty result.
- [ ] **Step 4: Run everything.** Run: `npm test && node scripts/mutants.mjs && node scripts/ui-check.mjs`. Expected: all pass.
- [ ] **Step 5: Commit.** `git commit -m "Add the live herdr check and the phone test sheet"`
