// A tool that answers later (async), ready for setup: its status tool's and results tool's catalog details (free
// utility tools a sheet can't pick on their own, read through the same cache) say how its job is followed and what
// its answer holds (lib/enrich-async-tool.ts). A tool whose status or results tool is missing, or whose results
// Cubex can't turn into data, stays hidden.
import { getCatalogEndpoint } from '../lib/treg-catalog';
import { readAsyncSpec } from '../lib/enrich-async';
import { asyncOutputs, asyncToolOf } from '../lib/enrich-async-tool';
import type { EnrichTool } from '../lib/enrich-tool';
import type { CatalogFailure } from './enrich-catalog';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const hidden = (why: string): CatalogFailure =>
  ({ fail: 'hidden', message: `This tool can't run in a sheet (answers later (async): ${why}).` });

type Detail = { detail: Record<string, unknown> } | CatalogFailure;

async function detailOf(toolId: string): Promise<Detail> {
  const res = await getCatalogEndpoint(toolId);
  if (res.ok && isObj(res.body.endpoint)) return { detail: res.body };
  if (!res.ok && res.unreachable) {
    return { fail: 'unreachable', message: "Can't reach treg's catalog right now. Try again in a moment." };
  }
  return hidden(`its tool ${toolId} isn't in the catalog`);
}

// Fills tool.async, and its outputs and list from the status or results tool (in place).
export async function withAsync(tool: EnrichTool, desc: unknown): Promise<{ ok: true } | CatalogFailure> {
  const read = readAsyncSpec(desc);
  if ('why' in read) return hidden(read.why);
  const spec = read.spec;
  const poll = await detailOf(spec.poll.toolId);
  if ('fail' in poll) return poll;
  const fetched = 'fetch' in spec.result ? await detailOf(spec.result.fetch.toolId) : null;
  if (fetched && 'fail' in fetched) return fetched;
  const fetch = fetched?.detail ?? null;
  const made = asyncToolOf(spec, poll.detail, fetch);
  if ('why' in made) return hidden(made.why);
  const t = made.tool;
  const io = asyncOutputs(t, poll.detail, fetch);
  tool.async = t;
  tool.outputs = io.outputs;
  tool.list = io.list;
  tool.arrays = io.arrays;
  return { ok: true };
}
