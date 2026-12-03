// A kind of business as typed, made ready for Google Maps' category check (pure): the check takes any capitals but
// refuses plurals ("plumbers", "restaurants": treg, 2026-12-03), so the words are tried as typed, then with the
// last word singular ("hair salons" → "hair salon", "bakeries" → "bakery", "churches" → "church").
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();

function singulars(word: string): string[] {
  const w = word.toLowerCase();
  const out: string[] = [];
  if (w.length > 4 && w.endsWith('ies')) out.push(`${word.slice(0, -3)}y`);
  if (w.length > 4 && /(ss|sh|ch|x|z)es$/.test(w)) out.push(word.slice(0, -2));
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) out.push(word.slice(0, -1));
  return out;
}

// The words, then each singular form of their last word, once each.
export function categoryCandidates(words: string): string[] {
  const typed = clean(words);
  if (!typed) return [];
  const parts = typed.split(' ');
  const last = parts.pop()!;
  const head = parts.length ? `${parts.join(' ')} ` : '';
  return [...new Set([typed, ...singulars(last).map(s => `${head}${s}`)])];
}

// A Search's categories: up to `max`, split at commas, tidied.
export const categoriesOf = (search: string): string[] =>
  search.split(',').map(clean).filter(Boolean);
