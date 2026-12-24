// The broker as a launchd service: a LaunchAgent for the logged-in user that starts at login and
// restarts when it dies. Every launchctl call is an argument list, through an injected exec.
// Each action validates, then looks at the live state, then acts: a refusal changes nothing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LAUNCHCTL = '/bin/launchctl';
const SYSTEM_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin']; // the broker runs ioreg
const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG_MAX = 1024 * 1024;
const LOG_KEEP = 256 * 1024;

const labelFor = (profile) => `local.frontdesk.broker.${profile}`;
const agentFile = (agentsDir, label) => path.join(agentsDir, `${label}.plist`);
const defaults = ({ profile = 'personal', agentsDir = path.join(os.homedir(), 'Library', 'LaunchAgents'), uid = process.getuid() }) => {
  const label = labelFor(profile);
  return { profile, label, agentsDir, file: agentFile(agentsDir, label), domain: `gui/${uid}`, target: `gui/${uid}/${label}` };
};

const escapeXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescapeXml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const str = (s) => `<string>${escapeXml(s)}</string>`;

export function plist({ profile = 'personal', label = labelFor(profile), node, bin, logFile, path: servicePath, home }) {
  const env = [['PATH', servicePath], ...(home ? [['FRONTDESK_HOME', home]] : [])];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${str(label)}
  <key>ProgramArguments</key>
  <array>
${[node, bin, 'run'].map((a) => `    ${str(a)}`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${env.map(([k, v]) => `    <key>${k}</key>\n    ${str(v)}`).join('\n')}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  ${str(logFile)}
  <key>StandardErrorPath</key>
  ${str(logFile)}
</dict>
</plist>
`;
}

const isExecutable = (file) => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch { return false; }
};

// herdr as the installing shell finds it: a path must be absolute, a bare name is searched in
// that shell's PATH (a LaunchAgent starts with a short one that does not hold herdr's folder).
function resolveHerdr(herdrBin, envPath) {
  const candidates = herdrBin.includes('/')
    ? [herdrBin]
    : envPath.split(':').filter((d) => path.isAbsolute(d)).map((d) => path.join(d, herdrBin));
  const found = candidates.find((f) => path.isAbsolute(f) && isExecutable(f));
  if (!found) throw new Error(`service: herdr is not found (${herdrBin}): set herdrBin in the profile's config to its absolute path`);
  return found;
}

// In a git worktree, .git is a file that points at the repo. A worktree can be deleted, so a
// service never names one.
const inWorktree = (root) => {
  try { return fs.statSync(path.join(root, '.git')).isFile(); } catch { return false; }
};

async function launchctl(exec, args) {
  const out = await exec(LAUNCHCTL, args);
  if (out.code === 127) throw new Error(`service: cannot run ${LAUNCHCTL}`);
  return out;
}

const said = (out) => String(out.stderr || out.stdout || `exit ${out.code}`).trim().slice(0, 300);
const print = (exec, target) => launchctl(exec, ['print', target]);
const isLoaded = async (exec, target) => (await print(exec, target)).code === 0;

async function bootout(exec, target) {
  const out = await launchctl(exec, ['bootout', target]);
  if (out.code !== 0 && await isLoaded(exec, target)) throw new Error(`service: the running one did not stop: ${said(out)}`);
}

export async function install({
  exec, node = process.execPath, root = REPO, bin = path.join(root, 'bin', 'frontdesk.mjs'), herdrBin = 'herdr',
  envPath = process.env.PATH || '', logFile, home, isWorktree = inWorktree,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), ...where
}) {
  const { profile, label, agentsDir, file, domain, target } = defaults(where);
  if (isWorktree(root)) throw new Error(`service: ${root} is a worktree, which can be deleted: install from the main checkout`);
  const herdr = resolveHerdr(herdrBin, envPath);
  const servicePath = [...new Set([path.dirname(herdr), ...SYSTEM_PATH])].join(':');
  const text = plist({ profile, label, node, bin, logFile, home, path: servicePath });

  if (await isLoaded(exec, target)) await bootout(exec, target);
  fs.mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 });
  fs.mkdirSync(agentsDir, { recursive: true });
  fs.writeFileSync(`${file}.tmp`, text, { mode: 0o644 });
  fs.renameSync(`${file}.tmp`, file);
  // Just after a bootout, launchd may still be taking the old one down and refuse.
  let out;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await sleep(1000);
    out = await launchctl(exec, ['bootstrap', domain, file]);
    if (out.code === 0) return { label, file, herdr, logFile };
  }
  throw new Error(`service: ${file} is written, but launchctl did not start it: ${said(out)}`);
}

export async function uninstall({ exec, ...where }) {
  const { file, target } = defaults(where);
  const loaded = await isLoaded(exec, target);
  if (loaded) await bootout(exec, target);
  const there = fs.existsSync(file);
  fs.rmSync(file, { force: true });
  return { removed: there || loaded };
}

export async function status({ exec, ...where }) {
  const { file, target } = defaults(where);
  if (!fs.existsSync(file)) return { state: 'not installed' };
  const named = fs.readFileSync(file, 'utf8').match(/<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/);
  const node = named ? unescapeXml(named[1]) : null;
  const out = await print(exec, target);
  // The service's own state is one tab deep; its parts have states of their own, deeper.
  const running = out.code === 0 && /^\tstate = running$/m.test(out.stdout);
  return { state: running ? 'running' : 'stopped', node, nodeGone: !node || !fs.existsSync(node) };
}

// Cuts a log over `max` bytes to the whole lines in its last `keep` bytes. In place: launchd
// holds the file open, so a new file under the same name would get nothing.
export function cutLog(file, { max = LOG_MAX, keep = LOG_KEEP } = {}) {
  let size;
  try { size = fs.statSync(file).size; } catch { return; }
  if (size <= max) return;
  const last = Buffer.alloc(Math.min(keep, size));
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, last, 0, last.length, size - last.length); } finally { fs.closeSync(fd); }
  fs.writeFileSync(file, last.subarray(last.indexOf(0x0a) + 1));
}
