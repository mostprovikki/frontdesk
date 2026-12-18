#!/usr/bin/env node
// Breaks each guard on purpose, one at a time, and runs the tests. Every break must turn at
// least one test red; a break that survives means a guard has no test. Each source file is put
// back byte for byte after its run, and checked.
//
//   node scripts/mutants.mjs
//
// Exits 1 if a break survives, cannot be applied, or a file is not restored.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const MUTANTS = [
  { name: 'actions: the dialog hash is not compared', file: 'src/actions.mjs',
    find: 'if (!read || read.hash !== item.hash)', to: 'if (!read)' },
  { name: 'actions: the session status is not checked', file: 'src/actions.mjs',
    find: "if (agent.status !== 'blocked')", to: 'if (false)' },
  { name: 'actions: the profile is not checked on a reply', file: 'src/actions.mjs',
    find: "if (!agent) return res(false, 404, 'no such session');\n    if (!inProfile(cfg, agent.cwd))",
    to: "if (!agent) return res(false, 404, 'no such session');\n    if (false)" },
  { name: 'actions: the change counter is not compared', file: 'src/actions.mjs',
    find: 'if (agent.seq !== item.seq)', to: 'if (false)' },
  { name: 'items: the code is not checked', file: 'src/items.mjs',
    find: 'if (!sameCode(code, item.code))', to: 'if (false)' },
  { name: 'items: a closed item is accepted again', file: 'src/items.mjs',
    find: "if (item.state !== 'open') return { ok: false, status: 409", to: "if (false) return { ok: false, status: 409" },
  { name: 'watch-herdr: an agent outside the profile is kept', file: 'src/watch-herdr.mjs',
    find: 'a && a.id && inProfile(cfg, a.cwd)', to: 'a && a.id' },
  { name: 'watch-launchbox: a hand-back inside a waiting row is not read (w47)', file: 'src/watch-launchbox.mjs',
    find: 'for (const w of inbox?.waiting || []) {\n    const h = w?.handedBack;', to: 'for (const w of []) {\n    const h = w?.handedBack;' },
  { name: 'watch-launchbox: an unknown cap reads as uncapped', file: 'src/watch-launchbox.mjs',
    find: "capped: typeof r.capped === 'boolean' ? r.capped : null", to: 'capped: !!r.capped' },
  { name: 'policy: an uncapped hand-back is pushed (D13)', file: 'src/policy.mjs',
    find: "item.source?.capped === false) return 'page';", to: "item.source?.capped === false) return 'push';" },
  { name: 'policy: a capped hand-back is kept off the push (D13)', file: 'src/policy.mjs',
    find: "item.source?.capped === false) return 'page';", to: "item.source?.capped !== null) return 'page';" },
];

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
let bad = 0;

for (const m of MUTANTS) {
  const file = path.join(ROOT, m.file);
  const original = fs.readFileSync(file);
  const text = original.toString('utf8');
  const count = text.split(m.find).length - 1;
  if (count !== 1) {
    console.log(`CANNOT  ${m.name} (the text to break occurs ${count} times in ${m.file})`);
    bad++;
    continue;
  }
  let red = false;
  try {
    fs.writeFileSync(file, text.replace(m.find, m.to));
    const out = spawnSync('npm', ['test'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    red = out.status !== 0;
  } finally {
    fs.writeFileSync(file, original);
  }
  if (sha(fs.readFileSync(file)) !== sha(original)) {
    console.log(`BROKEN  ${m.file} was not restored`);
    process.exit(1);
  }
  console.log(`${red ? 'RED     ' : 'SURVIVED'} ${m.name}`);
  if (!red) bad++;
}

console.log(bad ? `${bad} break(s) not caught` : `all ${MUTANTS.length} breaks caught, sources restored`);
process.exit(bad ? 1 : 0);
