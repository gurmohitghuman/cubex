// The row texts of tools that answer later fit the cell (lib/enrich-cells.ts cuts a reason past MAX_REASON_CELL
// characters), so what the row says to do next is never cut off: a job that ended, failed or can't be found, results
// that didn't come (a file host's long error is cut before "A rerun asks again", never after), and a waterfall that
// can't wait for one.
import assert from 'node:assert/strict'
import cellsMod from '../../server/src/lib/enrich-cells'
import pendingMod from '../../server/src/lib/enrich-routed-pending'
const { MAX_REASON_CELL, failedCell } = cellsMod as typeof import('../../server/src/lib/enrich-cells')
const { ROUTED_PENDING } = pendingMod as typeof import('../../server/src/lib/enrich-routed-pending')
const { EXPIRED } = await import('../../server/src/services/enrich-async-jobs')
const { GONE, UNREADABLE, failedJob } = await import('../../server/src/services/enrich-async-follow')
const { NO_DEST, NO_SHEET, READ_AGAIN, retryText } = await import('../../server/src/services/enrich-async-results')
const { NO_JOB } = await import('../../server/src/services/enrich-async-step')

const kept = ' A rerun asks again; the job is kept, at no new charge.'
const texts: Record<string, string> = {
  EXPIRED, GONE, UNREADABLE, NO_DEST, NO_SHEET, NO_JOB, ROUTED_PENDING,
  failed: failedJob(null), failedWord: failedJob('W'.repeat(80)),
  readAgain: retryText(READ_AGAIN),
  resultsTool: retryText("The provider's results tool answered 502."),
  noLink: retryText("The provider's answer gave no file link."),
  fileHost: retryText("The provider's file host answered 404 for the results file."),
  fileLong: retryText(`The results file couldn't be read (${'x'.repeat(160)}).`),
}
for (const [name, text] of Object.entries(texts)) {
  assert.ok(text.length <= MAX_REASON_CELL, `${name}: ${text.length} characters`)
  assert.equal(failedCell(text), `❌ ${text}`, `${name}: shown whole`)
}
assert.equal(UNREADABLE, `treg couldn't read the job's status after several tries.${kept}`)
assert.equal(texts.readAgain, `treg couldn't read the finished job again.${kept}`)
assert.equal(GONE, "treg can't find the provider's job anymore. A rerun starts a new job, charged again.")
assert.ok(texts.fileLong.endsWith(`…${kept}`), 'a long error is cut before what to do next')
console.log(`all enrich-async-words checks passed (${Object.keys(texts).length} texts)`)
