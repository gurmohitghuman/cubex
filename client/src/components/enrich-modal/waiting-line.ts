// The run drawer's line for a tool that answers later (RunStep, TestStep).
import { plural } from '../../lib/utils'
import type { EnrichRunStatus } from '../../utils/api'

// A tool that answers later: rows whose job is still going at the provider.
export function waitingLine(s: Pick<EnrichRunStatus, 'status' | 'waitingForResults'>): string | null {
  const n = s.waitingForResults ?? 0
  if (n === 0 || (s.status !== 'pending' && s.status !== 'running')) return null
  const [jobs, them] = n === 1 ? ['its job', 'it'] : ['their jobs', 'them']
  return `${plural(n, 'row')} waiting for the provider's results: it is still working on ${jobs}.`
    + ` Cubex checks on ${them} now and then.`
}

// The run's status word while rows wait for a job (RunStep): the run started them, so not "Starting".
export const waitingWord = (s: Pick<EnrichRunStatus, 'status' | 'waitingForResults'>): string | null =>
  (waitingLine(s) ? 'Waiting for results' : null)
