// CI doesn't test the same code twice (.github/scripts/ci-tested.mjs, ci.yml): which earlier run counts as having
// passed on this exact code, that any doubt means testing, and that ci.yml writes the note the script looks for only
// after every part passed. The script runs here in this checkout, against a stand-in for GitHub's API.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { artifactName, passedRun } from '../../.github/scripts/ci-tested.mjs'

async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn()
  console.log(`  ok - ${name}`)
}

const TREE = 'a'.repeat(40)
const URL_OK = 'https://github.example/runs/7'
const artifact = (over = {}, from = {}) => ({
  name: artifactName(TREE), expired: false, workflow_run: { id: 7, repository_id: 1, head_repository_id: 1, ...from },
  ...over,
})
const goodRun = { path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success', html_url: URL_OK }

await test('a finished, successful CI run of this repository that noted this tree counts', async () => {
  assert.equal(await passedRun([artifact()], async () => goodRun, TREE), URL_OK)
  // One that doesn't count is passed over, not the end of the search.
  assert.equal(await passedRun([artifact({ expired: true }), artifact()], async () => goodRun, TREE), URL_OK)
})

await test('nothing else counts: another tree, an expired note, a fork, another workflow, a failed run', async () => {
  const never = async () => { throw new Error('its run is never read') }
  for (const a of [
    artifact({ name: artifactName('b'.repeat(40)) }), artifact({ expired: true }), artifact({ expired: undefined }),
    artifact({}, { head_repository_id: 2 }), artifact({}, { repository_id: undefined, head_repository_id: undefined }),
    artifact({ workflow_run: null }), null,
  ]) assert.equal(await passedRun([a], never, TREE), null, JSON.stringify(a))
  for (const over of [
    { path: '.github/workflows/e2e.yml' }, { path: undefined }, { status: 'in_progress', conclusion: null },
    { conclusion: 'failure' }, { conclusion: 'cancelled' },
  ]) {
    const run = { ...goodRun, ...over }
    assert.equal(await passedRun([artifact()], async () => run, TREE), null, JSON.stringify(over))
  }
  assert.equal(await passedRun([artifact()], async () => null, TREE), null)
  for (const none of [[], undefined, null]) assert.equal(await passedRun(none, never, TREE), null)
})

// The script as ci.yml runs it, on this checkout's own tree, with GitHub's API answered here.
const own = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim()
let answer: (url: string) => [number, unknown] = () => [500, {}]
const asked: string[] = []
const server = http.createServer((req, res) => {
  asked.push(req.url ?? '')
  const [status, body] = answer(req.url ?? '')
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
})
await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-tested-'))
const script = async (attempt = '1') => {
  asked.length = 0
  const file = path.join(dir, 'output')
  fs.writeFileSync(file, '')
  const env = { ...process.env, GITHUB_API_URL: api, GITHUB_REPOSITORY: 'o/r', GH_TOKEN: 'none', GITHUB_OUTPUT: file,
    GITHUB_RUN_ATTEMPT: attempt }
  const child = spawn(process.execPath, ['.github/scripts/ci-tested.mjs'], { env, stdio: 'ignore' })
  const code = await new Promise(resolve => { child.on('exit', resolve) })
  assert.equal(code, 0)
  return Object.fromEntries(fs.readFileSync(file, 'utf8').trim().split('\n').map(l => l.split(/=(.*)/s).slice(0, 2)))
}

await test('the script tells ci.yml the run that passed on the checked-out tree', async () => {
  answer = url => (url.includes('/artifacts') ? [200, { artifacts: [artifact({ name: artifactName(own) })] }]
    : [200, goodRun])
  assert.deepEqual(await script(), { tree: own, passed: 'true', run: URL_OK })
  const list = `/repos/o/r/actions/artifacts?per_page=20&name=ci-passed-${own}`
  assert.deepEqual(asked, [list, '/repos/o/r/actions/runs/7'])
})

await test('it says to test when there is no such run, when GitHub refuses, and on "Re-run all jobs"', async () => {
  const no = { tree: own, passed: 'false', run: '' }
  answer = () => [200, { artifacts: [] }]
  assert.deepEqual(await script(), no)
  answer = () => [403, { message: 'Resource not accessible by integration' }]
  assert.deepEqual(await script(), no)
  answer = url => (url.includes('/artifacts') ? [200, { artifacts: [artifact({ name: artifactName(own) })] }]
    : [502, {}])
  assert.deepEqual(await script(), no)
  answer = () => { throw new Error('a re-run never asks') }
  assert.deepEqual(await script('2'), no)
  assert.deepEqual(asked, [])
})
server.close()
fs.rmSync(dir, { recursive: true, force: true })

await test('ci.yml notes a tree only after both platforms passed, and lets a part be skipped only for that', () => {
  const ci = fs.readFileSync(path.join('.github', 'workflows', 'ci.yml'), 'utf8')
  assert.ok(ci.includes("    needs: [tested, linux, windows]\n    if: ${{ needs.tested.outputs.tree != '' && "
    + "needs.linux.result == 'success' && needs.windows.result == 'success' }}\n"))
  assert.ok(ci.includes('          name: ci-passed-${{ needs.tested.outputs.tree }}\n'))
  assert.ok(ci.includes('          retention-days: 7\n'))
  assert.equal(ci.split('          if [ "$PASSED" = true ] && [ "$RESULT" = skipped ]; then\n').length, 3)
  // The Release workflow calls ci.yml: without this grant GitHub refuses to start the whole release.
  const release = fs.readFileSync(path.join('.github', 'workflows', 'release.yml'), 'utf8')
  assert.ok(release.includes('    uses: ./.github/workflows/ci.yml\n    permissions:\n      contents: read\n'
    + '      actions: read '))
})

console.log('ci-tested: all passed')
