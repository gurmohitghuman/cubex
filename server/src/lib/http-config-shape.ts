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

// The answer in a longer reply: some providers send the model's thinking along in the same text, with the answer after
// it. The last whole request counts, since a draft in the thinking comes before it, unless another one is begun after
// it: then that is the answer, and it can't be read. The model's own { "error": "…" } counts only at the very end:
// anywhere else it is quoted, from the API as a rule. Only the reply's end is searched, so a long one stays quick.
const MAX_TAIL = 60_000, MAX_STARTS = 400;
function lastAnswer(reply: string): unknown {
  const text = reply.slice(-MAX_TAIL);
  let answer: unknown = null, end = -1;
  for (const m of [...text.matchAll(/\{\s*"/g)].slice(-MAX_STARTS)) {
    const close = m.index > end ? closeOf(text, m.index) : -1; // inside the last one: a part of it
    if (close < 0) continue;
    let found: Record<string, unknown>;
    try { found = JSON.parse(text.slice(m.index, close + 1)); } catch { continue; } // thinking, or a part of it
    const own = typeof found.error === 'string' && /^[\s`]*$/.test(text.slice(close + 1));
    if (typeof found.endpointUrl === 'string' || own) { answer = found; end = close; }
  }
  return /"endpointUrl"\s*:/.test(text.slice(end + 1)) ? null : answer;
}

// whole: the model finished by itself. If not (it ran out of room, or was stopped), only a reply that is all answer
// counts: what is complete in it may be a draft.
export function safeParseJSON(raw: string, whole = true): unknown {
  // Some models still wrap JSON in ```json fences despite "no markdown" in the
  // system prompt. Strip them defensively before parsing.
  const stripped = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(stripped); } catch { return whole ? lastAnswer(raw) : null; }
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
