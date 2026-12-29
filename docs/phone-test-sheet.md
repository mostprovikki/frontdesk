# Phone test sheet

One sitting with the iPhone on mobile data (Wi-Fi off), against the VPS. Every message between the
Mac and the phone is sealed: the relay holds only envelopes it cannot open. A push says only "Test"
and an id.

Use dummy text only until check 3 (the marker) has passed.

## You need

- The VPS: its SSH host, with Docker installed and the server's shared Caddy set up. That is
  done once for the server, from the `vps-edge` repo: `edge.sh <ssh host>`.
- Two host names that point at it: one for the relay, one for pushes.
- The static host for the page, under your own account. Its address is the **page origin**
  (`https://page.example.org`, scheme and host only). **Use a host name that serves nothing
  else.** Any other page on the same host name could use this phone's keys, and so type into
  your sessions.
- The Bark app on the phone, installed but **with notifications not yet allowed**: step 3 below.

## 1. Deploy (on the Mac, from the main checkout)

```bash
deploy/deploy.sh <ssh host> <relay name> <push name> <page origin>   # sends the site to the shared Caddy; ends with "the relay answers over https"
deploy/token.sh <ssh host>                                            # the broker's relay token and address into the profile config
deploy/page.sh https://<relay name> <out folder>                      # the page's five files
```

1. Upload the five files of `<out folder>` to the static host.
2. `deploy.sh` prints a command that shows the push address prefix. Run it. The push address is
   `https://<push name>/<prefix>`.
3. In the Bark app, **in this order**. The app comes with its maker's public server in the list,
   and gives this phone's push token to every listed server once notifications are allowed.
   - Add the push address as a server. Type it; the camera is not needed.
   - Delete `api.day.app` from the server list.
   - Now allow notifications, with Time Sensitive on. Refuse Critical Alerts, the camera and photos.
   - Check that the list holds only your own server. Copy its device key.
   - Set Push Encryption to AES-128-CBC with a key and an iv of 16 characters each.
4. Put these into `~/.frontdesk/personal/config.json` (`node bin/frontdesk.mjs status` creates it):
   - `publicUrl`: the page origin. Without it `frontdesk pair` stops, and a push's link opens nothing.
   - `folders`: `["~/mydevelopment/frontdesk/.phone-test"]`. Create the folder with `mkdir .phone-test`
     (git-ignored). Widen it only after check 3.
   - `bark.server` and `bark.deviceKey`: run `deploy/bark-key.sh <ssh host>` in your own terminal and
     type the key; it fills in both, and the server's alert settings. `bark.encrypt.key`
     and `bark.encrypt.iv`: the same two values as in the app.
   - `relay.url` and `relay.brokerToken` are already there: `token.sh` wrote them.
5. Keep the Mac idle during each check. If the Mac had input in the last 60 s, a push waits 120 s.

## 2. Start and pair

```bash
node bin/frontdesk.mjs run        # the broker, in a terminal for now
node bin/frontdesk.mjs pair       # in a second terminal: prints "Code" and eight digits, then waits
```

1. **Add first, then pair.** On the phone, with Wi-Fi off: open the page origin in Safari. It
   says "Open Frontdesk from the Home Screen" and offers no pairing: that is right. Tap Share,
   then Add to Home Screen. Close Safari. Open Frontdesk from the Home Screen.
2. The Home Screen page shows a field for the code. Type the eight digits and tap Pair.
   - If it shows the "Open Frontdesk from the Home Screen" sentence there too, the phone did not
     open it as a Home Screen page. Write that down, and open the link that `pair` printed on
     its third line instead.
3. The Mac and the phone each show six letters. Compare them.
4. Same letters: tap "They match" on the phone, then type `y` at the Mac. The phone says "Waiting
   for the first report from the Mac", then shows what needs you.
5. Never pair from a link in a push, and never type `y` when the letters differ.

