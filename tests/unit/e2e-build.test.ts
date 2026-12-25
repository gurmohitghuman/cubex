// The end-to-end runner builds only the half (server, client) that changed since it last built it
// (scripts/e2e-build.mjs). Keeping a stale build would test old code, so: every kind of change to a half's sources
// or to its built files means building it again, a change to the other half or to a test doesn't, a failed build is
// never noted, nor one during which a source was written, even if it was put back. On a scratch repository with a
// stand-in for the build; and in this checkout, that TypeScript reads nothing for a half outside its folders.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildChanged, HALVES, sourcesOf } from '../../scripts/e2e-build.mjs'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-build-'))
const put = (rel: string, text: string) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), text)
}
const FILES = {
  'package.json': '{}', 'package-lock.json': '{}', 'node_modules/.package-lock.json': '{}',
  'server/tsconfig.json': '{}', 'server/src/index.ts': 'one', 'server/src/db/migrations/001.sql': 'sql',
  'plugins/cubex/skills/a/SKILL.md': 'skill', 'scripts/server-dist.mjs': 'finish',
  'client/index.html': 'page', 'client/src/App.tsx': 'app', 'client/public/logo.svg': 'logo',
  'tests/e2e/a.spec.ts': 'spec', 'server/data/cubex.db': 'rows',
}
for (const [rel, text] of Object.entries(FILES)) put(rel, text)

let exit = 0
let during = () => {}
const lines: string[] = []
const tick = () => new Promise(resolve => { setTimeout(resolve, 40) })
const built = async () => {
  // A change made just before isn't one made during the build, nor the other way round: the clock files are dated by
  // may tick only every 16 ms.
  await tick()
  const halves: string[] = []
  const failed = await buildChanged(root, async half => {
    halves.push(half)
    put(`${half}/dist/index.js`, `made from ${sourcesOf(root, half)}`)
    await tick()
    during()
    return exit
  }, line => { lines.push(line) })
  return { halves, failed }
}
const both = { halves: ['server', 'client'], failed: null }
const none = { halves: [], failed: null }
const only = (half: string) => ({ halves: [half], failed: null })

