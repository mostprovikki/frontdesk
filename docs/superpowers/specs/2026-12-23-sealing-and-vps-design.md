# Sealing and the VPS

Bead `frontdesk-9ia.1` (epic `frontdesk-9ia`). Written on 2026-12-23 and approved by the owner the same evening.
An independent review the same evening said fix then ship. Its findings are folded in: the order
of the pairing requests (5.2), what a changed page can really do (4.2), a deploy that ships
tracked files only (5.6), counters that survive a lost state file (5.4), and seven smaller ones.
A second review, of this design with its plan, also said fix then ship. Folded in: a snapshot may
be read twice (5.1), the service must find herdr (5.7), the relay's config lives in its volume
(5.6), what a push tap opens (5.5), and the limit that the VPS can still send pushes (4.2).
It fills in sections 6.2 (relay on the VPS) and 6.4 (sealing) of the Stage A design
(`2026-12-17-stage-a-reach-the-owner-design.md`) and its "Done when" item 8. It also settles
`frontdesk-i2e` (a proof per Hold tap) and `claude-scheduler-57a` (the broker's own LaunchBox token).

**The owner's answers (2026-12-23).**

| # | Choice | Answer | Where |
|---|---|---|---|
| A1 | How the sealing is built | The browser's own crypto, no library | 4.1 |
| A2 | A taken-over VPS could run commands on the Mac | The page moves to a separate static host | 4.2 |
| A3 | A proof per Hold tap | Sealing is the proof; no code per row | 5.9 |
| A4 | The broker's own LaunchBox token | Later; the plan keeps it as an optional task | 5.8 |

## 1. Intent

The relay moves from the Mac to a VPS, so the phone reaches the page from anywhere. A server on
the internet must not hold readable dialogs, replies or project names, and must not be able to
change what runs on the phone. So every snapshot and every answer is sealed between the laptop
and the page, the relay stores and forwards what it cannot open, and the page is served from
somewhere else. The broker becomes a launchd service, so it survives a closed terminal and a restart.

Why now: it is the only part of Stage A with nothing built, and Stage A is not proven until a
real phone works away from the home Wi-Fi.

## 2. Goals, non-goals, anti-goals

**Goals**
1. The relay's disk, memory, logs and backups hold no readable item, session, project or answer.
2. A message that is replayed, reordered, altered, or sent back in the other direction is refused.
3. Pairing withstands a relay that swaps keys: the owner sees two different check codes.
4. A lost phone is cut off with one command, `frontdesk pair --reset`.
5. The relay, Caddy and the owner's own bark-server run on the VPS from one command. The broker
   runs as a launchd service.
6. A leaked phone token alone can neither read anything nor place an answer. It can only fill
   the mailbox, which has a cap.
7. Taking over the VPS gives an outage and the power to send pushes. It cannot read a message,
   change the page or place an answer.

**Non-goals**
- Protection against a taken-over page host, or a taken-over phone (4.2).
- Automatic key rotation. More than one phone.
- Sealing the push. Bark has its own encryption, and a push says only "Test" and an id.
- Stop from the phone and Hold from a card (`frontdesk-9ia.6`, `frontdesk-9ia.5`).
- The unsealed same-Wi-Fi mode. It is removed (section 7).

**Anti-goals**
- A switch or a fallback that makes the broker publish unsealed data.
- An answer accepted because the relay vouched for it: its time, its number or its token check.
- A private key, a shared key or a pairing value in a log, a snapshot, a push or the audit log.
- A check code that the relay can make match by trying keys.
- The VPS able to reach the laptop or LaunchBox, or to change the page.
- A plain snapshot or a token of the Mac's test relay copied to the VPS.

## 3. Constraints

- From Stage A: the laptop makes outbound connections only. Node, no build step, the standard
  library only. Ports come from the registry and a busy port is an error. LaunchBox stays
  reachable from this Mac only. The push text does not change.
- A browser offers its crypto only on https or on `127.0.0.1`.
- The phone's private key must never be exportable.
- Every guard has a mutant in `scripts/mutants.mjs`. Test fakes copy real shapes. Each "Done
  when" item is watched to fail before it passes.
- The owner gives SSH access to the VPS (plan page of 2026-12-23, Q3). Nothing on it is touched
  except what this deploy puts there.

## 4. Approaches

### 4.1 How a message is sealed

| Approach | For | Against |
|---|---|---|
| **A. The browser's own crypto** (chosen): ECDH P-256, HKDF-SHA-256, AES-256-GCM, the same calls in Node | No dependency. The phone's private key cannot be exported, even by the page's own code. One module can serve both sides. | More lines than one library call. |
| B. A crypto library copied into the page | One call seals a message. | A third-party file to trust and keep current. The key sits in storage the page can read. |
| C. TLS to the VPS only | About a day faster; Stage A section 8 allows the cut. | The VPS reads everything it holds. "Done when" 8 fails. |

A was probed on 2026-12-23 in WebKit at iPhone size against Node 22: a key pair made and kept
across a reload, private key export refused, a message opened in each direction, a changed
counter refused, the same check code on both sides. 11 of 11 checks. The probe was thrown away.

### 4.2 Whoever serves the page controls the phone's side

Sealing hides what the relay stores and forwards. It does nothing against a changed page: that
page runs on the phone, with the key. A changed page can:

- read everything the page shows;
- press Allow, Deny, Hold, Retry and Skip;
- **run commands on the Mac.** The phone may type any text into an idle session
  (`src/actions.mjs:60`), and the owner's sessions run in `auto` mode, so the text is carried
  out with nobody at the keyboard.

It cannot merge or activate a project: those need Touch ID at the Mac.

Today the relay serves the page. On a VPS that makes the VPS the weak point: it faces the
internet, runs three services, and an agent session holds its SSH login.

| Approach | For | Against |
|---|---|---|
| **The page on a separate static host** (chosen, A2) | The VPS handles sealed messages only; taking it over gives an outage. The page host has no service to attack and no login for any agent. | Trust moves to the owner's account at that host. A second, small deploy. About half a day. |
| Typed text off unless switched on at the Mac | A changed page can only press buttons a session offered. | Typing from the phone needs planning ahead. The page can still read everything. |
| Both | The strongest. | About a day. |
| Accept it as it is | No work. | A taken-over VPS runs commands on the Mac. |

**What the VPS can still do.** bark-server runs there, so whoever takes the VPS over can send a
push that says anything, for example "pair again" with a link to a lookalike page. A lookalike
page is a real phone to the pairing, so its letters would match. Two rules answer it: the owner
pairs only inside the Home Screen page, never from a link in a push; and `frontdesk pair` prints
the page host, to compare with the address on the phone.

### 4.3 How the check code resists a relay that swaps keys

| Approach | For | Against |
|---|---|---|
| **Commit first, then reveal, in a fixed order** (chosen) | A short code is enough. The relay must fix its own keys before it sees either real key, so its chance of a matching code is tiny for each pairing. | Two more requests at pairing, and the order must be exact (5.2). |
| Swap keys, then compare | The least code. | Broken. The relay sees both real keys before it has to answer, tries a few million keys of its own, and makes both codes match in about a second. |
| The laptop's key in a QR code | Nothing to compare. | A QR encoder is a dependency or about 300 lines, and the phone needs a camera step. |

### 4.4 Where the rate limit lives

Caddy has no rate limit in its standard build; it needs a plugin and a custom build. So the
limit goes into the relay, where a test and a mutant can cover it, and Caddy stays the standard image.

## 5. Design

### 5.1 The sealing module (`relay/web/seal.js`, loaded by the page and by the broker)

One file, used by both sides: Node 22 and WebKit offer the same crypto calls. Key storage is
outside it.

- **Keys.** Each side makes an ECDH P-256 key pair at pairing. From the shared secret, HKDF-SHA-256
  with salt = SHA-256(laptop public key, then phone public key) gives two AES-256-GCM keys: one
  for messages to the phone, one for messages to the laptop.
- **Envelope.** `{ v: 1, pid, n, iv, ct }`. `pid` names the pairing (the first 8 bytes of the
  salt). `n` is the sender's counter. `iv` is 12 random bytes. `ct` is the sealed JSON.
- **Bound data.** The version, the direction, `pid` and `n` are bound into the seal, so a
  message cannot be moved to another direction, pairing or position.
- **A random `iv`, not the counter.** A counter that restarts after a restored file would repeat
  an `iv`, and a repeated `iv` breaks AES-GCM. The counter is only for replay.
- **The counter is the larger of "the last one plus 1" and the clock in milliseconds.** A lost
  state file then cannot send a counter backwards.
- **Open refuses,** each with its own reason word: not an envelope, a wrong version, a wrong
  `pid`, a failed seal, a counter that is too low. An answer's counter must be higher than the
  last one accepted. A snapshot's may equal it, because the page reads the same snapshot every
  5 seconds while the broker sends a new one only on a change or once a minute; it must not be lower.

### 5.2 Pairing (`frontdesk pair`, the relay, the page)

Two orders are the whole defence. **The phone holds the commitment before it sends its key. The
laptop holds the phone's key before it reveals its own.** If either is merged into one request,
the relay can wait, see a real key, and then choose its own to make the codes match.

1. Laptop: `frontdesk pair` makes its key pair and a random 32 bytes, and sends the relay only
   their hash (the commitment). The relay answers with the 6-digit pairing code. The rules of
   that code do not change: 10 minutes, one use, dead after 5 wrong tries.
2. Phone, first request: sends the pairing code. The relay answers with the phone token and the
   commitment. The phone keeps the commitment.
3. Phone, second request: only now makes its key pair (private key not exportable, kept in
   IndexedDB) and sends its public key.
4. Laptop: takes the phone's public key from the relay, and only then reveals its own public key
   and the 32 bytes.
5. Phone: checks that the revealed values hash to the commitment it has held since step 2. If
   not, it stops, forgets its keys and says the pairing was changed on the way.
6. Both show the same check code, taken from a hash of both public keys. It is six letters in
   two groups, so it cannot be confused with the 6-digit pairing code.
7. Laptop: `frontdesk pair` prints the page host and asks "The phone shows the same letters?
   y/N". On `y` it writes `pairing.json` (mode 600) in the profile folder. On anything else it
   cancels: the relay drops the pairing and makes a new phone token.
8. Phone: shows the letters with two buttons, "They match" and "They differ". "They differ"
   unpairs the phone at once: a relay that swapped keys could otherwise go on showing it forged data.
9. The broker seals from then on. The phone shows nothing of the laptop until "They match" was
   tapped and the first sealed snapshot opens.

Nothing the relay hands out at pairing is a secret that opens a message. The phone token only
lets a client use the mailbox, and every pairing gets a new one, so an earlier phone's token
stops working. The owner pairs inside the Home Screen page, not in Safari first (section 11).

### 5.3 The relay as a mailbox of sealed messages (`relay/relay.mjs`)

- `PUT /b/snapshot` takes `{ sealed }`; `GET /api/state` gives `{ sealed, now, laptopSeenAt }`.
- `POST /api/answer` takes `{ sealed }`; `GET /b/poll` gives events `{ seq, at, sealed }`.
- New: the pairing requests of 5.2 on each side, cancel, and `POST /b/reset`.
- **Only envelopes are stored.** A body that is not the envelope shape, with bounded lengths, is
  refused with 400. An old broker can then never leave plain text there by mistake.
- **The queue has a cap.** Past it, a new answer is refused with 429 and nothing is dropped.
- **The relay does not serve the page** (A2). It answers the page's requests from one allowed
  origin, the page host, named in its config.
- The data file holds the sealed snapshot, the queued sealed answers, the pairing's public
  values, and the phone token (moved from `config.json`, so a pairing or a reset can change it).
  7 days, as today.
- The path of the relay's config file is a setting, so on the VPS the config and the broker token
  live in the data volume and survive a redeploy.
- **Rate limit** per client address: strict on the pairing requests, looser elsewhere, 429 when
  over. The address is the socket's, or the header Caddy sets when the relay is told it runs
  behind Caddy.
- The listen address is a setting: `127.0.0.1` by default, the container's own network on the VPS.
  `--lan` is removed.

### 5.4 The broker (`src/broker.mjs`, `src/relay-client.mjs`, `bin/frontdesk.mjs`)

- **No pairing, no publishing.** Without `pairing.json` the broker sends no snapshot, and
  `frontdesk status` says to run `frontdesk pair`. There is no unsealed path.
- **Snapshots** are sealed with the counter of 5.1. A lost `broker-state.json` therefore does
  not freeze the page.
- **Answers.** Each event is opened first. A refused envelope is logged with its reason word and
  never with content. A sealed answer carries the phone's own send time. The 10-minute rule uses
  that time as well as the relay's: an answer is refused when either says it is older than
  10 minutes, or when the phone's time is more than 2 minutes ahead. After a lost state file a
  replay is still stopped by that rule once it is 10 minutes old.
- **Results** name the answer's own counter instead of the relay's number, so the page matches a
  result without trusting the relay. The last accepted counter is kept for each pairing, so a
  high counter left by an earlier phone cannot refuse the next one.
- **`frontdesk pair --reset`.** First it deletes `pairing.json`, which alone cuts the lost phone
  off: nothing new is sealed for it and nothing it sends opens. Then it asks the relay to reset:
  a new phone token, the sealed snapshot and the queue emptied. Then it pairs as in 5.2. If the
  relay cannot be reached, it says the relay's reset is still owed, and the next `pair` does it first.

### 5.5 The page (`relay/web/`, served from the page host)

- The script moves out of `index.html` into `app.js`; sealing is `seal.js`. A
  Content-Security-Policy in the page itself allows no inline script and connections only to
  the relay.
- A small `settings.json` beside the page names the relay's address, and the page's
  Content-Security-Policy names the same address; both are written by `deploy/page.sh`.
- **A page with no keys that was not opened by a pairing link offers no pairing.** It says to open
  Frontdesk from the Home Screen. A push tap opens the link in the browser, not in the Home
  Screen page, and pairing there would replace the real pairing.
- The key pair and the counters live in IndexedDB; the token stays in localStorage.
- **Offline is decided from the sealed laptop time** against the phone's clock (3 minutes), not
  from the relay's word.
- A snapshot with a lower counter than the last one opened is refused, and the page says so in
  its own words: it is not shown as "laptop offline".
- Answers are sent one at a time, so two quick taps cannot arrive in the wrong order.
- New states, each with its own text: waiting for the Mac at pairing; "this phone's key no
  longer matches the laptop, pair again"; "this address cannot be used: sealing needs https".
- "Remove the token from this phone" becomes "Unpair this phone": token, keys and counters go.

### 5.6 The VPS and the page host (`deploy/`)

- One Compose file, three services. `caddy`: the standard image, TLS for two host names.
  `relay`: Node 22 running `relay/relay.mjs` as a non-root user, data in a volume, no port
  published on the host. `bark`: the bark-server image, pinned, data in a volume.
- Two host names, given as parameters: one for the relay, one for bark-server.
- **Only tracked files are shipped:** the deploy takes `relay/` and `deploy/` from git, not
  from the folder. The Mac's `relay/config.json` (its tokens) and `relay/data/` (a plain
  snapshot from earlier tests) never leave the Mac.
