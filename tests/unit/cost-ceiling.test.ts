// The cost ceiling's rule (lib/cost-ceiling.ts) and what run_ai_column reads
// from its estimate (services/run-start-ceiling.ts): over the ceiling a start
// goes ahead and the estimate notes it may pause (counting one row's most on
// top, which the run's spend limit needs); refused only when the ceiling can't
// hold one row of what runs first, or something has no price without
// allow_unpriced; no ceiling at all; the arguments refused as sent; the view;
// spend_limit_usd and max_cost_usd giving the run's limit (the lower one); and
// the idempotency hash, unchanged when they are unset (keys from before still
// replay) and different when they are set.
import assert from 'node:assert/strict'
import ceilingMod from '../../server/src/lib/cost-ceiling'
import startMod from '../../server/src/services/run-start-ceiling'
import ledgerMod from '../../server/src/lib/run-idempotency'
const {
  ceilingArgsOf, ceilingNote, ceilingProblem, ceilingView, money, moneyUp, usdLimitOf, CAMEL, roundUsd, roundUsdUp,
} =
  ceilingMod as typeof import('../../server/src/lib/cost-ceiling')
const { aiCeilingFigures, aiRunLimitsOf, aiRunRequestHash } =
  startMod as typeof import('../../server/src/services/run-start-ceiling')
const { runRequestHash } = ledgerMod as typeof import('../../server/src/lib/run-idempotency')

const ok = (label: string) => console.log('ok  ', label)
const c = (maxCostUsd: number | null, allowUnpriced = false) => ({ maxCostUsd, allowUnpriced })

// --- Four decimals: a high end rounds up --------------------------------------------
// Six calls at $0.00014 are $0.00084: to the nearest that showed $0.0008, and the step's spend limit stopped it one
// row short (a paid check, 2026-12-02). Up, it is $0.0009, never less than the cost.
assert.equal(roundUsdUp(6 * 0.00014), 0.0009)
assert.equal(roundUsd(6 * 0.00014), 0.0008)
// Float noise doesn't push an exact amount up a step: 7 x $0.0001 is 0.0007000000000000001 in floats.
assert.equal(roundUsdUp(7 * 0.0001), 0.0007)
assert.equal(roundUsdUp(0.1 + 0.2), 0.3)
assert.equal(roundUsdUp(0), 0)
assert.equal(roundUsdUp(0.04606), 0.0461)
for (const usd of [0.00001, 0.000231, 0.0069, 0.03841, 1.23456, 12.0000001]) {
  assert.ok(roundUsdUp(usd) >= usd - 1e-12, `${usd}`)
}
ok('a high end rounds up to four decimals, never below the cost; a low end to the nearest')

// --- The rule -------------------------------------------------------------------
assert.equal(ceilingProblem({ highUsd: 0.5, unpriced: [] }, c(1)), null)
assert.equal(ceilingProblem({ highUsd: 1, unpriced: [] }, c(1)), null)
// Alike to the micro-dollar is alike (float noise in a sum isn't over).
assert.equal(ceilingProblem({ highUsd: 0.1 + 0.2, unpriced: [] }, c(0.3)), null)
ok('under or equal to the ceiling: no problem')

// Over the ceiling it still starts: no problem, and the estimate's note says it may pause there.
assert.equal(ceilingProblem({ highUsd: 1.25, unpriced: [] }, c(1)), null)
assert.match(ceilingNote({ highUsd: 1.25, unpriced: [] }, c(1)) ?? '',
  /could cost up to \$1\.25, more than the \$1\.00 ceiling \(max_cost_usd\): it starts, and pauses where/)
assert.match(ceilingNote({ highUsd: 0.00002, unpriced: [] }, c(0.000001)) ?? '', /\$0\.00002.*\$0\.000001/)
assert.equal(ceilingNote({ highUsd: 1, unpriced: [] }, c(1)), null)
// No known price, let in: alone it stops at the ceiling; beside a priced step or another like it, at its part. How far
// spend can pass that has no size here: up to 100 rows can be out at once.
const open = (highUsd: number, ...unpriced: string[]) => ceilingNote({ highUsd, unpriced }, c(1, true)) ?? ''
assert.equal(open(0, 'A'), 'No price is known for "A", so it may pause before its last rows: it stops once what was '
  + 'billed reaches the $1.00 ceiling (max_cost_usd), and can pass that by what the rows out at that moment cost.')
assert.match(open(0, 'A', 'B'), /last rows: it stops once what was billed reaches what is left for it of the \$1\.00 /)
assert.match(open(0.2, 'A'), /rows, or not start if the priced ones use the ceiling up: .* what is left for it of /)
assert.equal(ceilingNote({ highUsd: 0, unpriced: ['A'] }, c(1)), null)
ok('over the ceiling, also below a cent: it starts, and the note says both amounts')

