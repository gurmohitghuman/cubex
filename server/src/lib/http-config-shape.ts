// Shape coercion + parsing helpers shared between /http/generate-config and
// /http/troubleshoot-config. Both endpoints ask the model for a JSON config
// matching the HTTPAPIConfig shape; both have to defensively coerce the
// response (models add markdown fences, drop fields, mistype types).
//
// Lives in lib/ so each route file stays under the 200-line cap.
import { HTTP_RETRY_DEFAULT } from './constants-http-retry';

export function hostFromUrl(raw: string): string | null {
  try {
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    return new URL(candidate).hostname.replace(/^www\./, '').toLowerCase();
  } catch { return null; }
}

// An answer the routes can use: a request, or the model's own { "error": "…" }.
function isAnswer(found: unknown): boolean {
  if (!found || typeof found !== 'object') return false;
  const { endpointUrl, error } = found as Record<string, unknown>;
  return typeof endpointUrl === 'string' || typeof error === 'string';
}

// Where the object that opens at start closes (a brace inside a string isn't one), or -1.
function closeOf(text: string, start: number): number {
  let depth = 0, inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) { if (c === '\\') i++; else if (c === '"') inString = false; continue; }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  return -1;
}

// The last whole answer in a longer reply. Some providers send the model's thinking along in the same text, with the
// answer after it; a draft in the thinking comes before, so the last one counts. Read from the end, a bounded part.
const MAX_TAIL = 60_000, MAX_STARTS = 400;
function lastAnswer(reply: string): unknown {
  const text = reply.slice(-MAX_TAIL);
  for (const m of [...text.matchAll(/\{\s*"/g)].slice(-MAX_STARTS).reverse()) {
    const end = closeOf(text, m.index);
    if (end < 0) continue;
    try {
      const found: unknown = JSON.parse(text.slice(m.index, end + 1));
      if (isAnswer(found)) return found;
    } catch { /* not JSON: thinking, or a part of it */ }
  }
  return null;
}

// cut: the model ran out of room, so only a reply that is all answer counts: what is whole in it may be a draft.
export function safeParseJSON(raw: string, cut = false): unknown {
  // Some models still wrap JSON in ```json fences despite "no markdown" in the
  // system prompt. Strip them defensively before parsing.
  const stripped = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(stripped); } catch { return cut ? null : lastAnswer(raw); }
}

// Coerce the model's output into the HTTPAPIConfig shape the modal expects.
// Returns null if the shape is fundamentally wrong (no URL, etc.).
export function toModalConfig(parsed: unknown): any | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const p = parsed as Record<string, any>;
  if (typeof p.endpointUrl !== 'string' || !p.endpointUrl) return null;
  const method = ['GET', 'POST', 'PUT', 'DELETE'].includes(p.method) ? p.method : 'GET';
  const safeArr = (v: unknown): any[] => Array.isArray(v) ? v : [];
  return {
    method,
    endpointUrl: p.endpointUrl,
    queryParams: safeArr(p.queryParams)
      .filter(x => x && typeof x.key === 'string' && typeof x.value === 'string')
      .map(x => ({ key: x.key, value: x.value })),
    headers: safeArr(p.headers)
      .filter(x => x && typeof x.key === 'string' && typeof x.value === 'string')
      .map(x => ({ key: x.key, value: x.value })),
    body: typeof p.body === 'string' ? p.body : '',
    responseMapping: safeArr(p.responseMapping)
      .filter(x => x && typeof x.jsonPath === 'string' && typeof x.columnName === 'string')
      .map(x => ({ jsonPath: x.jsonPath, columnName: x.columnName })),
    previewSize: 5,
    concurrency: 5,
    retries: HTTP_RETRY_DEFAULT,
    retryPost: false,
    skipEmpty: false,
    connectionName: typeof p.connectionName === 'string' ? p.connectionName : undefined,
  };
}
