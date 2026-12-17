// Hide secrets in text that leaves the laptop, and cut it to a fixed length. Leans towards
// hiding: a long encoded run is hidden even when it is only a hash.
const H = '[hidden]';
const WORD = /^(?:[a-z]{1,20}|[0-9]{1,8}|[a-z]+[0-9]{1,2}|[a-z]{1,2}[0-9]{1,2}|(?:[A-Z][a-z0-9]*){1,4})$/;
const wordy = (run) => !/[+=]/.test(run) && /[/_-]/.test(run)
  && run.split(/[/_-]+/).filter(Boolean).every((p) => p.length <= 20 && WORD.test(p));

const RULES = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, H],
  [/\bsk-[A-Za-z0-9_-]{20,}/g, H],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}/g, H],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, H],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, H],
  [/\bAKIA[0-9A-Z]{16}\b/g, H],
  [/\b(Bearer\s+)[^\s"']+/gi, `$1${H}`],
  // A value after a secret word and = or :, quoted or not.
  [/(password|passwd|secret|token|api[_-]?key)(\s*[=:]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s"',;]+)/gi,
    (m, word, sep) => {
      const rest = m.slice(word.length + sep.length);
      const q = rest[0] === '"' || rest[0] === "'" ? rest[0] : '';
      return `${word}${sep}${q}${H}${q}`;
    }],
  // A long encoded run, unless it reads as words: a path or a slug whose every part, split at
  // / - _, is a short word (lower case, Capitalised or CamelCase) or a number. A dialog must show
  // such a path so the owner sees what it acts on; a key or a hash has no such shape.
  [/[A-Za-z0-9+/=_-]{40,}/g, (m) => (wordy(m) ? m : H)],
];

export function maskSecrets(text) {
  if (typeof text !== 'string') return '';
  let out = text;
  for (const [re, to] of RULES) out = out.replace(re, to);
  return out;
}

// Keeps the end, where the question usually is.
export function clip(text, max = 1500) {
  if (typeof text !== 'string') return '';
  if (text.length <= max) return text;
  let tail = text.slice(text.length - (max - 1));
  if (/^[\uDC00-\uDFFF]/.test(tail)) tail = tail.slice(1);
  return '…' + tail;
}
