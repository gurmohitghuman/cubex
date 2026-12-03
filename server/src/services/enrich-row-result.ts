// One enrichment row's result before it is written (services/enrich-row.ts): its cells, its stored answer, what
// it cost, and a list job's results. Shared with the verified email loop and tools that answer later.
import { answerCells, listAnswerCells } from '../lib/enrich-outcome';
import { trimAnswer } from '../lib/answer-trim';
import type { RowCells } from '../lib/enrich-cells';
import type { TregMeta } from '../lib/treg-meta';
import type { EnrichRunConfig } from '../lib/enrich-run-config';
import type { ReusedFrom } from '../lib/enrich-reuse-key';

// What a row produced: cells to write, or nothing (the run stopped). A list
// job's results (items) are journaled with them, to become rows elsewhere.
// copied: the answer of another row of this run; reused: an earlier run's.
// answered: a list job's call answered (results or none), so the row's
// earlier rows are replaced, by nothing when it had none.
export interface RowResult {
  cells: RowCells; stored: unknown; costMicro: number; items?: unknown[]; answered?: boolean; copied?: boolean;
  reused?: boolean;
}

// An answer as the row's cells: outputs, or a list job's results.
export function answered(
  config: EnrichRunConfig, routed: boolean, body: unknown, meta: TregMeta, sameAsRow: number | null,
  costMicro: number, reusedFrom: ReusedFrom | null = null,
): RowResult {
  const e = config.enrichment;
  const copied = sameAsRow !== null;
  if (e.list) {
    const { cells, items, answered: did } = listAnswerCells({
      routed, body, meta, providerNames: e.providerNames, list: e.list, mapping: config.responseMapping, sameAsRow,
      reusedFrom,
    });
    return { cells, stored: trimAnswer(cells.answer, routed), costMicro, items, answered: did, copied };
  }
  const cells = answerCells({
    routed, body, meta, providerNames: e.providerNames, mapping: config.responseMapping, sameAsRow, reusedFrom,
  });
  return { cells, stored: trimAnswer(cells.answer, routed), costMicro, copied };
}