The test session for every row is a Claude Code session in herdr, opened in
`~/mydevelopment/frontdesk/.phone-test` and started with `--permission-mode default`. Type only
dummy text into it. Give it this prompt: "Use the Write tool to create phone-test.txt containing
the line: test."

## 3. Checks

| # | Check | Do this | Pass when | Result |
|---|---|---|---|---|
| 1 | The letters | Step 2 above. | Both sides show the same six letters, and the page opens only after "They match" and `y`. | Passed, 27 Dec. Same letters on both sides. |
| 2 | "They differ" | Run `node bin/frontdesk.mjs pair --reset`. On the phone type the new digits. When the letters show, tap "They differ" and answer `N` at the Mac. Then pair again as in step 2. | After "They differ" the phone says "Unpaired, and nothing was kept", shows nothing of the Mac, and offers the code field again. `node bin/frontdesk.mjs status` says "not paired with a phone". The second pairing works. | Passed, 28 Dec. The phone said the sentence as written; the second pairing worked. |
| 3 | The marker | Send the test session the write prompt, with a word of your own in the file name, such as `marker-plum-7731.txt`. Wait for its card. Then run `deploy/check.sh <ssh host> <relay name> marker-plum-7731`. | Three lines, each starting with `ok`. | Passed, 27 Dec 01:06. |
| 4 | Push when locked | Lock the phone. Send the test session the write prompt. | A push shows within 30 s, from your own push server. It says only "Test" and an id. | Passed, 27 Dec 01:11. Only "Test" and an id. The Mac was in use, so the push waited for the desk delay. |
| 5 | Push under a Focus | Turn on a Focus that does not allow Bark. Repeat check 4 with phone-test-2.txt. | The push still shows, marked Time Sensitive. | Passed, 27 Dec. Shown as Time Sensitive under Do Not Disturb. |
| 6 | Tap opens the item | Tap the push from check 4 or 5. Then open Frontdesk from the Home Screen. | Your default browser opens a page that offers no pairing and says to open Frontdesk from the Home Screen (the probe of 2026-12-26 showed that a link never opens the Home Screen page). There the dialog's card waits. It never asks for a second pairing. | Passed, 27 Dec. The default browser opened and offered no pairing; the card waited in the Home Screen page. Its text read as an error and was reworded. |
| 7 | Allow on a real session | On the dialog card, tap Allow. | The session creates the file. The card moves to Answered as "Allowed from the phone". | Passed, 27 Dec 01:08. |
| 8 | Deny on a real session | Make a new dialog, then tap Deny. | The file is not created. The session reports the refusal. | Passed, 27 Dec 01:14. |
| 9 | A typed reply | Under Nudge, pick the idle test session, type "Say hello", and tap Send the reply. | The session gets the text as a prompt and answers. | Passed, 27 Dec 01:15; again 29 Dec 02:31 on the fixed page: no stray text, no jump. |
| 10 | A handed-back bead | Only with a LaunchBox project whose folder is inside `.phone-test` and whose beads hold dummy text. Cause a handed-back bead there, for example one whose gates fail. Without such a project, mark the row skipped. | One push arrives. The card offers Retry now and Skip. Skip holds the bead, and it leaves LaunchBox's inbox. | Passed, 29 Dec. Three hand-backs, one push, on the third (02:45:34): a hand-back that LaunchBox still retries sends none. Skip 03:05:41: the bead is deferred and left the inbox. |
| 11 | Mute | Tap Mute 1 hour, then make a new dialog. | No push arrives, but the card shows on the page. Resume pushes brings pushes back. | Passed, 27 Dec 01:24 to 01:28. "Test waited" 2 s after Resume pushes. |
| 12 | The digest | Set `digestTimes` in `~/.frontdesk/personal/policy.json` to a time 3 minutes ahead and restart the broker. Then run `node bin/frontdesk.mjs notify low "Digest test"`. | No push when the note is made. One push at the digest time. | Passed, 27 Dec 01:33. |
| 13 | Answered at the desk | Make a dialog, wait for its push, then answer it on the Mac. | Within 5 s the card moves to Answered as "Answered at the desk". | Passed, 27 Dec 01:24. The card closed in 2 s. |
| 14 | Hold a project, one-way | On the Projects row of a low-risk project, tap Hold, then tap "Hold: only the Mac can lift it". | The row says "Held since" and has no button. LaunchBox's Project page shows the hold. Lift it at the Mac with Touch ID. | Passed, 29 Dec 03:02. Lifted at the Mac. |
| 15 | Hold and lift from the phone | At the Mac, switch "Phone may lift a hold" on for that project (Touch ID). On the phone tap Hold once, then Lift hold. Switch it off again at the Mac. | After Hold the row says "Held since". After Lift hold it says Active again and the Mac shows no hold. No Touch ID sheet appears at the Mac for either tap. | Passed, 29 Dec 03:05. Hold and Lift hold from the phone, one tap each. |
| 16 | Retry now | Needs the project of check 10. Cause a fresh hand-back there, with a bead that check 10 did not skip. Tap Retry now on its card. | The card moves to Answered as "Retried from the phone". LaunchBox shows the bead running. | Passed, 29 Dec 02:51, on a capped hand-back (the same tap as the end of check 17). Retry now on one below the cap was not tapped on the phone. |
| 17 | Retry now, refused, then past the cap | Let the bead of check 16 hand back again. Hold the project as in check 14, then tap Retry now on the new card. Lift the hold at the Mac. Let the bead hand back a third time: LaunchBox now stops retrying it and a push arrives. Tap Retry now on that card. | While held: the card stays and says "Not done: not now: project is on hold since" and a time in the phone's own time. After the third hand-back: Retry now starts the bead anyway, and the card moves to Answered. | Passed, 29 Dec. Past the cap 02:51:59: it ran. While held 03:03:13: refused with the time, and the card stayed. |
| 18 | The broker as a service | Stop the terminal broker with Ctrl-C first: only one broker can run. Then `node bin/frontdesk.mjs service install`, and `node bin/frontdesk.mjs service status`. | Install says "installed and started". Status says "running". The page still gets fresh snapshots. | Passed, 29 Dec 02:30. |
| 19 | The service comes back | Find the broker with `pgrep -f "frontdesk.mjs run"` and kill it. Wait 15 s. Then log out of the Mac and in again. | After the kill, and after the login, `service status` says "running" and a new dialog still reaches the phone. | Passed, 29 Dec. Killed: back in 1 s, and a new dialog reached the phone. After a restart of the Mac: login 20:21, running by itself at 20:22, and a new dialog was allowed from the phone at 23:21. |
| 20 | A lost phone | Run `node bin/frontdesk.mjs pair --reset` and answer nothing on the phone yet. Look at the page on the phone, and tap a button on an old card if one shows. | The phone says "This phone is no longer paired" and shows nothing of the Mac. Nothing is performed on the Mac. Then pair again as in step 2. | Passed, 28 Dec. |

## 4. After

- Put `digestTimes` back to `["13:00", "19:00"]`.
- Close the test session and delete `.phone-test`. Then put your real folders into `folders`.
- Say that the sitting is done. bark-server's own log is then turned off (decided 2026-12-24:
  that log holds each push's address, and so the Bark device key), and `deploy/deploy.sh` is run
  once more. Done, 29 Dec, 23:24: the old log is gone, and a push still arrives at Bark.
- The broker now runs as a service. `node bin/frontdesk.mjs service uninstall` removes it.
- After a Node upgrade the service names a node that is gone and cannot start. `node
  bin/frontdesk.mjs service status` says so; run `service install` again.
- Write each result in the table, with the time and anything odd. For check 6, write what a push
  tap opened: the page's design waits for that answer.