- `deploy/deploy.sh <ssh host> <relay name> <push name> <page origin>` ships them, writes the
  relay's config in the volume (the allowed origin, the listen address, "behind Caddy"), starts
  the services, and waits for `/healthz` over https. Running it again updates, and is the only way the pinned
  images get newer. It stops with a message if port 80 or 443 is already taken, or if Docker is
  missing; installing Docker is asked first, not done silently.
- The relay makes its two tokens at first start on the server. The broker token comes to the
  laptop's config once, over SSH.
- bark-server sits under a random URL prefix, so a stranger cannot find it and use it.
- No request bodies in any log. Logs kept 7 days.
- **The page host.** `deploy/page.sh <relay address>` writes a folder with the page's files, its
  `settings.json`, and the relay's address in the page's Content-Security-Policy. The owner uploads that folder to a static host under their own account. No
  agent holds a login there.

### 5.7 The broker as a launchd service (`frontdesk service install | uninstall | status`)

- A LaunchAgent for the logged-in user: starts at login, restarts when it dies, with the
  absolute paths of the node that ran the install and of this repo. Its log is in the profile
  folder and is cut by size at start.
- **The service must find herdr.** A LaunchAgent starts with a short PATH, and the profile says
  only `herdr`. `install` resolves it to an absolute path, writes that path's folder into the
  service's PATH, and refuses when herdr is not found.