// The run's spend limit starts a row only while its most fits: the note counts one row's most on top.
assert.equal(ceilingNote({ highUsd: 0.05, unpriced: [], rowMostUsd: 0.12 }, c(0.17)), null)
assert.match(ceilingNote({ highUsd: 0.05, unpriced: [], rowMostUsd: 0.12 }, c(0.1)) ?? '',
  /could cost up to \$0\.17, more than the \$0\.10 ceiling/)
assert.equal(moneyUp(0.0104), '$0.011')
assert.equal(moneyUp(0.1693), '$0.17')
assert.equal(moneyUp(12.341), '$12.35')
assert.equal(moneyUp(0.000001), '$0.000001')
ok("one row's most on top: the note counts it")

// Too low for one row of what runs first: nothing could run, so it is refused, saying what to raise it to.
assert.equal(ceilingProblem({ highUsd: 0.05, unpriced: [], rowMostUsd: 0.12, minStartUsd: 0.12 }, c(0.1)),
  'One row could cost up to $0.12, more than the $0.10 ceiling (max_cost_usd), so nothing could run. Raise '
    + 'max_cost_usd to at least $0.12.')
assert.equal(ceilingProblem({ highUsd: 5, unpriced: [], minStartUsd: 0.012 }, c(0.012)), null)
assert.match(ceilingProblem({ highUsd: 5, unpriced: [], minStartUsd: 0.0104 }, c(0.01)) ?? '', /at least \$0\.011\./)
ok('a ceiling under one row of what runs first: refused, with the amount to raise it to (rounded up)')

const unpriced = ceilingProblem({ highUsd: 0.1, unpriced: ['Fit (Output)', 'Email'] }, c(1))
assert.match(unpriced ?? '', /No price is known for "Fit \(Output\)" and "Email".*allow_unpriced: true/)
assert.equal(ceilingProblem({ highUsd: 0.1, unpriced: ['Fit (Output)'] }, c(1, true)), null)
const both = ceilingProblem({ highUsd: 2, unpriced: ['x'], minStartUsd: 1.5 }, c(1)) ?? ''
assert.ok(both.includes('more than the $1.00 ceiling') && both.includes('No price is known for "x"'))
ok('something with no price: refused unless allow_unpriced, and both reasons said together')

assert.equal(ceilingProblem({ highUsd: 1e9, unpriced: ['x'] }, c(null)), null)
assert.equal(ceilingProblem({ highUsd: 1e9, unpriced: ['x'] }, c(null, true)), null)
assert.deepEqual(ceilingView({ highUsd: 1e9, unpriced: ['x'] }, c(null)), {})
ok('no ceiling: nothing is checked, allow_unpriced does nothing, the estimate adds nothing')

assert.deepEqual(ceilingView({ highUsd: 2, unpriced: [] }, c(1)),
  { max_cost_usd: 1, over_ceiling: false, ceiling_problem: null, ceiling_note: ceilingNote({ highUsd: 2, unpriced: [] },
    c(1)) })
const refusedView = ceilingView({ highUsd: 2, unpriced: [], minStartUsd: 1.5 }, c(1))
assert.equal(refusedView.over_ceiling, true)
assert.equal(refusedView.ceiling_note, null, 'no "it starts" note beside a refusal')
assert.deepEqual(ceilingView({ highUsd: 0.5, unpriced: [] }, c(1)),
  { max_cost_usd: 1, over_ceiling: false, ceiling_problem: null, ceiling_note: null })
assert.match(ceilingProblem({ highUsd: 2, unpriced: ['x'], minStartUsd: 1.5 }, c(1), CAMEL) ?? '',
  /\(maxCostUsd\).*allowUnpriced: true/)
ok('an estimate says over_ceiling and ceiling_problem when refused, ceiling_note when it may pause; app names too')

// --- The arguments ----------------------------------------------------------------
for (const bad of [0, -1, 'ten', Number.NaN, 2_000_000, true]) {
  assert.ok('error' in ceilingArgsOf(bad, undefined), `max_cost_usd ${String(bad)}`)
  assert.ok('error' in usdLimitOf(bad, 'spend_limit_usd'), `spend_limit_usd ${String(bad)}`)
}
assert.ok('error' in ceilingArgsOf(1, 'yes'))
assert.deepEqual(ceilingArgsOf(undefined, undefined), { maxCostUsd: null, allowUnpriced: false })
assert.deepEqual(ceilingArgsOf(0.5, 'true'), { maxCostUsd: 0.5, allowUnpriced: true })
assert.match((ceilingArgsOf(0, undefined, CAMEL) as { error: string }).error, /^maxCostUsd must be/)
ok('max_cost_usd and spend_limit_usd: more than $0 and at most $1,000,000; allow_unpriced true or false')

