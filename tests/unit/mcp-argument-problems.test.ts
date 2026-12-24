// A request to /mcp with very many wrong values is refused in a few words, whatever its size. The schema library
// makes an error object for each wrong value, so one 2 MB request grew the server by gigabytes.
//   - Every list and every object of values any tool takes (found in the schemas tools/list publishes, so a new
//     tool is covered too), filled with 20,000 wrong ones: the refusal counts them and shows the first
//     (mcp/argument-problems.ts), in both eras. A long list of right ones in the same place is not refused there.
//   - Up to 100 wrong values are each listed, as before.
//   - What counts as the rest of a request (mcp/request-fields.ts; mcp-route-errors.test.ts sends one).
import assert from 'node:assert/strict'
import type { z } from 'zod'
import { mcpHttpKit } from './mcp-http-kit'
import buildMod from '../../server/src/mcp/build-server'
import problemsMod from '../../server/src/mcp/argument-problems'
import fieldsMod from '../../server/src/mcp/request-fields'
const { buildMcpServer } = buildMod as typeof import('../../server/src/mcp/build-server')
const { tooManyProblems } = problemsMod as typeof import('../../server/src/mcp/argument-problems')
const { tooManyFields } = fieldsMod as typeof import('../../server/src/mcp/request-fields')

type Json = Record<string, any>
const { ctx, check, done, crash, modern, legacy } = mcpHttpKit('mcp-argument-problems')
const WRONG = 20_000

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

  await check(`${WRONG.toLocaleString('en-US')} wrong values in any of them: refused with the first few`, async () => {
    for (const [i, { tool, place }] of lists.entries()) {
      // A list where the item is one, an empty list where it isn't; both are wrong for a value of an object.
      const branches: Json[] = place.items.anyOf ?? place.items.oneOf ?? [place.items]
      const wrong = branches.some(b => b.type === 'array') ? 7 : []
      const send = i % 2 ? modern : legacy
      const answer = text(await send('tools/call', { name: tool, arguments: many(place, WRONG, wrong) }, tool))
      assert.ok(answer.startsWith(`Input validation error: Invalid arguments for tool ${tool}: more than 100 values `
        + 'don\'t fit. The first: '), `${place.at}: ${answer.slice(0, 200)}`)
      assert.ok(answer.length < 6000, `${place.at}: ${answer.length} characters`)
    }
  })

  await check('a long list of values that fit, in any of them, is not refused here', () => {
    let long = 0
    for (const { schema, place } of lists) {
      for (const item of ((place.items.anyOf ?? place.items.oneOf ?? [place.items]) as Json[]).map(right)) {
        const n = Math.min(place.max, 5000)
        const args = many(place, n, item)
        assert.equal(tooManyProblems(schema, args), null, `${place.at}: ${JSON.stringify(item)} x ${n}`)
        if (n > 100) long++
      }
    }
    assert.ok(long > 40, `${long} lists longer than 100`)
  })

  await check('up to 100 wrong values are each listed, one more is not; the words name the field', async () => {
    const send = async (n: number) => text(await legacy('tools/call', { name: 'get_sheet',
      arguments: { sheet_id: 's', columns: Array.from({ length: n }, () => 5) } }))
    const listed = await send(100)
    assert.ok(listed.includes('columns.0 must be text, not 5.') && listed.includes('columns.99 must be text, not 5.'))
    assert.equal(await send(101), 'Input validation error: Invalid arguments for tool get_sheet: more than 100 values '
      + `don't fit. The first: ${[0, 1, 2, 3, 4].map(i => `columns.${i} must be text, not 5.`).join(' ')}`)
  })

  await check('a value none of a field\'s forms takes is said once, with every form', async () => {
    const columns = [...Array.from({ length: 200 }, () => 'Name'), ...Array.from({ length: 101 }, () => 5)]
    const answer = text(await legacy('tools/call', { name: 'read_rows', arguments: { sheet_id: 's', columns } }))
    assert.ok(answer.includes('columns.200 must be text or an object, not 5. columns.201 must be'), answer)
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
