// A hidden key that an API repeated in its error message ("Invalid key abc…"), hidden there too before an AI helper
// reads the error (http-config-keys.ts). An API may repeat it whole, only a part (one cookie, the password without
// its user), or written another way (encoded once or twice, as \u002B or &#43;, or decoded from Basic), and Cubex
// keeps the first 400 characters of an error, so one can be cut at the end.
import type { HiddenKey } from './http-config-keys';

// Shorter than this, a text is too common to look for in an error message.
const MIN_ECHO = 6;
// A run of letters and digits this long is looked for by itself: what is around it may be written any way.
const MIN_RUN = 8;
// Above this, a text is looked for as it is and by its runs, not in every other writing (a pattern that long fails).
const MAX_WRITTEN = 500;
// Longest start of a key looked for at the end of an error.
const MAX_CUT = 4_000;
const NAMED: Record<string, string> = { '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": 'apos' };

// "user:password" from a Basic sign-in's base64, or null.
function signInOf(text: string): string | null {
  if (!/^[A-Za-z0-9+/_-]{4,}={0,2}$/.test(text)) return null;
  const pair = Buffer.from(text, 'base64').toString('utf8');
  return pair.includes(':') && !/[\p{Cc}\uFFFD]/u.test(pair) ? pair : null;
}

const encoded = (text: string): string => { try { return encodeURIComponent(text); } catch { return text; } };

// The texts to look for: the key, the parts it is made of, and their runs.
function textsOf({ plain, raw, pair }: HiddenKey): string[] {
  const signIn = signInOf(plain);
  const whole = [plain, ...Object.values(raw), ...(signIn ? [signIn] : [])].map(t => t.trim());
  const parts = whole.flatMap(t => t.split(/\{\{[^{}]*\}\}|[\s;=:,&"']+/));
  const runs = whole.flatMap(t => t.split(/\{\{[^{}]*\}\}|[^A-Za-z0-9]+/)).filter(t => t.length >= MIN_RUN);
  const inBase64 = pair ? [Buffer.from(plain, 'utf8').toString('base64')] : [];
  return [...new Set([...whole, ...parts, ...runs, ...inBase64])].filter(t => t.length >= MIN_ECHO);
}

// text in any writing, as a pattern: a letter or digit is itself, anything else may be escaped or encoded.
export function anyWriting(text: string): RegExp {
  const literal = (c: string) => c.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
  return new RegExp([...text].map(c => {
    if (/[A-Za-z0-9]/.test(c)) return c;
    const code = c.codePointAt(0)!;
    const bytes = [...Buffer.from(c, 'utf8')].map(b => `%(?:25)*${b.toString(16).padStart(2, '0')}`).join('');
    // Encoded first: in "%252" (a key's "%2"), the "%" is all of "%25".
    const ways = [bytes, `\\\\*${literal(c)}`,
      `\\\\+u${code.toString(16).padStart(4, '0')}`, `&(?:amp;)*#(?:x0*${code.toString(16)}|0*${code});`,
      ...(NAMED[c] ? [`&(?:amp;)*${NAMED[c]};`] : []), ...(c === ' ' ? ['\\+'] : c === '+' ? [' '] : [])];
    return `(?:${ways.join('|')})`;
  }).join(''), 'gi');
}

// keys by what each reads as in the text: its stand-in, or a saved key's {{name}}.
export function hideEchoes(text: string, keys: Map<string, HiddenKey>): string {
  const all = [...keys].flatMap(([name, key]) => textsOf(key).map(look => ({ name, look })))
    .sort((a, b) => b.look.length - a.look.length);
  let out = text;
  for (const { name, look } of all) {
    if (look.length > MAX_WRITTEN) out = out.split(look).join(name);
    else out = out.replace(anyWriting(look), () => name);
  }
  // Cut off at the end: the longest start of a key that the text ends with, before any closing marks and a note of
  // Cubex's own in brackets.
  const [after] = /["'\])}\s.*\u2026]*(?: \([^()]*\))?["'\])}\s.*\u2026]*$/.exec(out.slice(-300)) ?? [''];
  const end = out.slice(0, out.length - after.length);
  let cut = 0, by = '';
  for (const { name, look } of all.flatMap(k => [k, { ...k, look: encoded(k.look) }])) {
    for (let n = Math.min(look.length - 1, end.length, MAX_CUT); n >= MIN_ECHO && n > cut; n--) {
      if (end.endsWith(look.slice(0, n))) { cut = n; by = name; }
    }
  }
  return cut ? end.slice(0, -cut) + by + after : out;
}