- `install` refuses to run from a worktree, and `status` says when the node it named is gone.
- The one-broker lock already refuses a second broker, so a terminal broker and the service
  cannot both run.
- The owner runs `install` at the sitting: it changes the Mac's login items.

### 5.8 The broker's own LaunchBox token (`claude-scheduler-57a`)

Today the broker reads `~/.launchbox/token`, the Mac page's token, which opens every route. The
gain of a token of its own is least privilege: a bug in the broker reaches 12 routes and no
more. It is smaller than the bead says: none of those 12 routes raises an approval today, so the
shared Touch ID grace window (`lib/approval.js:214`) is not reachable through them. That is why
the owner chose "later" for A4.

- LaunchBox makes a second token, `~/.launchbox/frontdesk.token`, in its data folder, which a
  bead run already cannot read. Its scope is the 12 routes the broker calls
  (`src/launchbox.mjs:48` to `69`) and nothing else.
- A call with that token never earns or uses a grace window, and never raises a Touch ID sheet:
  where a route would ask, the call is refused.
- frontdesk's `launchbox.tokenFile` points at the new file. The Mac page's token is unchanged.
- This is a LaunchBox change, built in a worktree there, merged only with the owner's OK.
  Nothing else here waits for it.

### 5.9 A proof per Hold tap (`frontdesk-i2e`)

