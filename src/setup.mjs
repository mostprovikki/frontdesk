// frontdesk setup: what a new person runs once. It says what they are letting in, checks what is
// missing, asks for four things, writes the profile's config, sends one push, pairs the phone and
// starts the service. Run again to change an answer: Enter keeps what is there.
// The invite, its token and the Bark key are typed hidden and never printed.
import fs from 'node:fs';
import path from 'node:path';

const INVITE = 'fd1_';
const BARK = 'https://api.day.app';
const TOKEN = /^[A-Za-z0-9_-]{16,200}$/;
const origin = (v) => {
  try { const u = new URL(v); return u.protocol === 'https:' && u.origin === v ? v : null; } catch { return null; }
};

// The invite: one line that whoever runs the relay makes for one person (frontdesk invite). It holds
// the relay's address and token and the address of the page, so it is a secret.
const badInvite = () => new Error('That is not a whole invite. Copy the full line again; it starts with fd1_');
const checked = (v) => {
  const relay = origin(v?.relay), page = origin(v?.page), token = typeof v?.token === 'string' && TOKEN.test(v.token) ? v.token : null;
  if (!relay || !page || !token) throw badInvite();
  return { relay, page, token };
};
export const makeInvite = (v) => INVITE + Buffer.from(JSON.stringify(checked(v))).toString('base64url');
export function readInvite(text) {
  const line = String(text).replace(/\s+/g, '');
  if (!line.startsWith(INVITE)) throw badInvite();
  let v;
  try { v = JSON.parse(Buffer.from(line.slice(INVITE.length), 'base64url').toString('utf8')); } catch { throw badInvite(); }
  return checked(v);
}

// The Bark app copies an address: https://api.day.app/<key>/ and sometimes a title and a body.
export function readBarkKey(text) {
  const s = String(text).trim();
  const key = s.startsWith(`${BARK}/`) ? s.slice(BARK.length + 1).split(/[/?#]/)[0] : s;
  if (!/^[A-Za-z0-9]{10,64}$/.test(key)) throw new Error(`That is not the address from Bark. It looks like ${BARK}/ and then letters and digits.`);
  return key;
}

// Only sessions inside these folders are seen, so "everything" is not an answer.
export function readFolders(text, home) {
  const list = String(text).split(',').map((f) => f.trim()).filter(Boolean);
  if (!list.length) throw new Error('Name at least one folder, for example ~/code');
  return list.map((f) => {
    const full = path.resolve(home, f === '~' ? home : f.startsWith('~/') ? path.join(home, f.slice(2)) : f);
    if (`${home}/`.startsWith(full === '/' ? '/' : `${full}/`)) throw new Error(`${f} is everything you have. Name the folder that holds your projects, for example ~/code`);
    if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) throw new Error(`There is no folder ${f}. Make it first, or name another one.`);
    return full.startsWith(`${home}/`) ? `~/${path.relative(home, full)}` : full;
  });
}

// find(name): true when the command is there.
export async function missingTools({ platform = process.platform, node = process.versions.node, find }) {
  const out = [];
  if (platform !== 'darwin') out.push({ name: 'macOS', get: 'Frontdesk runs on a Mac only.' });
  if (Number(node.split('.')[0]) < 22) out.push({ name: 'Node 22 or newer', get: 'brew install node' });
  if (!await find('herdr')) out.push({ name: 'herdr', get: 'brew install herdr' });
  if (!await find('claude')) out.push({ name: 'Claude Code', get: 'See https://claude.com/claude-code, then run claude once and log in' });
  if (!await find('git')) out.push({ name: 'git', get: 'xcode-select --install' });
  return out;
}

const WARNING = [
  'Before you start, what Frontdesk does:',
  '',
  '  - It reads your herdr sessions in the folders you name, and sends their questions to your phone.',
  '  - A tap on Allow on the phone runs that command on this Mac, as you. A reply you type there is',
  '    typed into the session. Whoever holds your unlocked phone can do the same.',
  '  - Everything between the Mac and the phone is sealed: the relay in between cannot read it, but',
  '    whoever runs it can see when you are active, and can switch it off.',
  '  - Your host, who gave you the invite, also puts up the phone page and the code of Frontdesk. The page',
  '    opens your messages and sends your answers, and each update runs that code on this Mac. So use the',
  '    invite only of someone you would let work on this Mac.',
  '  - It runs in the background from every login, until you take it off: frontdesk service uninstall',
  '',
];

const save = (file, config) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
};

