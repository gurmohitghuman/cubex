// The AI Column drawer reads its run every second and shows the last few results, so it asks for those only:
// GET /api/ai/runs/:id?last=N answers the N results furthest down the sheet, in row order, each one as the whole
// read gives it, with the same run and spend beside them. Without `last`, or with a value that isn't a whole
// number from 1 to AI_RUN_LAST_RESULTS_MAX, it answers every result, as it always did. The client asks for exactly
// the results the drawer shows.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import type { AddressInfo } from 'node:net'
import cookieParser from 'cookie-parser'
import express from 'express'
import { v4 as uuid } from 'uuid'
import { undoKit } from './run-undo-kit'
import authMod from '../../server/src/lib/auth'
import constantsMod from '../../server/src/lib/constants-ai'
import readRoutesMod from '../../server/src/routes/ai-read'
import timeoutsMod from '../../server/src/lib/server-timeouts'
import { RUN_RESULTS_SHOWN } from '../../client/src/lib/constants'
const { signToken } = authMod as typeof import('../../server/src/lib/auth')
const { AI_RUN_LAST_RESULTS_MAX } = constantsMod as typeof import('../../server/src/lib/constants-ai')
const { applyServerTimeouts } = timeoutsMod as typeof import('../../server/src/lib/server-timeouts')
const readRoutes = ((readRoutesMod as any).default ?? readRoutesMod) as express.Router

const { db, uid, ok, sheet, done } = undoKit('ai-run-last-results')

const app = express()
app.use(cookieParser())
app.use('/api/ai', readRoutes)
const server = app.listen(0)
applyServerTimeouts(server)
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
const cookie = `cubex_session=${signToken({ userId: uid, sessionEpoch: 0 })}`
const read = async (id: string, query = '') => {
  const res = await fetch(`${base}/ai/runs/${id}${query}`, { headers: { cookie } })
  return { status: res.status, body: await res.json() as any }
}
const rowsOf = (body: any): number[] => body.results.map((r: any) => r.row_index)

// A run with a result for each of ROWS rows, written in the order rows finish, not the sheet's.
const ROWS = AI_RUN_LAST_RESULTS_MAX + 30
const run = uuid()
db.prepare(`INSERT INTO ai_runs (id,sheet_id,user_id,column_name,prompt,status,total_rows,processed_rows)
  VALUES (?,?,?,'Answer','p','running',?,?)`)
  .run(run, sheet([{ Name: 'Ada' }], ['Name', 'Answer']), uid, ROWS + 1, ROWS)
const insert = db.prepare(`INSERT INTO ai_results (id,run_id,user_id,row_index,output_value,status,cost_usd)
  VALUES (?,?,?,?,?,'completed',0.001)`)
for (let i = 0; i < ROWS; i++) {
  const row = (i * 7) % ROWS
  insert.run(uuid(), run, uid, row, `answer ${row}`)
}
const every = Array.from({ length: ROWS }, (_, i) => i)
const whole = await read(run)

await ok('without last: every result, in row order', () => {
  assert.equal(whole.status, 200)
  assert.deepEqual(rowsOf(whole.body), every)
})

await ok('last=N: the N furthest down, in row order, the same results, run and spend as the whole read', async () => {
  for (const n of [1, 5, AI_RUN_LAST_RESULTS_MAX]) {
    const { status, body } = await read(run, `?last=${n}`)
    assert.equal(status, 200)
    assert.deepEqual(body.results, whole.body.results.slice(-n), `last=${n}`)
    assert.deepEqual([body.run, body.spend], [whole.body.run, whole.body.spend])
  }
})

await ok('a last that is no whole number from 1 to the most: every result, as without it', async () => {
  const bad = ['', '0', '-5', '2.5', '1e1', 'five', '5%20', '%205', `${AI_RUN_LAST_RESULTS_MAX + 1}`, '100000',
    '5&last=6']
  for (const value of bad) {
    const { status, body } = await read(run, `?last=${value}`)
    assert.equal(status, 200, `last=${value}`)
    assert.deepEqual(rowsOf(body), every, `last=${value}`)
  }
})

// Read as text: the client's API files import by '@/', which only Vite resolves.
const client = (file: string) => fs.readFileSync(new URL(`../../client/src/${file}`, import.meta.url), 'utf8')
await ok("the drawer's read asks for the results it shows, no more, and the server takes that number", async () => {
  const call = client('utils/api/ai-http.ts').split('\n').find(l => l.includes('api.get(`/ai/runs/${id}`')) ?? ''
  assert.match(call, /params: \{ last: RUN_RESULTS_SHOWN \}/)
  assert.match(client('components/ai-modal/RunStep.tsx'), /runResults\.slice\(-RUN_RESULTS_SHOWN\)/)
  const { body } = await read(run, `?last=${RUN_RESULTS_SHOWN}`)
  assert.deepEqual(rowsOf(body), every.slice(-RUN_RESULTS_SHOWN))
})

server.close()
done()