None is added. After sealing, an answer must open with the pairing key and carry a fresh
counter, so a leaked phone token can no longer place a hold. A one-time code per project row
would stop nothing that a thief of the key could not also read from the snapshot.

## 6. Tests

- **The sealing module:** a round trip in each direction; each refusal of 5.1; the two
  directions use different keys; two seals of the same text differ; a counter after a lost
  state file is still higher; a snapshot with the same counter opens again and an answer does not.
- **Pairing:** a commitment that does not match is refused; `N` leaves no pairing and a new phone
  token; the check code for fixed keys is a fixed value on both sides; a relay that swaps keys
  gives two different codes; **a relay that holds back the commitment until after the reveal
  cannot get one from the laptop**, because the laptop has no phone key yet.
- **The relay:** stores only envelopes; refuses plain JSON; the rate limit; the queue cap; reset;
  a request from another origin is refused.
- **The broker:** no pairing means no snapshot; an unsealed answer, a replayed one, one sealed
  for the other direction and one whose own time is over 10 minutes old are each refused; results
  name the answer's counter; a deleted state file does not stop snapshots from opening.
- **"Done when" 8:** an end-to-end test puts a marker text in a dialog and checks that the
  relay's data file and every body the relay sent or stored do not contain it, and that the
  stored snapshot, once opened with the phone's keys, does.
