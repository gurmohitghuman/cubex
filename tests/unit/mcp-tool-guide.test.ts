// get_tool_guide and the tool guides (server/src/mcp/guides). When the longest tool descriptions were cut down,
// their details moved to the guides: mcp-tool-guide-before.json keeps each changed tool's description and the
// changed input-field notes as they were then (v0.8.45, before the move), and every sentence of them must still
// be in the tool's description, an input field's notes or its guide, word for word (whitespace aside). A later
// change that rewords or drops one of those facts on purpose edits the file with it. Also: a tool with a guide
// says so at the end of its description, get_tool_guide answers a guide, the list, and a wrong name, and with
// skill every skill of the agent plugin (plugins/cubex/skills) word for word, which its description lists.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import guideMod from '../../server/src/services/tool-guide'
import guidesMod from '../../server/src/mcp/guides'
import pointerMod from '../../server/src/mcp/guides/guide'
import skillsMod from '../../server/src/lib/agent-skills'
import guideToolMod from '../../server/src/mcp/tools-guide'
import { mcpHttpKit } from './mcp-http-kit'
const { toolGuide } = guideMod as typeof import('../../server/src/services/tool-guide')
const { parseSkill } = skillsMod as typeof import('../../server/src/lib/agent-skills')
const { SKILL_SUMMARIES } = guideToolMod as typeof import('../../server/src/mcp/tools-guide')
const { TOOL_GUIDES } = guidesMod as typeof import('../../server/src/mcp/guides')
const { GUIDE_POINTER } = pointerMod as typeof import('../../server/src/mcp/guides/guide')

type Schema = { description?: string; properties?: Record<string, Schema>; items?: Schema;
  additionalProperties?: Schema | boolean; anyOf?: Schema[]; oneOf?: Schema[]; allOf?: Schema[] }
interface Tool { name: string; description: string; inputSchema: Schema }
interface Before { description: string; fields?: Record<string, string> }

const { check, done, crash, modern } = mcpHttpKit('mcp-tool-guide')
const BEFORE = JSON.parse(fs.readFileSync(path.join('tests', 'unit', 'mcp-tool-guide-before.json'), 'utf8')) as
  Record<string, Before>
