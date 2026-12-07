// The headers an HTTP API request carries when its template doesn't set them, in any letter case: Accept asks a
// server that negotiates for JSON (the only answer Cubex takes, lib/http-response-json.ts), and User-Agent says the
// request comes from Cubex, since some APIs refuse one without it (GitHub's answers 403). A template's own header
// always wins, so an API that wants an app name or a contact address in its User-Agent gets the one the column
// sets. Pure: lib/http-request.ts applies it before the cache key, so the key covers what is sent.
import { HTTP_DEFAULT_USER_AGENT } from './constants';

const DEFAULTS: ReadonlyArray<[string, string]> = [
  ['Accept', 'application/json'],
  ['User-Agent', HTTP_DEFAULT_USER_AGENT],
];

export function withDefaultHeaders(headers: Record<string, string>): Record<string, string> {
  const set = new Set(Object.keys(headers).map(name => name.toLowerCase()));
  const out = { ...headers };
  for (const [name, value] of DEFAULTS) if (!set.has(name.toLowerCase())) out[name] = value;
  return out;
}