try {
  assert.deepEqual(await built(), both, 'a first run builds both')
  lines.length = 0
  assert.deepEqual(await built(), none, 'nothing changed')
  assert.deepEqual(lines, ['server', 'client'].map(h => `[build] ${h}: unchanged since the last build, kept`))

  // What neither half is built from.
  put('tests/e2e/a.spec.ts', 'another spec')
  put('server/data/cubex.db', 'other rows')
  put('README.md', 'read me')
  assert.deepEqual(await built(), none, 'a test, the data and the docs')

  // One half's sources: a changed, added, renamed or removed file, the same size or not.
  const changes: Array<[string, string, () => void]> = [
    ['server', 'an edit of the same size', () => put('server/src/index.ts', 'two')],
    ['server', 'a new migration', () => put('server/src/db/migrations/002.sql', '')],
    ['server', 'a renamed one', () => fs.renameSync(
      path.join(root, 'server/src/db/migrations/002.sql'), path.join(root, 'server/src/db/migrations/003.sql'))],
    ['server', 'a removed one', () => fs.rmSync(path.join(root, 'server/src/db/migrations/003.sql'))],
    ['server', 'a skill', () => put('plugins/cubex/skills/a/SKILL.md', 'skilL')],
    ['server', 'the script that finishes it', () => put('scripts/server-dist.mjs', 'finisH')],
    ['client', 'an edit', () => put('client/src/App.tsx', 'apP')],
    ['client', 'a public file', () => put('client/public/logo.svg', 'other')],
    ['client', 'a settings file Vite reads', () => put('client/.env', 'VITE_X=1')],
    ['client', 'text moved from one file to the next', () => {
      put('client/index.html', 'pag'); put('client/public/logo.svg', 'elogo')
    }],
    // Its built files, by hand, by npm run dev or by a build of another branch.
    ['server', 'a built file changed', () => put('server/dist/index.js', 'by hand')],
    ['server', 'one added', () => put('server/dist/extra.js', '')],
    ['client', 'the built folder removed', () => fs.rmSync(path.join(root, 'client/dist'), { recursive: true })],
    ['client', 'its note unreadable', () => put('node_modules/.cache/cubex-build-client.json', '{')],
  ]
  for (const [half, what, change] of changes) {
    change()
    assert.deepEqual(await built(), only(half), `${half}: ${what}`)
    assert.deepEqual(await built(), none, `${half}: ${what}, then nothing`)
  }

  // Both: the packages, and a variable Vite reads.
  for (const rel of ['package.json', 'package-lock.json', 'node_modules/.package-lock.json', '.npmrc',
    '.browserslistrc']) {
    put(rel, `${rel} changed`)
    assert.deepEqual(await built(), both, rel)
  }
  for (const env of [{ VITE_Y: '1' }, { NODE_ENV: 'development' }, { BROWSERSLIST: 'last 1 version' }]) {
    assert.notEqual(sourcesOf(root, 'client', env), sourcesOf(root, 'client', {}), JSON.stringify(env))
  }
  assert.equal(sourcesOf(root, 'client', { HOME: '/x' }), sourcesOf(root, 'client', {}))
  assert.notEqual(sourcesOf(root, 'client', {}, 'v24.7.0'), sourcesOf(root, 'client', {}, 'v26.0.0'), 'another Node')

  // A build that fails is reported and not noted: the next run builds again.
  put('server/src/index.ts', 'broken')
  exit = 1
  assert.deepEqual(await built(), { halves: ['server'], failed: 'server' })
  exit = 0
  assert.deepEqual(await built(), only('server'), 'after a failed build')

  // A file saved while its half is being built isn't in that build.
  put('client/src/App.tsx', 'before')
  during = () => put('client/src/App.tsx', 'saved meanwhile')
  assert.deepEqual(await built(), only('client'))
  during = () => {}
  assert.deepEqual(await built(), only('client'), 'a file saved during the build')
  assert.deepEqual(await built(), none)

  // Nor is one saved and put back meanwhile: the build may hold what was there in between, the sources don't show it.
  const app = path.join(root, 'client/src/App.tsx')
  const undone: Array<[string, () => void]> = [
    ['put back', () => { put('client/src/App.tsx', 'broken'); put('client/src/App.tsx', 'the text') }],
    ['put back with its old time', () => {
      put('client/src/App.tsx', 'broken'); put('client/src/App.tsx', 'the text'); fs.utimesSync(app, 1, 1)
    }],
    ['a new file, removed', () => { put('client/src/New.tsx', ''); fs.rmSync(path.join(root, 'client/src/New.tsx')) }],
    ['renamed and back', () => { fs.renameSync(app, `${app}.x`); fs.renameSync(`${app}.x`, app) }],
  ]
  for (const [what, change] of undone) {
    put('client/src/App.tsx', 'the text')
    fs.rmSync(path.join(root, 'client/dist'), { recursive: true })
    during = change
    assert.deepEqual(await built(), only('client'), what)
    during = () => {}
    assert.deepEqual(await built(), only('client'), `${what}: built again`)
    assert.deepEqual(await built(), none, `${what}: then kept`)
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}

// This checkout: every folder and file named exists, package.json still builds each half as here, and TypeScript reads
// nothing for a half from anywhere else (Vite bundles the client's same files; its settings are all in client/).
for (const { from } of Object.values(HALVES)) for (const rel of from) assert.ok(fs.existsSync(rel), rel)
const { scripts } = JSON.parse(fs.readFileSync('package.json', 'utf8'))
const TSC = 'node node_modules/typescript/bin/tsc'
assert.equal(scripts['build:server'], `${TSC} -p server/tsconfig.json && node scripts/server-dist.mjs`)
assert.equal(scripts['build:client'], `${TSC} -p client/tsconfig.json && vite build --config client/vite.config.ts`)
assert.equal(scripts.build, 'npm run build:server && npm run build:client')
const tsc = path.join('node_modules', 'typescript', 'bin', 'tsc')
for (const [half, { from }] of Object.entries(HALVES)) {
  const r = spawnSync(process.execPath, [tsc, '-p', path.join(half, 'tsconfig.json'), '--listFilesOnly'],
    { encoding: 'utf8', maxBuffer: 2 ** 26 })
  const files = r.stdout.trim().split(/\r?\n/).map(f => path.relative(process.cwd(), f).replaceAll('\\', '/'))
  assert.ok(files.some(f => f.startsWith(`${half}/src/`)), r.stdout.slice(0, 300) + r.stderr)
  const outside = files.filter(f => !f.includes('node_modules/') && !from.some(rel => f.startsWith(`${rel}/`)))
  assert.deepEqual(outside, [], `${half}: read by its build, but not by e2e-build.mjs`)
}
console.log('e2e-build: all assertions passed')