- **The deploy:** the list of shipped files holds nothing that git ignores; the relay's config
  and tokens are in the volume; the page's Content-Security-Policy names the relay.
- **The service:** the plist's PATH finds herdr; install refuses when it cannot, and from a worktree.
- **Mutants,** one for each guard: the direction not bound, the counter not checked, the
  commitment not checked, the phone's key sent with the pairing code, the laptop revealing
  before it has the phone's key, an unsealed answer accepted, the phone's own time ignored, plain
  JSON stored by the relay, the old key still accepted after a reset, the rate limit off, the
  queue cap off, any origin allowed.
- **Page checks** in WebKit, sealed, with the page and the relay on two local addresses: the
  pairing flow shows the letters; a sealed snapshot opens; an older snapshot is refused with its
  own text; the same snapshot read twice, and again after a reload, shows with no error; the
  key-mismatch state; "They differ" unpairs; a page with no keys and no pairing link offers no
  pairing; a sealed answer reaches the test broker; two quick taps arrive in order; the no-https state.
- **Live, at the sitting:** the relay answers over https; the marker text is nowhere in the
  deploy folder or the volume on the VPS; a push arrives from the owner's bark-server; the broker
  comes back after a kill.

## 7. Calls I made (correct any of them)

- **The unsealed same-Wi-Fi mode is removed.** A switch that turns sealing off is itself a risk.
  The phone sitting therefore runs against the VPS, and `docs/phone-test-sheet.md` is rewritten for it.
