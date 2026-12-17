// The last message of a finished turn: from the session's transcript when exactly one transcript
// in its folder changed when the turn ended, otherwise from the pane text above the input box.
import fs from 'node:fs';
import path from 'node:path';
import { stripAnsi } from './dialog.mjs';

const RULE = /^─+$/;
const TAIL_BYTES = 512 * 1024;

export const slugFor = (cwd) => String(cwd).replace(/[^A-Za-z0-9]/g, '-');

const trimBlank = (lines) => {
  let a = 0, b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b);
};

// The input box is the last pair of ─ rules; it and everything under it (what is typed in the
// box, the status line, the mode line) are dropped. The message starts after the last prompt.
export function lastFromPane(paneText, maxLines = 30) {
  if (typeof paneText !== 'string' || !paneText) return '';
  let lines = stripAnsi(paneText).split(/\r?\n/).map((l) => l.trimEnd());
  const rules = [];
  lines.forEach((l, i) => { if (RULE.test(l.trim())) rules.push(i); });
  if (rules.length >= 2) lines = lines.slice(0, rules[rules.length - 2]);
  let start = 0;
  lines.forEach((l, i) => { if (/^❯ /.test(l)) start = i + 1; });
  lines = trimBlank(lines.slice(start));
  // At the end: the turn's status line (✻ Worked for …) and output blocks under the message
  // (⎿ a hook's or a tool's text, with its deeper-indented continuation lines).
  for (let changed = true; changed && lines.length;) {
    changed = false;
    if (/^\s*✻ /.test(lines.at(-1))) { lines.pop(); lines = trimBlank(lines); changed = true; continue; }
    const k = lines.findLastIndex((l) => /^\s*⎿/.test(l));
    if (k >= 0) {
      const col = lines[k].indexOf('⎿');
      if (lines.slice(k + 1).every((l) => !l.trim() || l.length - l.trimStart().length > col)) {
        lines = trimBlank(lines.slice(0, k)); changed = true;
      }
    }
  }
  // The message mark and the two-space indent Claude Code draws messages with.
  lines = lines.map((l) => l.replace(/^⏺ /, '').replace(/^ {2}/, ''));
  return lines.slice(-maxLines).join('\n');
}

function readTail(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const text = buf.toString('utf8');
    return len < size ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { fs.closeSync(fd); }
}

const textOf = (content) => (Array.isArray(content)
  ? content.filter((p) => p && p.type === 'text' && typeof p.text === 'string').map((p) => p.text).join('\n')
  : '');

// A user entry that starts a turn: typed text, not a tool result.
const isPrompt = (e) => e.type === 'user' && !e.isMeta && (typeof e.message?.content === 'string'
  || (Array.isArray(e.message?.content) && e.message.content.some((p) => p?.type === 'text')));

export function lastFromTranscript({ cwd, changedAtMs, projectsDir, windowMs = 15_000 }) {
  if (!cwd || !projectsDir || !Number.isFinite(changedAtMs)) return null;
  const dir = path.join(projectsDir, slugFor(cwd));
  let files;
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { return null; }
  const fresh = files.filter((f) => {
    try { return Math.abs(fs.statSync(path.join(dir, f)).mtimeMs - changedAtMs) <= windowMs; } catch { return false; }
  });
  if (fresh.length !== 1) return null;

  let entries;
  try {
    entries = readTail(path.join(dir, fresh[0])).split('\n').filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  } catch { return null; }

  // Walk back to the last assistant entry with text, unless a new prompt comes first. One
  // message can be written as several entries with the same id; their text is joined.
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (isPrompt(e)) return null;
    if (e.type !== 'assistant' || !textOf(e.message?.content).trim()) continue;
    const id = e.message?.id;
    const parts = [];
    for (let j = i; j >= 0; j--) {
      const p = entries[j];
      if (p.type !== 'assistant' || (id ? p.message?.id !== id : j !== i)) break;
      const t = textOf(p.message?.content);
      if (t) parts.unshift(t);
    }
    return parts.join('\n').trim();
  }
  return null;
}

export const endsWithQuestion = (text) => typeof text === 'string' && /\?[\s"'”’)\]*_`]*$/.test(text);
