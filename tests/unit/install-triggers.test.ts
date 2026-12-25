// The install tests (install-unix.yml, install-windows.yml) run on changes to scripts/, except the test runners' own
// (unit-*.mjs, e2e-*.mjs), which no install or update runs. Checked here: the workflows leave out exactly those,
// after 'scripts/**' as GitHub needs, and nothing an install, an update or an image build runs names one of them, so
// a script that becomes part of an install can't lose its install tests.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const LEFT_OUT = /^(unit|e2e)-.*\.mjs$/
const scripts = fs.readdirSync('scripts')
const testScripts = scripts.filter(f => LEFT_OUT.test(f))
assert.ok(testScripts.includes('unit-tests.mjs') && testScripts.includes('e2e-harness.mjs'), testScripts.join(' '))

for (const name of ['install-unix.yml', 'install-windows.yml']) {
  const text = fs.readFileSync(path.join('.github', 'workflows', name), 'utf8')
  const lists = [...text.matchAll(/^ {4}paths:\n((?: {6}.*\n)+)/gm)]
    .map(m => m[1].split('\n').map(l => l.trim()).filter(l => l.startsWith('- ')))
    .map(list => list.map(l => l.slice(2).replace(/'/g, '')))
  assert.equal(lists.length, 2, `${name}: the paths of pull requests and of pushes`)
  assert.deepEqual(lists[0], lists[1], `${name}: the same for both`)
  const at = lists[0].indexOf('scripts/**')
  assert.ok(at >= 0, `${name}: scripts/**`)
  // A later pattern wins on GitHub, so what is left out comes after what is taken in, and is nothing else.
  assert.deepEqual(lists[0].filter(p => p.startsWith('!')), ['!scripts/unit-*.mjs', '!scripts/e2e-*.mjs'])
  assert.deepEqual(lists[0].slice(at + 1, at + 3), ['!scripts/unit-*.mjs', '!scripts/e2e-*.mjs'])
  for (const p of ['bin/**', 'package.json', 'package-lock.json', '.npmrc', `.github/workflows/${name}`]) {
    assert.ok(lists[0].includes(p), `${name}: ${p}`)
  }
}

// Everything an install, an update, a release archive or a Docker image runs: the installers, the launcher, the other
// scripts, and the npm scripts they call (and those npm runs by itself on an install). release.sh is for cutting a
// release, on a maintainer's machine.
const npm = JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts as Record<string, string>
const tests = ['test:unit', 'e2e', 'e2e:all']
const ran: Array<[string, string]> = [
  ...['install.sh', 'install.ps1', 'Dockerfile', '.github/workflows/install-unix.yml',
    '.github/workflows/install-windows.yml', '.github/workflows/install-dist.yml', 'client/vite.config.ts',
    ...fs.readdirSync('bin').map(f => `bin/${f}`),
    ...scripts.filter(f => !LEFT_OUT.test(f) && f !== 'release.sh').map(f => `scripts/${f}`),
  ].map((f): [string, string] => [f, fs.readFileSync(f, 'utf8').replace(/^ +- '!?scripts\/.*'\n/gm, '')]),
  ...Object.entries(npm).filter(([name]) => !tests.includes(name))
    .map(([name, line]): [string, string] => [`npm run ${name}`, line]),
]
for (const [what, text] of ran) {
  for (const script of testScripts) assert.ok(!text.includes(script), `${what} names scripts/${script}`)
  for (const name of tests) {
    assert.ok(!new RegExp(`\\bnpm\\b[^\\n;&|]* ${name}(?![\\w:-])`).test(text), `${what} runs ${name}`)
  }
}
console.log('install-triggers: all assertions passed')
