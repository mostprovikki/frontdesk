// The profile's config: where its files live, which folders belong to it, and how to reach
// herdr, LaunchBox and the relay. One config file per profile, readable by the owner only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULTS = {
  folders: [],
  herdrBin: 'herdr',
  relay: { url: 'http://127.0.0.1:43000', brokerToken: '' },
  publicUrl: '',
  bark: { server: 'https://api.day.app', deviceKey: '', encrypt: { key: '', iv: '' } },
  launchbox: { url: 'http://127.0.0.1:43400', tokenFile: '~/.launchbox/token' },
  projectsDir: '~/.claude/projects',
};

export const expandHome = (p) => {
  if (typeof p !== 'string') return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
};

export function ensurePrivate(file) {
  fs.chmodSync(file, 0o600);
}

// The profile's folder, without reading its config (which may not parse).
export function profileDir({ home = process.env.FRONTDESK_HOME || path.join(os.homedir(), '.frontdesk'), profile = 'personal' } = {}) {
  if (!/^[A-Za-z0-9_-]+$/.test(profile)) throw new Error(`config: bad profile name ${JSON.stringify(profile)}`);
  return path.join(expandHome(home), profile);
}

export function loadConfig({ home, profile = 'personal' } = {}) {
  const dir = profileDir({ home, profile });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'config.json');
  if (!fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(DEFAULTS, null, 2) + '\n', { mode: 0o600 });
  ensurePrivate(file);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  return {
    profile,
    dir,
    file,
    folders: (Array.isArray(raw.folders) ? raw.folders : []).filter((f) => typeof f === 'string' && f).map(expandHome),
    herdrBin: expandHome(raw.herdrBin || DEFAULTS.herdrBin),
    relay: { ...DEFAULTS.relay, ...raw.relay },
    publicUrl: raw.publicUrl || '',
    bark: { ...DEFAULTS.bark, ...raw.bark },
    // false: this Mac has no LaunchBox, and nothing asks for it.
    launchbox: raw.launchbox === false ? null : {
      url: raw.launchbox?.url || DEFAULTS.launchbox.url,
      tokenFile: expandHome(raw.launchbox?.tokenFile || DEFAULTS.launchbox.tokenFile),
    },
    projectsDir: expandHome(raw.projectsDir || DEFAULTS.projectsDir),
    policyFile: path.join(dir, 'policy.json'),
    itemsFile: path.join(dir, 'items.json'),
    auditFile: path.join(dir, 'audit.log'),
    spoolDir: path.join(dir, 'spool'),
  };
}

const real = (p) => {
  try { return fs.realpathSync.native(p).toLowerCase(); } catch { return null; }
};

// True only when `dir` exists and lies inside one of the profile's folders, after both sides
// are resolved through symlinks. The comparison ignores letter case and stops at a separator,
// so /a/proj2 is not inside /a/proj.
export function inProfile(cfg, dir) {
  if (typeof dir !== 'string' || !dir) return false;
  const target = real(dir);
  if (!target) return false;
  for (const folder of cfg.folders || []) {
    const root = real(folder);
    if (!root) continue;
    if (target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep)) return true;
  }
  return false;
}
