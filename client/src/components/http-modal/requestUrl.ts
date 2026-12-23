// The address as the dialog has it, before a row fills it in. A {{name}} stands for a value, so nothing in the
// name itself counts: "Any news?" is a column, not the start of a query, and a space in one isn't a bad address.
const TEMPLATE_NAME = /\{\{[^{}]+\}\}/g

// Normalize a user-typed endpoint the way submission does (bare host → https://)
// and return its parsed URL, or null if it's unparseable OR not http(s). The
// scheme gate is the important part: `new URL()` happily accepts javascript:,
// file:, data:, etc. The server SSRF guard is the real defense, but rejecting
// non-http(s) here gives the user an immediate, clear error instead of a confusing
// server-side failure — and closes the client-only validation bypass.
export const normalizeHttpUrl = (typed: string): URL | null => {
  const raw = typed.replace(TEMPLATE_NAME, 'x')
  try {
    const u = new URL(raw.includes('/') && !raw.startsWith('http') ? `https://${raw}` : raw)
    return (u.protocol === 'http:' || u.protocol === 'https:') ? u : null
  } catch {
    return null
  }
}

// The website a request goes to, as the person knows it: a Host header decides over the address. With a {{name}} in
// it, the text as it is.
export function websiteOf(url: string, headers: Array<{ key: string; value: string }>): string {
  const named = headers.find(h => h.key.trim().toLowerCase() === 'host')?.value.trim()
  if (named) return named
  const host = /^\s*(?:https?:\/*)?((?:\{\{[^{}]*\}\}|[^/?#\\])*)/i.exec(url)?.[1] ?? ''
  return host.includes('{') ? host : normalizeHttpUrl(url)?.host ?? host
}

// The address with the dialog's query rows on the end ("a=1&b=2").
export const withQuery = (url: string, query: string): string =>
  `${url}${url.replace(TEMPLATE_NAME, '').includes('?') ? '&' : '?'}${query}`