// The plugin's skills as their files say, read here without the server's parser: name, description, steps.
const SKILLS_DIR = path.join('plugins', 'cubex', 'skills')
const SKILLS = fs.readdirSync(SKILLS_DIR).sort().filter(n => fs.existsSync(path.join(SKILLS_DIR, n, 'SKILL.md')))
  .map(name => {
    const text = fs.readFileSync(path.join(SKILLS_DIR, name, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n')
    const [, front, ...rest] = text.split(/^---$/m)
    const raw = /^description: (.*)$/m.exec(front)?.[1].trim() ?? ''
    const description = raw.startsWith('"') ? JSON.parse(raw) as string : raw
    return { name, description, steps: rest.join('---').trim() }
  })

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
// A sentence ends at . ! or ? before a space ("e.g." splits too: both parts must be there).
const sentences = (text: string) => norm(text).split(/(?<=[.!?]) (?=\S)/).filter(Boolean)
// Every input field's notes, at any depth.
function notes(node: Schema | undefined, out: string[] = []): string[] {
  if (!node || typeof node !== 'object') return out
  for (const field of Object.values(node.properties ?? {})) {
    if (typeof field.description === 'string') out.push(field.description)
    notes(field, out)
  }
  notes(node.items, out)
  if (typeof node.additionalProperties === 'object') notes(node.additionalProperties, out)
  for (const branch of [...node.anyOf ?? [], ...node.oneOf ?? [], ...node.allOf ?? []]) notes(branch, out)
  return out
}
const guideOf = (name: string) => {
  const out = toolGuide(name)
  return 'ok' in out && 'guide' in out.ok ? out.ok.guide : ''
}

async function main() {
  const tools = new Map((JSON.parse((await modern('tools/list')).text).result.tools as Tool[]).map(t => [t.name, t]))

  await check('every sentence a changed tool said is still in its description, its fields or its guide', () => {
    const missing: string[] = []
    for (const [name, before] of Object.entries(BEFORE)) {
      const tool = tools.get(name)
      assert.ok(tool, `${name} is not listed`)
      const now = norm([tool.description, ...notes(tool.inputSchema), guideOf(name)].join('\n'))
      const said = [before.description, ...Object.values(before.fields ?? {})]
      for (const s of said.flatMap(sentences)) if (!now.includes(s)) missing.push(`${name}: ${s}`)
    }
    assert.deepEqual(missing, [])
  })

  // The REST document describes these fields with the guide's notes (openapi/tool-schemas.ts), as it did before.
  await check('a field cut to one line has its old notes in the guide word for word', () => {
    for (const [name, before] of Object.entries(BEFORE)) {
      for (const [field, notes] of Object.entries(before.fields ?? {})) {
        assert.equal(TOOL_GUIDES[name as keyof typeof TOOL_GUIDES]?.fields?.[field], notes, `${name}.${field}`)
      }
    }
  })

  await check('a tool has a guide exactly when its description ends by pointing to it', () => {
    const pointing = [...tools.values()].filter(t => t.description.endsWith(` ${GUIDE_POINTER}`)).map(t => t.name)
    assert.deepEqual(pointing.sort(), Object.keys(TOOL_GUIDES).sort())
    for (const name of Object.keys(TOOL_GUIDES)) assert.ok(tools.has(name), `${name} has a guide but is not listed`)
  })

  await check('every changed tool has a guide', () => {
    assert.ok(Object.keys(BEFORE).length >= 15, `${Object.keys(BEFORE).length} tools`)
    assert.deepEqual(Object.keys(BEFORE).filter(n => !(n in TOOL_GUIDES)), [])
  })

  const call = async (args: Record<string, unknown>) => JSON.parse((await modern('tools/call',
    { name: 'get_tool_guide', arguments: args }, 'get_tool_guide')).text).result

  await check('get_tool_guide: a guide, the list, a tool with no guide, and a misspelled name', async () => {
    const one = await call({ tool: 'read_rows' })
    assert.equal(one.isError, undefined)
    assert.deepEqual(one.structuredContent, { tool: 'read_rows', guide: guideOf('read_rows') })
    assert.match(one.structuredContent.guide, /\n- where: Rows must pass every item\./)
    const list = await call({})
    assert.deepEqual(list.structuredContent, {
      tools: Object.keys(TOOL_GUIDES).sort(), skills: SKILLS.map(({ name, description }) => ({ name, description })),
    })
    assert.match((await call({ tool: 'get_workspace' })).structuredContent.guide, /^get_workspace has no guide/)
    const wrong = await call({ tool: 'red_rows' })
    assert.equal(wrong.isError, true)
    assert.match(wrong.content[0].text, /No tool is named \\"red_rows\\"\. Close matches: read_rows/)
  })

  await check('get_tool_guide with skill: every plugin skill, its steps word for word', async () => {
    assert.ok(SKILLS.length >= 6, `${SKILLS.length} skills`)
    for (const skill of SKILLS) {
      const one = await call({ skill: skill.name })
      assert.equal(one.isError, undefined, skill.name)
      assert.deepEqual(one.structuredContent, { skill: skill.name, description: skill.description, guide: skill.steps })
      assert.match(one.structuredContent.guide, /^# /, `${skill.name} starts with its title, not its frontmatter`)
    }
  })

  await check('get_tool_guide with skill: a wrong name, and tool with skill', async () => {
    const wrong = await call({ skill: 'fix-failed-row' })
    assert.equal(wrong.isError, true)
    assert.match(wrong.content[0].text, /No skill is named \\"fix-failed-row\\"\. Close matches: fix-failed-rows\./)
    assert.match(wrong.content[0].text, new RegExp(`The skills: ${SKILLS.map(s => s.name).join(', ')}\\.`))
    const both = await call({ tool: 'read_rows', skill: 'onboard' })
    assert.equal(both.isError, true)
    assert.match(both.content[0].text, /Pass tool or skill, not both\./)
    // A client that sends "" for an empty optional field: blank counts as not given.
    assert.equal((await call({ tool: '', skill: 'onboard' })).structuredContent.skill, 'onboard')
    assert.equal((await call({ tool: 'read_rows', skill: ' ' })).structuredContent.tool, 'read_rows')
    assert.ok(Array.isArray((await call({ tool: '', skill: '' })).structuredContent.skills))
  })

  await check('the description lists every skill, and only those', () => {
    assert.deepEqual(Object.keys(SKILL_SUMMARIES).sort(), SKILLS.map(s => s.name))
    const description = tools.get('get_tool_guide')!.description
    for (const { name } of SKILLS) assert.ok(description.includes(` ${name} (`), name)
    assert.ok(tools.get('get_tool_guide')!.inputSchema.properties?.skill, 'a skill input')
  })

  await check('a SKILL.md read: quoted fields, CRLF, and what is no skill', () => {
    const md = (front: string, body = '# Title\n\nSteps.') => `---\n${front}\n---\n${body}\n`
    assert.deepEqual(parseSkill('a-b', md('name: a-b\ndescription: "Use it \\"now\\"."')),
      { name: 'a-b', description: 'Use it "now".', steps: '# Title\n\nSteps.' })
    assert.deepEqual(parseSkill('a', md('name: a\ndescription: \'It\'\'s plain.\'').replace(/\n/g, '\r\n')),
      { name: 'a', description: 'It\'s plain.', steps: '# Title\n\nSteps.' })
    assert.deepEqual(parseSkill('a', md('name: a\ndescription: Plain words.')),
      { name: 'a', description: 'Plain words.', steps: '# Title\n\nSteps.' })
    assert.deepEqual(parseSkill('a', String.fromCharCode(0xfeff) + md('name: a # the name\ndescription: Plain. # x')),
      { name: 'a', description: 'Plain.', steps: '# Title\n\nSteps.' }, 'a byte order mark, and comments')
    const refused = (folder: string, text: string) => 'error' in parseSkill(folder, text)
    assert.ok(refused('a', '# No frontmatter'), 'no frontmatter')
    assert.ok(refused('a', md('name: b\ndescription: x')), 'a name other than its folder')
    assert.ok(refused('A_b', md('name: A_b\ndescription: x')), 'a name that is no skill name')
    assert.ok(refused('a', md('name: a\ndescription: >\n  folded')), 'a block description')
    assert.ok(refused('a', md('name: a')), 'no description')
    assert.ok(refused('a', md('name: a\ndescription: x', '')), 'no steps')
  })

  done()
}
main().catch(crash)
