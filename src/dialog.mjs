// Reads a Claude Code permission dialog out of pane text. Only the tested shape gets a reading:
// a rule of ─ on top, a heading, a line "Do you want to ...?", and numbered options whose first
// is "1. Yes". Anything else is null, and the item stays view-only.
//
// The block is what the owner sees and what the hash covers: from the heading to the last
// option, with colour codes, the selection mark, trailing and repeated spaces and empty lines
// removed. The key hint line and everything above the rule are outside it.
import crypto from 'node:crypto';

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
const QUESTION = /^\s*Do you want to .+\?\s*$/;
const OPTION = /^(\s*)(?:❯\s*)?(\d)\.\s+(.*)$/;
const RULE = /^─+$/;

export const stripAnsi = (text) => String(text).replace(ANSI, '');

const normal = (line) => line.replace(/❯/g, '').replace(/\s+/g, ' ').trimEnd();
const indentOf = (line) => line.length - line.trimStart().length;

export function parseDialog(paneText) {
  if (typeof paneText !== 'string' || !paneText) return null;
  const lines = stripAnsi(paneText).split(/\r?\n/);

  let q = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (QUESTION.test(lines[i])) { q = i; break; }
  if (q < 0) return null;

  // Options: numbered lines right under the question; a deeper-indented line continues one.
  const options = [];
  let last = -1, digitCol = 0;
  for (let i = q + 1; i < lines.length; i++) {
    const line = lines[i];
    const m = OPTION.exec(line);
    if (m) {
      const n = Number(m[2]);
      if (n !== options.length + 1) break;
      options.push({ n, label: m[3].trim() });
      digitCol = line.indexOf(m[2], m[1].length);
      last = i;
      continue;
    }
    if (!line.trim()) { if (options.length) break; continue; }
    if (options.length && indentOf(line) > digitCol) {
      options[options.length - 1].label += ' ' + line.trim();
      last = i;
      continue;
    }
    break;
  }
  if (!options.length || options[0].label !== 'Yes') return null;

  // The top edge: the nearest ─ rule above the question that starts at column 0. Content lines
  // are indented, so a ─ line inside a command cannot pass for the edge. No rule: the top is cut off.
  let top = -1;
  for (let i = q - 1; i >= 0; i--) if (RULE.test(lines[i].trimEnd())) { top = i; break; }
  if (top < 0) return null;

  const body = lines.slice(top + 1, last + 1).map(normal).filter((l) => l.trim());
  if (!body.length) return null;
  const block = body.join('\n');
  return {
    heading: body[0].trim(),
    question: lines[q].trim(),
    options,
    block,
    hash: crypto.createHash('sha256').update(block).digest('hex'),
  };
}
