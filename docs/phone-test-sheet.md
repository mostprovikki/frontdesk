# Phone test sheet

One sitting with the iPhone, on the same Wi-Fi as the Mac. This mode is not sealed (design 6.4).
Use dummy text only. A push says only "Test" and an id, with or without Bark encryption.

## Before the sitting

1. Put the profile config in `~/.frontdesk/personal/config.json`. Run `node bin/frontdesk.mjs status` once to create it.
   - `folders`: `["~/mydevelopment/frontdesk/.phone-test"]`. Use only this throwaway folder (git-ignored). Then no real session's text reaches the unsealed relay. Create it with `mkdir .phone-test`.
   - `bark.deviceKey`: the key from the Bark app
   - leave `publicUrl` empty: the broker uses the Mac's first Wi-Fi address
2. In the Bark app, allow Time Sensitive notifications.
3. Keep the Mac idle during each check. If the Mac had input in the last 60 s, a push waits 120 s.

## Start

```bash
node relay/relay.mjs --lan        # prints the Wi-Fi address and a pairing code (port 43000; a busy port is an error)
node bin/frontdesk.mjs run        # in a second terminal: the broker
node bin/frontdesk.mjs pair       # a new code, with the link to open on the phone
```

## Pair

1. On the phone, open the link `pair` printed (`http://<Mac address>:43000/#pair=<code>`).
2. Tap Pair.
3. Share, then Add to Home Screen, then open the page from the Home Screen.

The test session for every row is a Claude Code session in herdr, opened in
`~/mydevelopment/frontdesk/.phone-test` and started with `--permission-mode default`. Type only dummy text into it. Give it this prompt: "Use the Write tool to
create phone-test.txt containing the line: test."

## Checks

| # | Check | Do this | Pass when | Result |
|---|---|---|---|---|
| 1 | Push when locked | Lock the phone. Send the test session the write prompt. | A push shows within 30 s. It says only "Test" and an id. | |
| 2 | Push under a Focus | Turn on a Focus that does not allow Bark. Repeat check 1 with phone-test-2.txt. | The push still shows, marked Time Sensitive. | |
| 3 | Tap opens the item | Tap the push from check 1 or 2. | The page opens, and the card with the dialog is outlined. | |
| 4 | Allow on a real session | On the dialog card, tap Allow. | The session creates the file. The card moves to Answered as "Allowed from the phone". | |
| 5 | Deny on a real session | Make a new dialog, then tap Deny. | The file is not created. The session reports the refusal. | |
| 6 | A typed reply | Under Nudge, pick the idle test session, type "Say hello", and tap Send the reply. | The session gets the text as a prompt and answers. | |
| 7 | A handed-back bead | Only with a LaunchBox project whose folder is inside `.phone-test` and whose beads hold dummy text. Cause a handed-back bead there, for example one whose gates fail. Without such a project, mark the row skipped; it moves to the sealed sitting. | One push arrives. The card offers Retry now and Skip. Skip holds the bead, and it leaves LaunchBox's inbox. | |
| 8 | Mute | Tap Mute 1 hour, then make a new dialog. | No push arrives, but the card shows on the page. Resume pushes brings pushes back. | |
| 9 | The digest | Set `digestTimes` in `~/.frontdesk/personal/policy.json` to a time 3 minutes ahead and restart the broker. Then run `node bin/frontdesk.mjs notify low "Digest test"`. | No push when the note is made. One push at the digest time. | |
| 10 | Answered at the desk | Make a dialog, wait for its push, then answer it on the Mac. | Within 5 s the card moves to Answered as "Answered at the desk". | |
| 11 | Hold a project, one-way | On the Projects row of a low-risk project, tap Hold, then tap "Hold: only the Mac can lift it". | The row says "Held since" and has no button. LaunchBox's Project page shows the hold. Lift it at the Mac with Touch ID. | |
| 12 | Hold and lift from the phone | At the Mac, switch "Phone may lift a hold" on for that project (Touch ID). On the phone tap Hold once, then Lift hold. Switch it off again at the Mac. | After Hold the row says "Held since". After Lift hold it says Active again and the Mac shows no hold. No Touch ID sheet appears at the Mac for either tap. | |
| 13 | Retry now | Needs the project of check 7. Cause a fresh hand-back there, with a bead that check 7 did not skip. Tap Retry now on its card. | The card moves to Answered as "Retried from the phone". LaunchBox shows the bead running. | |
| 14 | Retry now, refused, then past the cap | Let the bead of check 13 hand back again. Hold the project as in check 11, then tap Retry now on the new card. Lift the hold at the Mac. Let the bead hand back a third time: LaunchBox now stops retrying it and a push arrives. Tap Retry now on that card. | While held: the card stays and says "Not done: not now: project is on hold since" and a time in the phone's own time. After the third hand-back: Retry now starts the bead anyway, and the card moves to Answered. | |

## After

- Stop the broker and the relay with Ctrl-C.
- Replace the relay tokens: they crossed the Wi-Fi unencrypted. Run `rm relay/config.json && rm -r relay/data` (the relay makes new tokens when it next starts). Then pair the phone again.
- Put `digestTimes` back to `["13:00", "19:00"]`.
- Close the test session and delete `.phone-test`. Only widen `folders` again after the tokens are replaced.
- Write each result in the table, with the time and anything odd.
