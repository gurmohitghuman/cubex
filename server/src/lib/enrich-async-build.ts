// A run of a tool that answers later (async), checked as it is built (pure; services/enrich-run-build.ts). treg holds
// the most a job can cost when it starts, read from one input (the tool's reserve rule, e.g. total_limit): that
// input must be a fixed whole number in the run, never a column, so every row holds what the run asked for and not
// the tool's most. And the results tool's optional inputs the run sets (results_inputs) go with every results ask.
import { withResultsInputs, type AsyncTool } from './enrich-async-tool';
import type { EnrichTool } from './enrich-tool';

const WHOLE = /^[1-9]\d*$/;

export function asyncRunOf(
  tool: EnrichTool, templates: Record<string, string>, resultsInputs: Record<string, string> | undefined,
): { async: AsyncTool | null } | { why: string } {
  if (!tool.async) {
    return resultsInputs ? { why: 'results_inputs is only for a tool that answers later.' } : { async: null };
  }
  const r = tool.price.reserve;
  const sent = r ? templates[r.input] : undefined;
  if (r && sent !== undefined) {
    const range = r.max ? `from 1 to ${r.max.toLocaleString('en-US')}` : 'from 1 up';
    if (sent.includes('{{')) {
      return {
        why: `"${r.input}" sets how many results each job may return and what treg holds when it starts, so it `
          + `must be a fixed number for the run, not a column. Give it a value ${range}.`,
      };
    }
    const n = sent.trim();
    if (!WHOLE.test(n) || (r.max !== null && Number(n) > r.max)) {
      return { why: `"${r.input}" must be a whole number ${range}.` };
    }
  }
  const picked = withResultsInputs(tool.async, resultsInputs);
  return 'why' in picked ? picked : { async: picked.tool };
}
