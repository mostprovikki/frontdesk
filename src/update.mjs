// frontdesk update: takes the newest version from the repo's main branch and restarts the service.
// It only ever goes forward: a checkout with changes, another branch or commits of its own is left
// alone, because the person working in it decides what happens to them.
export async function runUpdate({ root, exec, say, installed, restart }) {
  const git = async (...args) => {
    const out = await exec('git', ['-C', root, ...args]);
    if (out.code !== 0) throw new Error(`git ${args[0]}: ${String(out.stderr || out.stdout).trim().split('\n').pop().slice(0, 200) || `exit ${out.code}`}`);
    return out.stdout.trim();
  };
  const stop = (why) => { say(`Not updated: ${why}`); return { ok: false }; };

  const branch = await git('rev-parse', '--abbrev-ref', 'HEAD');
  if (branch !== 'main') return stop(`this checkout is on the branch ${branch}, not on main.`);
  if (await git('status', '--porcelain', '--untracked-files=no')) return stop('some files here were changed. Commit them or put them back first (git status shows them).');
  await git('fetch', '--quiet', 'origin', 'main');
  const news = await git('log', '--format=%s', 'HEAD..FETCH_HEAD');
  if (await git('log', '--format=%h', 'FETCH_HEAD..HEAD')) return stop('this checkout has commits of its own. Pull them together yourself (git pull --rebase).');
  if (!news) { say(`Already the newest version (${await git('log', '-1', '--format=%h, %cs')}).`); return { ok: true, changed: false }; }

  await git('merge', '--ff-only', '--quiet', 'FETCH_HEAD');
  const lines = news.split('\n');
  say(`Updated to ${await git('log', '-1', '--format=%h, %cs')}. New:`);
  for (const l of lines.slice(0, 10)) say(`  - ${l}`);
  if (lines.length > 10) say(`  and ${lines.length - 10} more`);
  if (installed()) { await restart(); say('The service runs the new version.'); }
  return { ok: true, changed: true };
}
