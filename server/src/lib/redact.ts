// Secret redaction for logs and persisted error messages. Extracted from
// http-request.ts so it has one clear home — both the SSRF/HTTP path and the
// AI/HTTP run workers depend on it, and it must stay independent of any
// request-making code. http-request.ts re-exports these for back-compat.
//
// Defensive: OpenRouter/OpenAI/Anthropic errors sometimes echo the offending
// key prefix in 401/403 response messages; user HTTP templates carry their own
// auth. We strip key/credential-shaped tokens before logging or persisting.
//
// Patterns covered:
//   sk-or-v1-*  OpenRouter
//   sk-ant-*    Anthropic
//   sk-*        OpenAI / generic
//   Bearer <token>  any auth header echo
//   Basic <token>   basic-auth header echo
//   Authorization: <scheme> <token>  any other auth scheme
//   X-API-Key / api-key / api_key: <value>  common API-key header echoes
//   ?api_key= / &token= / &key=  credentials in a URL query string
//   scheme://user:pass@host  credentials in a URL userinfo segment
//   cubex_pat_*  Cubex personal access tokens (bare echoes outside a header)
//   /api/files/upload|download/<hex>  one-time file link tokens in a URL path
//   treg_* and signed eyJ… keys  treg.to API keys (enrichments)
//   cubex_whsig_*  run webhook signing secrets
const SECRET_PATTERNS: RegExp[] = [
  /\bsk-(?:or-v\d+|ant|[A-Za-z0-9])[A-Za-z0-9_\-]{8,}/g,
  // Not the words themselves ("Use HTTP Basic authentication"): with them gone, neither a person nor AI fix this
  // could tell what the API asked for.
  new RegExp('\\b(?:Bearer|Basic)\\s+'
    + '(?!(?:authentication|authorization|credentials?|challenge|required)(?![A-Za-z0-9_\\-=]|\\.+[A-Za-z0-9_\\-]))'
    + '[A-Za-z0-9._\\-=]{8,}', 'gi'),
  // Authorization header echo. Group 1 keeps `Authorization:` plus an OPTIONAL
  // scheme word (Token/ApiKey/Digest/…), group-less tail is the credential we
  // redact. Must consume the WHOLE value (scheme + token), not just one word —
  // `Authorization: Token abc` would otherwise leave `abc` exposed. Each piece
  // is a bounded \S+ with single spaces between, so no catastrophic backtracking.
  /\b(Authorization\s*[:=]\s*(?:[A-Za-z][A-Za-z0-9._-]*\s+)?)\S+/gi,
  /\b(?:x-api-key|x-treg-token|api[-_]?key|api[-_]?secret|access[-_]?token)\s*[:=]\s*\S+/gi,
  /([?&](?:api[-_]?key|api[-_]?secret|access[-_]?token|token|key|password)=)[^&\s]+/gi,
  /([a-z][a-z0-9+.\-]*:\/\/[^/\s:@]+):[^/\s@]+@/gi,
  // Incoming-webhook capability token in the URL PATH (/api/webhooks/<token>).
  // The token is a write capability, so if anything ever logs a request URL or an
  // error embeds the full webhook URL, strip the token while keeping the path
  // readable. Matches the base64url token segment after the /api/webhooks/ prefix.
  /(\/api\/webhooks\/)[A-Za-z0-9_-]{20,}/g,
  // Personal access token (cubex_pat_<64 hex>). The Bearer pattern above catches
  // header echoes, but a bare token in an error message (client library dumps,
  // curl output in a bug report) needs its own pattern.
  /\bcubex_pat_[0-9a-f]{10,}/g,
  // One-time file link capability in the URL PATH (/api/files/upload/<hex>,
  // /api/files/download/<hex>, lib/file-links.ts), as for webhook tokens.
  /(\/api\/files\/(?:upload|download)\/)[0-9a-f]{20,}/g,
  // treg keys: dashboard and agent keys are treg_<43 urlsafe chars>; a team's
  // default key is signed (base64url claims "eyJ…" + "." + signature), which
  // also covers JWT-shaped tokens.
  /\btreg_[A-Za-z0-9_-]{20,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+)?/g,
  // A run webhook's signing secret (lib/run-hook-sign.ts), shown once.
  /\bcubex_whsig_[A-Za-z0-9_-]{20,}/g,
];

// Replacement keeps any leading group (the header/param name / url prefix) so
// the redacted string stays readable: `?api_key=[REDACTED]`, `user:[REDACTED]@host`.
export function redactSecrets(input: string): string {
  let out = input;
  out = out.replace(SECRET_PATTERNS[0], '[REDACTED]');
  out = out.replace(SECRET_PATTERNS[1], '[REDACTED]');
  out = out.replace(SECRET_PATTERNS[2], '$1[REDACTED]');
  out = out.replace(SECRET_PATTERNS[3], (m) => m.slice(0, m.search(/[:=]/) + 1) + ' [REDACTED]');
  out = out.replace(SECRET_PATTERNS[4], '$1[REDACTED]');
  out = out.replace(SECRET_PATTERNS[5], '$1:[REDACTED]@');
  out = out.replace(SECRET_PATTERNS[6], '$1[REDACTED]');
  out = out.replace(SECRET_PATTERNS[7], '[REDACTED]');
  out = out.replace(SECRET_PATTERNS[8], '$1[REDACTED]');
  out = out.replace(SECRET_PATTERNS[9], '[REDACTED]');
  out = out.replace(SECRET_PATTERNS[10], '[REDACTED]');
  out = out.replace(SECRET_PATTERNS[11], '[REDACTED]');
  return out;
}

// Format a caught error for LOGGING: redacted + bounded. Use this instead of
// passing a raw error to console.error in the run workers — a provider/library
// error can echo an API key or an Authorization header into its message/stack,
// which would otherwise land in plaintext logs. Includes the stack (also
// redacted) since that's the useful part for debugging.
export function redactError(error: unknown): string {
  const raw = error instanceof Error ? (error.stack || error.message) : String(error);
  return redactSecrets(raw).slice(0, 1000);
}
