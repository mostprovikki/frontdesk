# One relay and one page for several people

Owner's choice, 2026-12-29: one shared relay and page, invites only, self-hosting stays possible with the same code,
and the first colleague joins by invite. It replaces `deploy/guest.sh` (a relay for each person), which never ran.

## Terms

- **Box**: one person's mailbox in the relay: a snapshot, an answer queue, a broker token, a phone token, a pairing.
- **Host**: the person whose relay it is. Their box is the one in `config.json` and `relay.json`, as before.
- **Guest**: a person the host invited.

## The relay

1. Everything that was one closure's state becomes a box. A request reaches a box by its token and by nothing else:
   the broker token for `/b/*`, the phone token for `/api/*`. No route takes a box name from a guest or a phone.
2. The host's two files keep their shape and place. So the present pairing goes on, and the relay of before can run
   again on the same data.
3. Guests live in `people.json` beside the data file: `{ name: { brokerHash, addedAt } }`. Only the SHA-256 of a
   guest's broker token is kept. Each guest's data is `people/<name>.json`, the shape of `relay.json`.
4. The host's broker token alone opens three routes: `GET /b/people` (name, added, last report),
   `POST /b/people { name, again }` (gives the token once) and `POST /b/people/remove { name }`. A guest gets 403.
   A name is `[a-z][a-z0-9]{0,19}`. At most `peopleMax` guests, 50 unless the config says otherwise.
5. `again` gives a guest a new broker token; the old one stops at once and their pairing stays.
6. Removing a guest ends their tokens and any request of theirs that waits, then their files, then the name on the
   list. If the disk refuses, they are out all the same, and the name stays until the removal is done.

## Pairing

The code has 8 digits: 2 for the pairing under way, chosen at random among those no other pairing uses, then the 6
secret ones. A wrong guess counts against that one pairing only. The two digits name no person and are free again
when the code is used, cancelled or over. The page takes 6 or 8 digits, so it also works with a relay of before.
The six letters stay the defence; the code never was.

## Limits

- A request with a good phone token counts against its box, not its address: people in one office share an address.
- A guest's broker counts against its own box. The host's broker is not limited, as before.
- Anything else counts against the address, as before.

## Versions

The host uploads one page for everybody, while each Mac updates on its own. The snapshot carries `shape`, a whole
number; none means 1. The page knows the lowest shape it can show. For a lower one it says: update Frontdesk on the
Mac, with `frontdesk update`. The number goes up only when an old report can no longer be shown.

## Commands (host's Mac)

`frontdesk invite <name>` makes the box and writes the invite to `~/.frontdesk/invites/<name>.txt` (mode 600). It
prints the path, never the invite. `--again` makes a new one, `--remove` ends it, `frontdesk invite` alone lists.

## What the guide must say

- The relay cannot read anything. The host can see when a person is connected and how large messages are.
- **The page can.** Whoever controls the page's host could change its code to read messages or to answer for a
  person. Use a page only from someone you would let type into your sessions. Otherwise host both yourself.

- Each update runs code from the host's repo on the guest's Mac, so nobody but the host may push to it. The repo is public (owner, 2026-12-30): a guest needs no access.

## Release order

1. The page: it takes 6 and 8 digits, so it works with both relays.
2. The relay. With the old page and the new relay nobody could pair; a pairing that exists goes on.

## Not here

Open sign-up, more than one phone for a person, a push server for guests (they use the public Bark server).