- Commit first, then reveal, in the order of 5.2. One sealing module for both sides (5.1).
- A random `iv`; a counter that follows the clock, only for replay (5.1).
- The check code is six letters, not digits (5.2).
- The rate limit and the queue cap in the relay; the standard Caddy image (4.4).
- The laptop's key in a file, mode 600, like the tokens. Not the Keychain.
- No automatic key rotation; `pair --reset` is the rotation.
- Results name the answer's own counter (5.4).
- The page's script in its own file, with a strict Content-Security-Policy (5.5).
- Two host names; bark-server under a random URL prefix; only tracked files shipped (5.6).

## 8. Left to the builder

- The encodings inside the envelope, the format of the state files, the numbers of the rate
  limit and of the queue cap.
- The wording of the new page states, inside the dense product UI rules.
- The label of the LaunchAgent and how its log is cut.
- Whether the running broker watches `pairing.json` or reads it on each tick.
- How the page checks serve the page on a second local address.

## 9. Needs the owner

- The SSH host, and two host names (or an OK for names that embed the server's address).
- A static host for the page under the owner's own account, and the upload of its folder.
- In the Bark app: add the new server, copy the new device key, set the push encryption key.
- **A 15-minute probe on the phone, before the page is built** (Thursday): a small test page on
  the static host, opened in Safari and from the Home Screen, plus one push with a link. It
  settles the notes of section 11 that the page's design rests on.
- `y` at pairing, `frontdesk service install`, and the phone sitting.

## 10. Done when

1. With a marker text in a dialog, the relay's data file does not contain it: in the test on the
   Mac, and anywhere under the deploy folder and the volume on the VPS (Stage A item 8).
2. Pairing through a relay that swaps keys, in either order of 5.2, shows two different codes,
   and `N` leaves no pairing.
3. A replayed answer, an answer over 10 minutes old by the phone's own time, an unsealed answer
   and an answer sealed for the other direction are each refused, with the reason in the log.
4. After `frontdesk pair --reset` the old phone opens nothing and its answers are refused.
5. A phone token with no key cannot place a hold.
6. The phone, on mobile data, opens the page from the page host, a push from the owner's
   bark-server arrives, and tapping it never leads to a second pairing.
7. The broker comes back by itself after a kill and after a login.
8. The relay answers no request for the page, and refuses a request from any other origin.
9. Each of 1 to 8 was watched to fail before it passed.

## 11. Notes (UNVERIFIED)

**The phone probe, 2026-12-26** (the owner's iPhone, iOS 18.7, the real page host):

- The browser's crypto works over https, a private key cannot be copied out, and seal and open work.
- Safari kept the key between two visits. For the Home Screen page that is still to be seen.
- The Home Screen page reports itself as one, and its storage is apart from Safari's, both ways. So
  "add first, then pair" is right, and the state with no pairing from a link stays.
- A tapped link opens the phone's **default browser** (here not Safari), never the Home Screen page.
  A push's link will do the same: that page has no keys and says to open Frontdesk from the Home
  Screen. A push that opens the Home Screen page itself needs web push.
- bark-server under a URL prefix works with the app, and pushes arrive (2026-12-26).

- The probe ran in Playwright's WebKit, not on the iPhone. Real Safari may differ; the sitting shows it.
- On iOS a Home Screen page may keep its storage apart from Safari. If so, a phone paired in
  Safari must pair again after "Add to Home Screen". The sheet says: add first, then pair.
- Whether iOS ever clears IndexedDB of a Home Screen page. If it does, the phone pairs again.
- bark-server: whether the Bark app accepts a server address with a URL prefix; whether its basic
  auth covers `/register`; whether it needs an Apple push key of its own. Its flags
  (`--url-prefix`, `--user`, `--password`, `--proxy-header`) were read from its source on 2026-12-23.
- Whether a host name that embeds the server's address gets a certificate without trouble.
- Whether a push tap opens the browser or the Home Screen page. 5.5 is written for the browser.
- Whether a device key leaked from the VPS lets anyone send pushes from elsewhere for good.
- The licence for LaunchBox, which Stage A section 12 lists under "Needs the owner", is not
  part of this design; its state was not checked.
- Whether a Content-Security-Policy written in the page is enough on the chosen static host, or
  the host must also send it as a header.
- The LaunchBox side of 5.8 was read only at `lib/token.js` and `lib/approval.js:214`.

## 12. As built (2026-12-24)

What the build changed or settled, by section. The plan's decision table holds the owner's answers.

- **5.2 and 5.5, where pairing is offered.** The Home Screen page offers pairing with no link:
  its icon opens with none, so "a page with no keys that was not opened by a pairing link offers
  no pairing" would have made a first pairing there impossible. A browser page with no keys and
  no link still offers none. The page tells the two apart the way the phone probe does
  (`navigator.standalone`, or the standalone display mode); the probe's line 5 checks that on
  the phone.
  `frontdesk pair` prints the bare code first, to type in the Home Screen page, and the link
  only as the second way.
- **5.3, the limits.** For each address in one minute: 20 pairing requests and 300 others. The
  queue holds 100 answers. A request with the broker's token is never limited.
- **5.3, the rest of the relay.** The data file holds no value of a pairing under way: a relay
  restart during pairing means pairing again. Cancelling a pairing that no phone joined makes
  no new phone token, so the paired phone is not cut off by it. The relay keeps an idle
  connection longer than Caddy does, so Caddy never sends a request down a closing one.
- **5.6, the tokens.** `deploy.sh` writes the relay's config without tokens, and the relay makes
  each missing token at its start. `deploy/token.sh <ssh host>` brings the broker's token and
  the relay's address into the profile config; the token is never printed.
- **5.6, the scripts.** A second `deploy.sh` recreates the containers: the relay's files and
  the Caddyfile are bind mounts, so compose alone would leave the old code running.
  `page.sh` builds the page from committed files only, and says that the page needs a host
  name used by nothing else: any other page on the same host name could use the phone's keys.
  `check.sh` fails when its search could not run, and asks once from another origin.
- **5.4, the push link.** With no `publicUrl` a push carries no link: the relay serves no page.
- **5.6, the logs.** "No request bodies in any log" holds for Caddy, and the push site has no
  access log at all. bark-server (v2.4.1) itself logs every request's address and body, so its
  container log holds the Bark device key. The owner's answer of 2026-12-24: that log stays,
  capped, until the sitting is done, and is then turned off.
- **5.7, the service.** The label is `local.frontdesk.broker.<profile>`. The log is
  `broker.log` in the profile folder; at each start a log over 1 MiB is cut to its last 256 KiB.
- **5.6, one Caddy for the server (2026-12-24).** The server already ran another app, whose
  Caddy held 80 and 443. So frontdesk ships no Caddy any more: two services, no published port,
  and a site file handed to the server's shared Caddy. Design:
  `docs/superpowers/specs/2026-12-24-shared-edge-design.md` in the `vps-edge` repo.
- **Section 9, the probe.** Task 6 was built before the phone probe (owner, 2026-12-24). The
  notes of section 11 are still open until the probe and the sitting.
- **The whole-change review of 2026-12-24** (no P0, 5 P1, 12 P2) is folded in above. Left as
  beads: the log caps measured against 7 days, images pinned by digest, a search of the
  containers' logs in `check.sh`, a bound on the limiter's map, and ages from the sealed time.
  Left to the owner: whether the phone page keeps loading fonts from two other hosts.
