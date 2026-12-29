// frontdesk invite: the host adds a person to the relay, lists them, or removes one. It asks the
// relay with the host's own broker token; nothing is done on the server by hand.
//   invite                    who is there
//   invite <name>             a box for one more person, and their invite in a file
//   invite <name> --again     a new invite; the old one stops, the pairing stays
//   invite --remove <name>    out at once, with their data
// The invite holds a token, so it goes to a file for the host alone and is never printed.
import fs from 'node:fs';
import path from 'node:path';
import { makeInvite } from './setup.mjs';

const NAME = /^[a-z][a-z0-9]{0,19}$/;
export const USAGE = 'usage: frontdesk invite [<name> [--again] | --remove <name>]   (a name is one short word, a to z and 0 to 9)';

export function readArgs(args) {
  const flags = args.filter((a) => a.startsWith('-')), names = args.filter((a) => !a.startsWith('-'));
  if (!args.length) return { do: 'list' };
  if (names.length !== 1 || !NAME.test(names[0]) || flags.length > 1 || (flags[0] && !['--again', '--remove'].includes(flags[0]))) return null;
  return { do: flags[0] === '--remove' ? 'remove' : 'add', name: names[0], again: flags[0] === '--again' };
}

const day = (ms) => new Date(ms).toLocaleDateString();

// dir: the folder of the invites. Gives { ok }.
export async function inviteCommand({ args, relay, relayUrl, page, dir, say }) {
  const what = readArgs(args);
  if (!what) { say(USAGE); return { ok: false }; }
  const file = path.join(dir, `${what.name}.txt`);
  try {
    if (what.do === 'list') {
      const people = await relay.people();
      if (!people.length) say('Nobody else uses this relay. Add someone with: frontdesk invite <name>');
      for (const p of people) say(`${p.name.padEnd(20)}  added ${day(p.addedAt)}  ${p.lastReport ? `last report ${new Date(p.lastReport).toLocaleString()}` : 'no report yet'}`);
      return { ok: true };
    }
    if (what.do === 'remove') {
      await relay.removePerson(what.name);
      fs.rmSync(file, { force: true });
      say(`${what.name} is out: their Mac and phone are cut off, and their data and invite are gone.`);
      return { ok: true };
    }
    const invite = (token) => makeInvite({ relay: relayUrl.replace(/\/+$/, ''), page: page.replace(/\/+$/, ''), token });
    // Before the relay makes a box: an address that no invite can carry would leave one behind.
    try { invite('x'.repeat(32)); } catch { say('An invite needs relay.url and publicUrl in the config, both https and a host name only.'); return { ok: false }; }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const token = await relay.invite(what.name, what.again);
    fs.writeFileSync(`${file}.tmp`, `${invite(token)}\n`, { mode: 0o600 });
    fs.renameSync(`${file}.tmp`, file);
    say(`The invite for ${what.name} is in ${file}`);
    say('It is a secret: send it to them alone, in a private message. They also need access to the code, and the setup guide.');
    say('Delete the file once they have it.');
    return { ok: true };
  } catch (e) {
    if (e.status === 409 && !what.again && /there already/.test(e.message)) say(`${what.name} is there already. For a new invite: frontdesk invite ${what.name} --again`);
    else if (e.status === 403) say('Only the host of this relay can do that.');
    else say(e.message);
    return { ok: false };
  }
}
