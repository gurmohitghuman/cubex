// The saved keys Auto-fill's answer put in the request, and the website they would go to as the server read it
// (lib/http-config-key-site.ts websiteOf, the one place that knows): it holds while address is the same.
export interface AddedKeys { names: string[]; website: string | null; address: string }

interface Pair { key: string; value: string }
interface Request { method: string; endpointUrl: string; body?: string; headers: Pair[]; queryParams: Pair[] }

// What decides where a request goes: its address and any Host header.
export const addressOf = (c: Pick<Request, 'endpointUrl' | 'headers'>): string =>
  JSON.stringify([c.endpointUrl, (c.headers ?? []).filter(h => h.key.trim().toLowerCase() === 'host')])

export interface SavedKeyUse { keys: string[]; website: string | null; under: string[] }

// Which of these keys the request still sends ({{name}} or /name, server lib/template-tokens.ts), and the form's
// sections they are in; null when none is left. website: null once the address was changed by hand. Key names are
// letters, digits, "-" and "_".
export function savedKeyUse(added: AddedKeys, c: Request): SavedKeyUse | null {
  const texts = (pairs: Pair[]) => pairs.filter(p => p.key.trim()).flatMap(p => [p.key, p.value])
  // As it is sent (toServerConfig.ts): of two headers of one name the last, and a body with these methods only.
  const headers = [...new Map((c.headers ?? []).map(h => [h.key.trim(), h])).values()]
  const sections: Array<[string, Array<string | undefined>]> = [['Endpoint URL', [c.endpointUrl]],
    ['Query Parameters', texts(c.queryParams ?? [])],
    ['Request Body', ['POST', 'PUT', 'DELETE'].includes(c.method) ? [c.body] : []], ['Headers', texts(headers)]]
  const keys = new Set<string>(), under = new Set<string>()
  for (const name of added.names) {
    const read = new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}|(?<![/:\\w]|\\}\\})/${name}(?![\\w-])`)
    for (const [title, parts] of sections) {
      if (parts.some(t => read.test(t ?? ''))) { keys.add(name); under.add(title) }
    }
  }
  if (keys.size === 0) return null
  return { keys: [...keys], website: addressOf(c) === added.address ? added.website : null, under: [...under] }
}

const listed = (names: string[]) => (names.length > 1
  ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0])
export function savedKeyWords({ keys, website, under }: SavedKeyUse): string {
  const [which, them] = keys.length > 1 ? ['they aren\'t', 'them'] : ['it isn\'t', 'it']
  return `AI assist added your saved ${keys.length > 1 ? 'keys' : 'key'} ${listed(keys)}. `
    + `Trying this sends ${them} to ${website ?? 'the address below'}. `
    + `If ${which} for that website, take ${them} out first, under ${listed(under)}.`
}
