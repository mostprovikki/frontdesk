// Run one local command with an argument list and a time limit. Never through a shell: each
// argument reaches the program as it is, whatever characters it holds.
import { execFile } from 'node:child_process';

export function run(cmd, args = [], { timeoutMs = 10_000, env, input } = {}) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, {
      timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024, shell: false, windowsHide: true,
      ...(env ? { env } : {}),
    }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr });
      if (err.code === 'ENOENT' || err.code === 'EACCES') return resolve({ code: 127, stdout: '', stderr: String(err.message) });
      if (err.killed) return resolve({ code: 124, stdout, stderr: stderr || `timed out after ${timeoutMs} ms` });
      resolve({ code: typeof err.code === 'number' ? err.code : 1, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}