assert.equal(money(0), '$0.00')
assert.equal(money(12.5), '$12.50')
assert.equal(money(0.00042), '$0.00042')
assert.equal(money(0.000001), '$0.000001')
assert.equal(money(0.0000001), '$0.0000001')
ok('money never shows a real amount as $0.00')

// --- run_ai_column's limits ---------------------------------------------------------
type Limits = Exclude<ReturnType<typeof aiRunLimitsOf>, { error: string }>
const limits = (a: Record<string, unknown>) => aiRunLimitsOf(a) as Limits
assert.equal(limits({}).spendLimitUsd, null)
assert.equal(limits({}).any, false)
assert.equal(limits({ max_cost_usd: 2 }).spendLimitUsd, 2)
assert.equal(limits({ spend_limit_usd: 3 }).spendLimitUsd, 3)
assert.equal(limits({ spend_limit_usd: 3, max_cost_usd: 2 }).spendLimitUsd, 2)
assert.equal(limits({ spend_limit_usd: 1, max_cost_usd: 2 }).spendLimitUsd, 1)
assert.ok('error' in aiRunLimitsOf({ spend_limit_usd: 0 }))
ok('the run\'s hard limit is max_cost_usd or spend_limit_usd, the lower of the two')

const est = (over: Record<string, unknown>) => ({
  rows_to_process: 3, model: 'm/x', pricing_available: true, estimated_cost_usd: { low: 0.1, high: 0.2 },
  per_row_usd: null, row_most_usd: 0.12, web_fees_usd: null, web_search: null, basis: 'history', note: '',
  assumptions: { avg_input_tokens: 1, input_tokens: { low: 1, high: 1 }, output_tokens: { low: 1, high: 1 },
    sampled_rows: 1, history_rows: 0 }, ...over,
}) as never
assert.deepEqual(aiCeilingFigures(est({})), { highUsd: 0.2, unpriced: [], rowMostUsd: 0.12, minStartUsd: 0.12 })
assert.deepEqual(aiCeilingFigures(est({ estimated_cost_usd: null, pricing_available: false, row_most_usd: null })),
  { highUsd: 0, unpriced: ['m/x'], rowMostUsd: 0, minStartUsd: 0 })
assert.deepEqual(aiCeilingFigures(est({ web_search: { price_per_search_usd: null } })),
  { highUsd: 0.2, unpriced: ['web search'], rowMostUsd: 0.12, minStartUsd: 0.12 })
assert.deepEqual(aiCeilingFigures(est({ web_search: { price_per_search_usd: null }, basis: 'measured' })),
  { highUsd: 0.2, unpriced: [], rowMostUsd: 0.12, minStartUsd: 0.12 })
ok("an AI estimate: a model with no price, or search fees neither priced nor measured, is unpriced; a row's most")

// --- The idempotency hash -----------------------------------------------------------
const a = { sheet_id: 's1', column_name: 'Fit', prompt: 'Rate /name', model: 'm/x', webhook_id: 'w1' }
const parsed = { useOpenRouterWebSearch: false, useWebFetch: false, search: null, runIf: 'x is "y"' }
// What run-start-token.ts hashed before these fields existed.
const before = runRequestHash('ai_run', {
  sheet_id: 's1', column_name: a.column_name, prompt: a.prompt, system_prompt: undefined, model: a.model,
  concurrency: undefined, output_columns: undefined, target_row_ids: undefined, temperature: undefined,
  max_chars: undefined, web_search: false, web_fetch: false, run_if: parsed.runIf, webhook_id: 'w1',
})
const hash = (extra: Record<string, unknown>) => aiRunRequestHash('s1', { ...a, ...extra }, parsed, limits(extra))
assert.equal(hash({}), before)
assert.equal(hash({ allow_unpriced: false }), before)
// Without max_cost_usd it does nothing, so a retry that drops it is the same call.
assert.equal(hash({ allow_unpriced: true }), before)
const capped = hash({ max_cost_usd: 1 })
assert.notEqual(capped, before)
assert.notEqual(hash({ max_cost_usd: 2 }), capped)
assert.notEqual(hash({ max_cost_usd: 1, allow_unpriced: true }), capped)
assert.equal(hash({ max_cost_usd: 1, allow_unpriced: 'false' }), capped)
assert.notEqual(hash({ spend_limit_usd: 1 }), before)
assert.notEqual(hash({ spend_limit_usd: 1 }), capped)
ok('the ledger hash: unchanged without them; max_cost_usd, spend_limit_usd, and allow_unpriced with a ceiling count')
