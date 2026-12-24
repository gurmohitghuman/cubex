// Over 200 lines: one file for one rule, most of it finding every list a tool takes and filling it.
// A request to /mcp with very many wrong values is refused in a few words, whatever its size. The schema library
// makes an error object for each wrong value, so one 2 MB request grew the server by gigabytes.
//   - Every list and every object of values any tool takes (found in the schemas tools/list publishes, so a new
//     tool is covered too), filled with 1,500 of one item, for several items: a wrong type, a missing or an extra
//     field, an empty list. The library itself says which are wrong there; those are refused with the first few
//     (mcp/argument-problems.ts), and the ones it takes are not.
//   - Up to 1,000 errors, every wrong value is listed, as before.
//   - What counts as the rest of a request (mcp/request-fields.ts; mcp-route-errors.test.ts sends one).
import assert from 'node:assert/strict'
import { z } from 'zod'
import { mcpHttpKit } from './mcp-http-kit'
import buildMod from '../../server/src/mcp/build-server'
import problemsMod from '../../server/src/mcp/argument-problems'
import fieldsMod from '../../server/src/mcp/request-fields'
const { buildMcpServer } = buildMod as typeof import('../../server/src/mcp/build-server')
const { tooManyProblems } = problemsMod as typeof import('../../server/src/mcp/argument-problems')
const { tooManyFields } = fieldsMod as typeof import('../../server/src/mcp/request-fields')

type Json = Record<string, any>
const { ctx, check, done, crash, modern, legacy } = mcpHttpKit('mcp-argument-problems')
const WRONG = 20_000 // sent through /mcp
const MANY = 1500 // more items than the errors allowed (1,000), for every kind of item

// A value a published schema takes, as small as it allows.
function right(node: Json): unknown {
  if (node.const !== undefined) return node.const
  if (Array.isArray(node.enum)) return node.enum[0]
  const branches: Json[] | undefined = node.anyOf ?? node.oneOf
  if (branches) return right(branches[0])
  const type = Array.isArray(node.type) ? node.type[0] : node.type
  if (type === 'array') return Array.from({ length: node.minItems ?? 0 }, () => right(node.items ?? {}))
  if (type === 'object') return Object.fromEntries((node.required ?? []).filter((k: string) => node.properties?.[k])
    .map((k: string) => [k, right(node.properties[k])]))
  if (type === 'number' || type === 'integer') return node.minimum ?? (node.exclusiveMinimum ?? 0) + 1
  return type === 'boolean' ? true : type === 'null' ? null : 'a'.repeat(Math.max(1, node.minLength ?? 1))
}

// Every list and object of values in a schema: where it is, what each item takes, and how to put one there.
interface Place { at: string; items: Json; list: boolean; max: number; put: (v: unknown) => unknown }
function places(node: Json, at: string, put: (v: unknown) => unknown): Place[] {
  const out: Place[] = []
  for (const branch of (node.anyOf ?? node.oneOf ?? [node]) as Json[]) {
    if (branch.type === 'array' && branch.items) {
      out.push({ at, items: branch.items, list: true, max: branch.maxItems ?? Infinity, put })
      out.push(...places(branch.items, `${at}[]`, v => put([v])))
    }
    if (branch.type !== 'object') continue
    const values = branch.additionalProperties
    if (values && typeof values === 'object' && Object.keys(values).length) {
      out.push({ at, items: values, list: false, max: Infinity, put })
      out.push(...places(values, `${at}{}`, v => put({ key: v })))
    }
    for (const [key, field] of Object.entries((branch.properties ?? {}) as Json)) {
      out.push(...places(field, `${at}.${key}`, v => put({ ...right(branch) as object, [key]: v })))
    }
  }
  return out
}
const many = (place: Place, n: number, item: unknown): unknown => place.put(place.list
  ? Array.from({ length: n }, () => item) : Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, item])))

// The errors in a refusal, each form's included.
const errorsIn = (issues: any[] = []): number =>
  issues.reduce((n, i) => n + 1 + (i.errors ?? []).reduce((m: number, form: any[]) => m + errorsIn(form), 0), 0)
const TYPES = new Set(['object', 'array', 'record', 'union', 'optional', 'nullable', 'pipe', 'string', 'number',
  'boolean', 'null', 'enum', 'literal', 'unknown'])
const text = (res: { text: string }) => JSON.parse(res.text).result.content[0].text as string