// ask(question, { hidden }) gives the typed line. push(bark) sends one. pair() gives { ok }.
export async function runSetup({ home, file, say, ask, missing, launchboxThere, isPaired, cutOff = async () => {}, push, pair, service }) {
  const stop = (...lines) => { for (const l of lines) say(l); return { ok: false }; };
  for (const l of WARNING) say(l);

  const gone = await missing();
  if (gone.length) return stop('This Mac still needs:', ...gone.map((m) => `  ${m.name}: ${m.get}`), 'Then run this again. Nothing was changed.');
  if ((await ask('Type yes to go on:')).trim().toLowerCase() !== 'yes') return stop('Stopped. Nothing was changed.');

  let old = {};
  try { old = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') return stop(`${file} cannot be read: ${e.message}`); }
  // Asks until the answer can be used. An empty answer keeps what is there, when something is.
  const until = async (question, has, read, options) => {
    for (;;) {
      const line = await ask(has ? `${question} (Enter keeps the present one)` : question, options);
      if (has && !line.trim()) return null;
      try { return read(line); } catch (e) { say(`  ${e.message}`); }
    }
  };

  const invite = await until('1/4  Paste your invite (hidden):', !!(old.relay?.brokerToken && old.publicUrl), readInvite, { hidden: true });
  const folders = await until(`2/4  Which folders hold your projects? Commas between them${old.folders?.length ? ` [${old.folders.join(', ')}]` : ', for example ~/code'}:`, !!old.folders?.length, (l) => readFolders(l, home));
  const key = await until('3/4  Paste the address from the Bark app (hidden):', !!old.bark?.deviceKey, readBarkKey, { hidden: true });

  // The phone's pairing is with a box of one relay, and its keys are in the page of one address. An
  // invite for another one needs a new pairing, so the old one ends here, before anything can stop.
  const moved = !!(invite && old.relay?.url && (old.relay.url.replace(/\/+$/, '') !== invite.relay || String(old.publicUrl || '').replace(/\/+$/, '') !== invite.page));
  if (moved) await cutOff();
  const config = { ...old };
  if (invite) { config.relay = { ...old.relay, url: invite.relay, brokerToken: invite.token }; config.publicUrl = invite.page; }
  if (folders) config.folders = folders;
  // A new key is one for the public Bark server, and no longer goes with an earlier encryption key.
  if (key) config.bark = { server: BARK, deviceKey: key, encrypt: { key: '', iv: '' } };
  if (launchboxThere()) { if (config.launchbox === false) delete config.launchbox; } else config.launchbox = false;
  save(file, config);
  say(config.launchbox === false ? 'LaunchBox is not on this Mac, so it is switched off. Install it later and run setup again.' : 'LaunchBox is on this Mac, so Frontdesk watches it too.');

  say('Sending one push to your phone. It says only "Test".');
  let sent;
  try { sent = await push(config.bark); } catch (e) { sent = { ok: false, status: e.message }; }
  if (!sent.ok) return stop(`Bark did not take the push (${sent.status}). Copy the address from the Bark app again, then run setup again.`);
  if (!/^y/i.test((await ask('4/4  Did the push arrive? y/N')).trim())) {
    return stop('Then on the phone: Settings, Notifications, Bark, Allow Notifications. Open Bark once, then run setup again. Your answers are kept.');
  }

  if (await isPaired()) say('The phone is paired already. If it says that it is not, or for another phone: node bin/frontdesk.mjs pair --reset');
  else {
    say('');
    say('Now the phone page:');
    say(`  1. Open ${config.publicUrl} in Safari on the phone.`);
    say('  2. Tap Share, then Add to Home Screen, then Add.');
    say('  3. Open Frontdesk from its new icon. It asks for a code of 8 digits.');
    await ask('Press Enter when it asks for the code.');
    if (!(await pair())?.ok) return stop('Not paired, so nothing was started. Run setup again; your answers are kept.');
  }
  await service();
  say('');
  say('Done. Open a Claude Code session in herdr, in one of your folders: it shows on the phone within a few seconds.');
  return { ok: true };
}
