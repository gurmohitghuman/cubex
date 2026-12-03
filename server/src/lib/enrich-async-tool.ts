// A tool that answers later (async), described for a run (pure): its spec (lib/enrich-async.ts), the free status
// tool's method, and how its results come: data in the status answer or in a free results tool's JSON answer, or a
// link to a CSV file on the provider's file host in either (services/enrich-async-file.ts reads it). A tool whose
// results are a link Cubex can't turn into data (a ZIP, a spreadsheet, an API path that needs the provider's own
// key) can't run in a sheet: a link that is dead by the time someone opens the cell is never worth paying for.
// The outputs and the list a run maps come from the status or results tool's example answer.
import { exampleOutputs, type ToolList, type ToolOutput } from './enrich-tool-io';
import { readDotted, type AsyncSpec } from './enrich-async';

// An optional input of the results tool a run may set (results_inputs), held to its listed values.
export interface ResultsOption { name: string; values: string[] | null; default: string | null; note: string | null }
export interface AsyncFetch {
  toolId: string; method: string;
  query: Record<string, string>;   // sent with every results ask: the run's picks over the catalog's defaults
  options: ResultsOption[];
}
export interface AsyncTool {
  spec: AsyncSpec; pollMethod: string; fetch: AsyncFetch | null;
  // The results are a CSV file linked at urlPath of the answer that holds them (the results tool's, else the
  // status answer); null: that answer holds the results as data.
  file: { urlPath: string } | null;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const isLink = (v: unknown): v is string => typeof v === 'string' && (/^https?:\/\//i.test(v) || v.startsWith('/'));
// A file described by name (report.xlsx), not its rows.
const fileLike = (v: unknown): boolean => isObj(v)
  && [v.name, v.filename, v.file_name].some(n => typeof n === 'string' && /\.[A-Za-z0-9]{2,5}$/.test(n));
const LINK_WHY = 'its results are a link to a file Cubex can\'t read';
const FILE_WHY = 'its results are a file Cubex can\'t read';

// Where a file tool's results go in the row's answer (a sample, for the field picker) and the list they make.
export const FILE_RESULTS_FIELD = 'results';
export const FILE_RESULTS_PATH = '$.results';

const endpointOf = (detail: Json): Json => (isObj(detail.endpoint) ? detail.endpoint : {});
const methodOf = (detail: Json): string => (str(endpointOf(detail).method) ?? 'GET').toUpperCase();
const queryParamsOf = (detail: Json): Json => {
  const input = endpointOf(detail).input;
  return isObj(input) && isObj(input.queryParams) ? input.queryParams : {};
};
const offersCsv = (detail: Json): boolean => {
  const format = queryParamsOf(detail).format;
  return isObj(format) && Array.isArray(format.enum) && format.enum.includes('csv');
};

// A link is a CSV file when the answer around it says so: a csv format, a .csv file name, or a .csv path.
function csvLink(around: unknown, url: string, askedCsv: boolean): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  const o = isObj(around) ? around : {};
  return askedCsv || str(o.format)?.toLowerCase() === 'csv' || /\.csv$/i.test(str(o.filename) ?? '')
    || /\.csv(\?|$)/i.test(url);
}

// What the value at a path of an example answer is: data, a CSV link, or something Cubex can't read.
function resultsAt(example: unknown, path: string, askedCsv: boolean): { file: boolean } | { why: string } {
  const value = readDotted(example, path);
  const around = path.includes('.') ? readDotted(example, path.slice(0, path.lastIndexOf('.'))) : example;
  if (isLink(value)) return csvLink(around, value, askedCsv) ? { file: true } : { why: LINK_WHY };
  if (fileLike(value) || (Array.isArray(value) && fileLike(value[0]))) return { why: FILE_WHY };
  return { file: false };
}

// The results tool's optional query inputs a run may set: each with its listed values and the catalog's default.
function optionsOf(detail: Json, param: string, csv: boolean): ResultsOption[] {
  const out: ResultsOption[] = [];
  for (const [name, spec] of Object.entries(queryParamsOf(detail))) {
    if (!isObj(spec) || spec.required === true || name === param || (csv && name === 'format')) continue;
    const values = Array.isArray(spec.enum) ? spec.enum.filter((v): v is string => typeof v === 'string') : null;
    const def = typeof spec.default === 'string' || typeof spec.default === 'number' ? String(spec.default) : null;
    out.push({ name, values: values?.length ? values : null, default: def, note: str(spec.note) });
  }
  return out;
}

export function asyncToolOf(
  spec: AsyncSpec, pollDetail: Json, fetchDetail: Json | null,
): { tool: AsyncTool } | { why: string } {
  const pollMethod = methodOf(pollDetail);
  if ('path' in spec.result) {
    const at = resultsAt(pollDetail.example_response, spec.result.path, false);
    if ('why' in at) return at;
    return { tool: { spec, pollMethod, fetch: null, file: at.file ? { urlPath: spec.result.path } : null } };
  }
  if (!fetchDetail) return { why: 'no results to read' };
  const ex = fetchDetail.example_response;
  const asked = offersCsv(fetchDetail);
  const top = isObj(ex) ? null : resultsAt({ v: ex }, 'v', asked);
  const at = top ?? (isObj(ex) && isLink(ex.url) ? resultsAt(ex, 'url', asked) : { file: false });
  if ('why' in at) return at;
  const options = optionsOf(fetchDetail, spec.result.fetch.param.name, at.file);
  const query: Record<string, string> = at.file && asked ? { format: 'csv' } : {};
  for (const o of options) if (o.default !== null) query[o.name] = o.default;
  return {
    tool: {
      spec, pollMethod, fetch: { toolId: spec.result.fetch.toolId, method: methodOf(fetchDetail), query, options },
      file: at.file ? { urlPath: 'url' } : null,
    },
  };
}

// A run's picks for the results tool's options (results_inputs) over the catalog's defaults, or why one is refused.
export function withResultsInputs(
  t: AsyncTool, picks: Record<string, string> | undefined,
): { tool: AsyncTool } | { why: string } {
  const names = Object.keys(picks ?? {});
  if (names.length === 0) return { tool: t };
  if (!t.fetch || t.fetch.options.length === 0) return { why: 'This tool takes no results inputs.' };
  const query = { ...t.fetch.query };
  for (const name of names) {
    const o = t.fetch.options.find(x => x.name === name);
    const value = String(picks![name]).trim();
    const names = t.fetch.options.map(x => x.name).join(', ');
    if (!o) return { why: `"${name}" isn't a results input of this tool (${names}).` };
    if (!value || value.length > 200) return { why: `Give "${name}" a value.` };
    if (o.values && !o.values.includes(value)) return { why: `"${name}" takes ${o.values.join(', ')}.` };
    query[name] = value;
  }
  return { tool: { ...t, fetch: { ...t.fetch, query } } };
}

// What a run maps: a file tool's outputs are the status answer's fields and its list the file's rows; a JSON
// results tool's are its own example's; a status field's, that field's example value.
export function asyncOutputs(
  t: AsyncTool, pollDetail: Json, fetchDetail: Json | null,
): { outputs: ToolOutput[]; list: ToolList | null; arrays: string[] } {
  if (t.file) {
    const status = exampleOutputs(pollDetail.example_response);
    return {
      outputs: status.outputs.filter(o => !o.path.includes('[')),
      list: { field: FILE_RESULTS_FIELD, path: FILE_RESULTS_PATH }, arrays: [FILE_RESULTS_PATH],
    };
  }
  if (t.fetch) return exampleOutputs(fetchDetail?.example_response);
  const at = 'path' in t.spec.result ? t.spec.result.path : '';
  return exampleOutputs(readDotted(pollDetail.example_response, at));
}
