// Reading an AI helper's answer (lib/http-config-shape.ts safeParseJSON): the JSON alone, in a code fence, or after
// the model's thinking when a provider sends that along in the same text (seen with deepseek-v4-flash on two of
// them: the reply then starts mid-thought at "Mapping:" and ends with the whole answer). Pure.
import assert from 'node:assert/strict'
import shape from '../../server/src/lib/http-config-shape'

const { safeParseJSON, toModalConfig } = shape
let failures = 0
function check(label: string, fn: () => void): void {
  try { fn(); console.log('ok  ', label) }
  catch (e) { failures++; console.log('FAIL', label, '\n ', (e as Error).message) }
}
const answer = { connectionName: 'Sizes', method: 'POST', endpointUrl: 'https://api.example.com/{{Domain}}',
  queryParams: [], headers: [{ key: 'X-Note', value: 'a "}" and a \\ and {{Name}}' }],
  body: '{"name": "{{Name}}", "n": {"a": 1}}', responseMapping: [{ jsonPath: '$.size', columnName: 'Size' }],
  notes: 'It\'s "fine".' }
const json = JSON.stringify(answer, null, 2)
const thinking = 'Mapping: we need jsonPath and columnName. Let\'s use {{Domain}}, not "/Domain". '
  + 'A row is { "size": 1 }.\n\n'

check('the answer alone, and in a code fence, as before', () => {
  for (const text of [json, `\n${json}\n`, `\`\`\`json\n${json}\n\`\`\``]) assert.deepEqual(safeParseJSON(text), answer)
  assert.deepEqual(safeParseJSON('{"error": "too vague"}'), { error: 'too vague' })
  assert.deepEqual(safeParseJSON('[1]'), [1])
})
check('after the thinking, joined to it, fenced, or with a word after it', () => {
  for (const text of [`${thinking}Thus, final answer.${json}`, `${thinking}${JSON.stringify(answer)}`,
    `${thinking}\`\`\`json\n${json}\n\`\`\``, `${thinking}${json}\nI used {{Domain}} for the path. }`]) {
    assert.deepEqual(safeParseJSON(text), answer, text.slice(0, 200))
    assert.equal(toModalConfig(safeParseJSON(text)).headers[0].value, answer.headers[0].value)
  }
})
check('a draft in the thinking is not the answer: the last whole one is, the model\'s own error too', () => {
  const draft = JSON.stringify({ ...answer, endpointUrl: 'https://draft.example' })
  assert.deepEqual(safeParseJSON(`${thinking}First: ${draft}. No, better:\n${json}`), answer)
  const vague = `${thinking}First: ${draft}. Too vague.\n{"error": "too vague"}`
  assert.deepEqual(safeParseJSON(vague), { error: 'too vague' })
})
check('nothing usable is nothing: thinking only, an answer cut off or garbled, another object', () => {
  for (const text of ['', thinking, `${thinking}${json.slice(0, -40)}`, `${thinking}{"size": 40}`,
    `${thinking}${json.replace('"method"', 'method"')}`]) assert.equal(safeParseJSON(text), null, text.slice(-80))
})
check('an error quoted after the answer, or in the thinking, is not the model\'s own', () => {
  const quoted = `${thinking}${json}\n\nThe API said {"error": "no such path"}, so I moved it.`
  assert.deepEqual(safeParseJSON(quoted), answer)
  assert.equal(safeParseJSON(`${thinking}The API said {"error": "Invalid API key"}, so the key is wrong.`), null)
  assert.deepEqual(safeParseJSON(`${thinking}\`\`\`json\n{"error": "too vague"}\n\`\`\`\n`), { error: 'too vague' })
})
check('a draft doesn\'t stand in for a final answer that can\'t be read', () => {
  const draft = JSON.stringify({ ...answer, endpointUrl: 'https://draft.example' })
  for (const final of [json.slice(0, -40), json.replace('"method"', 'method"')]) {
    assert.equal(safeParseJSON(`${thinking}First: ${draft}. No, final:\n${final}`), null)
  }
})
check('an object inside the answer is a part of it, not the answer', () => {
  const mapping = { size: '$.size', error: '$.error' }
  for (const part of [{ body: { endpointUrl: '{{Domain}}' } }, { responseMapping: mapping }]) {
    const whole = { ...answer, ...part }
    assert.deepEqual(safeParseJSON(`${thinking}${JSON.stringify(whole)}`), whole)
  }
})
check('when the model ran out of room, a draft doesn\'t pass for the answer', () => {
  const text = `${thinking}First: ${json}\nBut the path should`
  assert.deepEqual(safeParseJSON(text), answer)
  assert.equal(safeParseJSON(text, false), null)
  assert.deepEqual(safeParseJSON(json, false), answer)
})
check('a very long reply is read quickly, whatever it holds', () => {
  const start = performance.now()
  for (const c of ['{', '{"', '{"a":', '{"a":{', '"', '\\', '{ ', '}', '{"endpointUrl":"']) {
    safeParseJSON(c.repeat(300_000))
  }
  const ms = performance.now() - start
  assert.ok(ms < 5_000, `${Math.round(ms)} ms`)
})
if (failures > 0) { console.error(`${failures} http-config-answer check(s) failed`); process.exit(1) }
