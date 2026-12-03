// The app's words for a tool that answers later: the run drawer's waiting line and status word
// (enrich-modal/waiting-line.ts), and the answer panel's job steps (answer-panel/answer-copy.ts), whose hold,
// final charge and refund show to the micro-dollar so they add up. Pure: no DB, no network.
import { waitingLine, waitingWord } from '../../client/src/components/enrich-modal/waiting-line'
import { stepCost, stepText } from '../../client/src/components/answer-panel/answer-copy'

let failures = 0
function check(label: string, cond: boolean, got?: unknown) {
  if (cond) console.log('ok  ', label)
  else { failures++; console.log('FAIL', label, got === undefined ? '' : JSON.stringify(got)) }
}

// --- The run drawer -------------------------------------------------------------------
const one = waitingLine({ status: 'pending', waitingForResults: 1 })
check('one row: it, its job', one === "1 row waiting for the provider's results: it is still working on its job."
  + ' Cubex checks on it now and then.', one)
const two = waitingLine({ status: 'running', waitingForResults: 2 })
check('two rows: them, their jobs', two === "2 rows waiting for the provider's results: it is still working on"
  + ' their jobs. Cubex checks on them now and then.', two)
check('no waiting line without waiting rows', waitingLine({ status: 'running', waitingForResults: 0 }) === null)
check('no waiting line once the run ended', waitingLine({ status: 'completed', waitingForResults: 1 }) === null)
check('a run whose rows wait says so, not "Starting"',
  waitingWord({ status: 'pending', waitingForResults: 1 }) === 'Waiting for results')
check('a run with nothing waiting keeps its own word', waitingWord({ status: 'pending', waitingForResults: 0 }) === null)

// --- The answer panel ------------------------------------------------------------------
const base = {
  toolId: 'mapsdata.web.scrape.job.start', callId: 'c1', originalCostUsd: null, httpStatus: 200, tregError: null,
  servedBy: 'mapsdata', servedVia: null, cached: false, replay: false, at: '', email: null, verdict: null,
  word: null, outcome: null, alreadyChecked: null,
}
const start = { ...base, attempt: 'j1', step: 'call' as const, costUsd: 0.0114 }
const settle = { ...base, attempt: 's1', step: 'settle' as const, costUsd: -0.0019, originalCostUsd: 0.0114 }
check("a job's start shows its hold to the micro-dollar", stepCost(start) === '$0.0114', stepCost(start))
check('the settle line adds up with it', stepText(settle, 'Maps') === 'Job finished: $0.0095 of the $0.0114 held',
  stepText(settle, 'Maps'))
check('what came back, to the micro-dollar', stepCost(settle) === '$0.0019 back', stepCost(settle))
const sync = { ...base, attempt: 't1', step: 'call' as const, costUsd: 0.0114 }
check('any other call keeps the usual rounding', stepCost(sync) === '$0.011', stepCost(sync))

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall answers-later client checks passed')
