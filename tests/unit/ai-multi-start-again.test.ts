// A structured AI start whose columns an AI column already fills (services/ai-run-start-multi.ts) is refused naming
// that column (runColumn): the caller most likely meant to run it on the rows it hasn't run. Agents are also told the
// run_columns call that does it (mcp/tools-run-start.ts runAgainCall), and that call is one run_columns takes. A clash
// with a plain column keeps the old words. On a stand-in for OpenRouter (ai-spend-kit.ts); nothing is processed.
import assert from 'node:assert/strict'
import { PRICED, startStandIn, world } from './ai-spend-kit'
import { passed } from './ends-on-its-own'

if (!process.env.DB_PATH) { console.error('Refusing to run without a throwaway DB_PATH set.'); process.exit(1) }

const stand = await startStandIn()
const w = await world()
const { db, uid, ok, sheetOf } = w
const { tokenStartAiRun } = await import('../../server/src/services/run-start-token')
const { runAgainCall } = await import('../../server/src/mcp/tools-run-start')
const { columnRunInputOf } = await import('../../server/src/services/column-run-input')
const { runColumns } = await import('../../server/src/services/column-run')
const { sheetBusyWith } = await import('../../server/src/lib/sheet-busy')
const idle = async (sid: string) => { while (sheetBusyWith(sid)) await new Promise(r => setTimeout(r, 5)) }
const caller = { userId: uid, tokenId: 'tok-again', scopes: new Set(['read', 'write', 'run']) }
const start = (sid: string, extra: Record<string, unknown> = {}) => tokenStartAiRun(caller, {
  sheet_id: sid, column_name: 'Fit score', prompt: 'Score /name', model: PRICED,
  output_columns: [{ column_name: 'Fit', type: 'number' }, { column_name: 'Why', type: 'string' }], ...extra,
})

await ok('starting the same structured AI column again names it, and agents get the call that runs it', async () => {
  const sid = sheetOf(4)
  const first = await start(sid, { target_row_ids: undefined })
  assert.ok('ok' in first && first.started, JSON.stringify(first))
  await idle(sid)

  const again = await start(sid)
  assert.ok('fail' in again, JSON.stringify(again))
  assert.equal(again.fail, 'conflict')
  assert.equal(again.runColumn, 'Fit score (Status)')
  assert.match(again.message, /^Column "Fit" is already filled by the AI column "Fit score \(Status\)"\. /)
  assert.match(again.message, /run it again instead of starting it anew/)

  // The words agents get, and the call in them is one run_columns takes (an estimate: nothing runs).
  const call = runAgainCall(sid, again.runColumn!)
  assert.equal(call, `To run it on the rows it hasn't run yet, call run_columns with sheet_id "${sid}", `
    + 'columns ["Fit score (Status)"] and mode "empty".')
  const input = columnRunInputOf({ columns: ['Fit score (Status)'], mode: 'empty' }, 'mcp')
  assert.ok(!('fail' in input), JSON.stringify(input))
  const est = await runColumns(uid, sid, input, { hasSecretsScope: false })
  assert.ok(!('fail' in est), JSON.stringify(est))
})

await ok('a clash with a column no AI column fills keeps the old words, with no run column', async () => {
  const sid = sheetOf(2)
  db.prepare('UPDATE sheets SET column_order = ? WHERE id = ?').run(JSON.stringify(['name', 'Why']), sid)
  const out = await start(sid)
  assert.ok('fail' in out, JSON.stringify(out))
  assert.equal(out.fail, 'conflict', out.message)
  assert.equal(out.runColumn, undefined)
  assert.match(out.message,
    /^Column "Why" collides with the existing column "Why"\. Use a different output column name/)
})

stand.close()
w.done()
console.log('ai-multi-start-again: ok')
passed()
