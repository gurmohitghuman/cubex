import { websiteOf } from './requestUrl'

interface Request {
  endpointUrl: string
  body?: string
  headers: Array<{ key: string; value: string }>
  queryParams: Array<{ key: string; value: string }>
}

export interface SavedKeyUse { keys: string[]; website: string; under: string[] }

// Which of these saved keys the request still reads ({{name}} or /name, server lib/template-tokens.ts), the website
// they would go to and the form's sections they are in; null when none is left. Key names are letters, digits, "-"
// and "_".
export function savedKeyUse(added: string[], c: Request): SavedKeyUse | null {
  const pairs = (list?: Array<{ key: string; value: string }>) => (list ?? []).flatMap(p => [p.key, p.value])
  const sections: Array<[string, Array<string | undefined>]> = [['Endpoint URL', [c.endpointUrl]],
    ['Query Parameters', pairs(c.queryParams)], ['Request Body', [c.body]], ['Headers', pairs(c.headers)]]
  const keys = new Set<string>(), under = new Set<string>()
  for (const name of added) {
    const read = new RegExp(`\\{\\{\\s*${name}\\s*\\}\\}|(?<![/:\\w]|\\}\\})/${name}(?![\\w-])`)
    for (const [title, texts] of sections) {
      if (texts.some(t => read.test(t ?? ''))) { keys.add(name); under.add(title) }
    }
  }
  if (keys.size === 0) return null
  return { keys: [...keys], website: websiteOf(c.endpointUrl, c.headers ?? []), under: [...under] }
}

const listed = (names: string[]) => (names.length > 1
  ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0])
export function savedKeyWords({ keys, website, under }: SavedKeyUse): string {
  const [which, them] = keys.length > 1 ? ['they aren\'t', 'them'] : ['it isn\'t', 'it']
  return `AI assist added your saved ${keys.length > 1 ? 'keys' : 'key'} ${listed(keys)}. `
    + `Trying this sends ${them} to ${website || 'the address below'}. `
    + `If ${which} for that website, take ${them} out first, under ${listed(under)}.`
}