async function main() {
  const server = buildMcpServer(ctx as never)
  const tools = (server as unknown as { _registeredTools: Record<string, { inputSchema: z.ZodType }> })._registeredTools
  const all = Object.entries(tools).flatMap(([tool, { inputSchema }]) => {
    const root = (inputSchema['~standard'] as unknown as { jsonSchema: { input: (o: object) => Json } })
      .jsonSchema.input({ target: 'draft-2020-12' })
    return places(root, tool, v => v).map(place => ({ tool, schema: inputSchema, root, place }))
  })
  const lists = all.filter(a => Object.keys(a.place.items).some(k => k !== 'description'))
  console.log(`     ${Object.keys(tools).length} tools, ${lists.length} lists and objects of values`)

  await check('every tool has been read: known kinds of schema only', () => {
    assert.ok(Object.keys(tools).length > 45 && lists.length > 80, 'the lists are found')
    const seen = new Set<string>()
    const kinds = (s: any): void => {
      const def = s?._zod?.def
      if (!def) return
      seen.add(def.type)
      if (def.type === 'transform') return
      for (const next of [def.innerType, def.out, def.element, def.valueType, ...Object.values(def.shape ?? {}),
        ...(def.options ?? [])]) kinds(next)
    }
    for (const { inputSchema } of Object.values(tools)) kinds(inputSchema)
    assert.deepEqual([...seen].filter(k => !TYPES.has(k)), [], 'argument-problems.ts must know each kind')
  })

  // What one more of an item adds to the library's errors in a place: nothing where it fits.
  const adds = (schema: z.ZodType, place: Place, item: unknown) => {
    const [three, one] = [3, 1].map(n => schema.safeParse(many(place, n, item)))
    return errorsIn(three.error?.issues) - errorsIn(one.error?.issues)
  }
  const itemsFor = (place: Place): unknown[] => {
    const fit = ((place.items.anyOf ?? place.items.oneOf ?? [place.items]) as Json[]).map(right)
    const extra = fit.filter(v => v && typeof v === 'object' && !Array.isArray(v)).map(v => ({ ...v as object, zz: 1 }))
    return [...fit, ...extra, 7, 'x', null, [], {}]
  }

  await check(`${MANY} wrong items of any kind in any of them: refused; items that fit: not`, () => {
    let refused = 0, taken = 0
    for (const { schema, place } of lists) {
      for (const item of itemsFor(place)) {
        const wrong = adds(schema, place, item) > 0
        const n = wrong ? MANY : Math.min(place.max, MANY)
        const problems = tooManyProblems(schema, many(place, n, item))
        assert.equal(problems !== null, wrong, `${place.at}: ${JSON.stringify(item)} x ${n}`)
        // One at a time: the first five items, never the whole list handed to the library as one.
        if (wrong) assert.equal(problems!.length, 5, `${place.at}: ${JSON.stringify(item)}`)
        if (wrong) refused++; else if (n > 1000) taken++
      }
    }
    console.log(`     ${refused} refused, ${taken} long ones taken`)
    assert.ok(refused > 500 && taken > 80)
  })

  // Each call through /mcp builds a server, so every fifth place stands for the rest.
  await check('the refusal through /mcp, in both eras: the first few in plain words, whatever the size', async () => {
    for (const [i, { tool, schema, place }] of lists.filter((_, at) => at % 5 === 0).entries()) {
      const wrong = itemsFor(place).filter(item => adds(schema, place, item) > 0)
      const item = wrong[i % wrong.length]
      const send = i % 2 ? modern : legacy
      const answer = text(await send('tools/call', { name: tool, arguments: many(place, WRONG, item) }, tool))
      assert.ok(answer.startsWith(`Input validation error: Invalid arguments for tool ${tool}: too many values don't `
        + 'fit to list them all. The first: '), `${place.at}: ${JSON.stringify(item)}: ${answer.slice(0, 200)}`)
      assert.ok(answer.length < 6000, `${place.at}: ${answer.length} characters`)
    }
  })

  await check('wrong values are each listed up to 1,000 errors, and the words name the field', async () => {
    const send = async (name: string, args: object) => text(await legacy('tools/call', { name, arguments: args }))
    const numbers = (n: number) => ({ sheet_id: 's', columns: Array.from({ length: n }, () => 5) })
    const listed = await send('get_sheet', numbers(1000))
    assert.ok(listed.includes('columns.0 must be text, not 5.') && listed.includes('columns.999 must be text, not 5.'))
    assert.equal(await send('get_sheet', numbers(1001)), 'Input validation error: Invalid arguments for tool '
      + 'get_sheet: too many values don\'t fit to list them all. The first: '
      + [0, 1, 2, 3, 4].map(i => `columns.${i} must be text, not 5.`).join(' '))
    // A cell can take several forms, and makes an error for each.
    const rows = Array.from({ length: 100 }, () => ({ Name: 'Ada', Tags: ['a', 'b'] }))
    assert.ok((await send('append_rows', { sheet_id: 's', rows })).includes('rows.99.Tags must be'))
  })

  await check('a value none of a field\'s forms takes is said once, with every form', async () => {
    const columns = [...Array.from({ length: 200 }, () => 'Name'), ...Array.from({ length: 900 }, () => 5)]
    const answer = text(await legacy('tools/call', { name: 'read_rows', arguments: { sheet_id: 's', columns } }))
    // 900 values, but an error for each form of each.
    assert.ok(answer.includes('too many values') && answer.includes('columns.200 must be text or an object, not 5. '
      + 'columns.201 must be'), answer)
  })

  await check('forms: a later one that takes a big value is enough; a named one is the only one read', () => {
    const texts = Array.from({ length: WRONG }, () => 'a')
    const either = z.object({ v: z.union([z.array(z.number()), z.array(z.string())]) })
    assert.equal(tooManyProblems(either, { v: texts }), null)
    const paths = tooManyProblems(either, { v: [...texts, null] })?.map(p => p.path)
    assert.deepEqual(paths, [0, 1, 2, 3, 4].map(i => ['v', i]))
    const short = z.object({ v: z.union([z.array(z.string()).max(10), z.array(z.number())]) })
    assert.equal(tooManyProblems(short, { v: texts })?.length, 5, 'texts that fit, in a list too long')
    const longer = z.object({ v: z.array(z.string().min(2)) })
    assert.equal(tooManyProblems(longer, { v: texts })?.length, 5, 'texts too short')
    // A form with wrong items is never given the whole list: its errors would all be made.
    const numbers = z.array(z.number())
    const parse = numbers.safeParse
    let wholeLists = 0
    numbers.safeParse = (v, params) => { if (Array.isArray(v)) wholeLists++; return parse(v, params) }
    assert.equal(tooManyProblems(z.object({ v: z.union([numbers, z.array(z.boolean())]) }), { v: texts })?.length, 5)
    assert.equal(wholeLists, 0)
    const named = z.object({ v: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('a'), xs: z.array(z.string()) }),
      z.object({ kind: z.literal('b'), xs: z.array(z.boolean()) }),
    ]) })
    assert.equal(tooManyProblems(named, { v: { kind: 'a', xs: texts.slice(0, 600).map(() => 5) } }), null, '600 errors')
    const many = Array.from({ length: 990 }, () => ({ kind: 'b', xs: [5] }))
    const misspelt = { kind: 'c', xs: texts }
    const both = z.object({ v: named.shape.v, more: z.array(named.shape.v) })
    assert.equal(tooManyProblems(both, { v: misspelt, more: many }), null, 'a name no form has is one error')
    assert.equal(tooManyProblems(z.object({ v: z.preprocess(v => v, z.array(z.number())) }), { v: texts })?.length, 5)
  })

  await check('a cell named __proto__ is left out by the library, so it isn\'t counted', () => {
    const cells = Array.from({ length: 200 }, (_, i) => `"k${i}":1`).join(',')
    const rows = Array.from({ length: 1000 }, () => JSON.parse(`{${cells},"__proto__":{"x":[]}}`))
    const schema = z.object({ rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))) })
    assert.ok(schema.safeParse({ rows }).success)
    assert.equal(tooManyProblems(schema, { rows }), null)
  })

  await check('many fields a tool doesn\'t take: the first 20 named, the rest counted', async () => {
    const extra = Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [`x${i}`, 1]))
    const answer = text(await legacy('tools/call', { name: 'hiring_signals', arguments: { action: 'get', ...extra } }))
    assert.ok(answer.includes('"x19" and 49980 more (it takes') && answer.length < 3000, answer.slice(0, 400))
  })

  await check('the rest of a request: only real sizes, a tool\'s arguments aside', () => {
    const init = (icons: unknown) => ({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'a', version: '1', icons } } })
    const ids = Array.from({ length: 40_000 }, () => 'id')
    assert.equal(tooManyFields(init([{ src: 'https://a.example/i.png', sizes: ['48x48', '96x96'] }])), false)
    assert.equal(tooManyFields(init(Array.from({ length: 2000 }, () => 1))), true)
    const call = (params: object, method = 'tools/call') => ({ jsonrpc: '2.0', id: 1, method, params })
    assert.equal(tooManyFields(call({ name: 'control_run', arguments: { row_ids: ids } })), false)
    assert.equal(tooManyFields(call({ name: 'control_run', arguments: ids })), true)
    assert.equal(tooManyFields(call({ name: 'control_run', arguments: {}, _meta: { ids } })), true)
    assert.equal(tooManyFields(call({ name: 'x', arguments: { ids } }, 'prompts/get')), true)
    assert.equal(tooManyFields(null) || tooManyFields('text') || tooManyFields([]), false)
  })

  done()
}
main().catch(crash)
