// CI doesn't test the same code twice (.github/scripts/ci-tested.mjs, ci.yml): which earlier run counts as having
// passed on this exact code, that any doubt means testing, and that ci.yml writes the note the script looks for only
// after every part passed. The script runs here in this checkout, against a stand-in for GitHub's API. The lines of
// ci.yml that decide whether untested code can pass are written out below: a change to one is made here too, on
// purpose. A release always tests.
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
const goodRun = {
  path: '.github/workflows/ci.yml', status: 'completed', conclusion: 'success', html_url: URL_OK,
  head_commit: { tree_id: TREE },
}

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
    { conclusion: 'failure' }, { conclusion: 'cancelled' }, { head_commit: { tree_id: 'b'.repeat(40) } },
    { head_commit: null },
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
    : [200, { ...goodRun, head_commit: { tree_id: own } }])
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

const read = (...at: string[]) => fs.readFileSync(path.join('.github', 'workflows', ...at), 'utf8')
  .split('\n').filter(line => !/^ *#/.test(line)).join('\n')
const count = (text: string, part: string) => text.split(part).length - 1

await test('ci.yml: the first job looks at the code being tested, and says only what the script found', () => {
  assert.equal(count(read('ci.yml'), `  tested:
    name: Already tested?
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
      actions: read # the list of earlier runs' artifacts
    outputs:
      passed: \${{ steps.find.outputs.passed }}
      run: \${{ steps.find.outputs.run }}
      tree: \${{ steps.find.outputs.tree }}
    steps:
      - name: Check out code
        uses: actions/checkout@v5
        with:
          ref: \${{ inputs.ref }}

      - name: Look for a passed run of this exact code
        id: find
        env:
          GH_TOKEN: \${{ github.token }}
        run: node .github/scripts/ci-tested.mjs
`), 1)
})

await test('ci.yml: the tests run unless a passed run was found, and always for a release', () => {
  const ci = read('ci.yml')
  for (const [name, os_] of [['Linux', 'ubuntu-latest'], ['Windows', 'windows-latest']]) {
    assert.equal(count(ci, `    name: ${name}
    uses: ./.github/workflows/checks.yml
    with:
      os: ${os_}
      ref: \${{ inputs.ref }}
    needs: tested
    if: \${{ !cancelled() && (inputs.ref != '' || needs.tested.outputs.passed != 'true') }}
`), 1, name)
  }
  // Only the Release workflow passes a ref, and it does.
  assert.ok(read('release.yml').includes(`    uses: ./.github/workflows/ci.yml
    permissions:
      contents: read
      actions: read # asked for by CI's first job; a release tests whatever that job finds
    with:
      ref: \${{ needs.resolve.outputs.sha }}
`))
  const callers = fs.readdirSync(path.join('.github', 'workflows')).filter(f => /uses: .*\/ci\.yml/.test(read(f)))
  assert.deepEqual(callers, ['release.yml'])
})

await test('ci.yml: a skipped part passes only when a run was found, never for a release', () => {
  const ci = read('ci.yml')
  for (const [job, name, says] of [
    ['linux', 'Typecheck + Unit tests + Build', 'Linux'],
    ['windows', 'Typecheck + Unit tests + Build (Windows)', 'Windows'],
  ]) {
    assert.equal(count(ci, `  ${job}-result:
    name: ${name}
    needs: [tested, ${job}]
    if: \${{ always() }}
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: Every ${says} part passed
        env:
          RESULT: \${{ needs.${job}.result }}
          PASSED: \${{ inputs.ref == '' && needs.tested.outputs.passed }}
          RUN: \${{ needs.tested.outputs.run }}
        run: |
          if [ "$PASSED" = true ] && [ "$RESULT" = skipped ]; then
            echo "Not run again: this exact code passed in $RUN"
            exit 0
          fi
          echo "Typecheck, build and the 3 unit test runners on ${says}: $RESULT"
          test "$RESULT" = success
`), 1, name)
  }
  // A step or job allowed to fail would count as passed.
  for (const f of ['ci.yml', 'checks.yml']) assert.doesNotMatch(read(f), /continue-on-error/, f)
})

await test('ci.yml notes a tree only after both platforms passed on it, for 7 days, and not for a release', () => {
  const ci = read('ci.yml')
  assert.equal(count(ci, `    needs: [tested, linux, windows]
    if: >-
      \${{ inputs.ref == '' && needs.tested.outputs.tree != ''
      && needs.linux.result == 'success' && needs.windows.result == 'success' }}
`), 1)
  assert.equal(count(ci, '          name: ci-passed-${{ needs.tested.outputs.tree }}\n'), 1)
  assert.equal(count(ci, '          retention-days: 7\n'), 1)
})

console.log('ci-tested: all passed')
