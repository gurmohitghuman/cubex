// A job's results file, fetched from the provider's file host: the one outbound call of an enrichment that isn't
// to treg (docs/enrichments.md). The link comes from treg's answer, so it goes through the SSRF guard like an HTTP
// column's request (lib/outbound-guard.ts: http(s) only, every address checked and pinned, no redirects), with no
// Authorization header (a signed link carries its own grant), a byte cap and one deadline for the whole download
// that aborts it. The CSV is parsed as it streams (stream.pipeline, so a reset, a stall or the cap on any stage ends
// every stage with that error) and handed on in parts of ENRICH_ASYNC_PART_ROWS rows, at most ENRICH_ASYNC_MAX_ROWS,
// so a big file never sits in memory whole. Every way it can fail is a plain-words error, never a throw.
import { pipeline, Transform, type Readable } from 'node:stream';
import { request, Agent } from 'undici';
import csv from 'csv-parser';
import { checkOutboundUrl, pinnedLookup } from '../lib/outbound-guard';
import {
  ENRICH_ASYNC_FILE_MAX_BYTES, ENRICH_ASYNC_FILE_TIMEOUT_MS, ENRICH_ASYNC_MAX_ROW_BYTES, ENRICH_ASYNC_MAX_ROWS,
  ENRICH_ASYNC_PART_ROWS,
} from '../lib/constants';

export type FileRecord = Record<string, string>;
export type FileRead = { rows: number; cut: boolean } | { error: string };

const OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const mb = (n: number) => `${Math.max(1, Math.round(n / (1024 * 1024)))} MB`;
const OURS = 'The results file';

// A header a plain object can't hold, or an empty one, gets a name of its place.
const headerOf = ({ header, index }: { header: string; index: number }): string => {
  const h = header.replace(/^\uFEFF/, '').trim();
  return !h || OBJECT_KEYS.has(h) ? `field_${index + 1}` : h;
};

function capped(max: number): Transform {
  let read = 0;
  return new Transform({
    transform(chunk: Buffer, _enc, done) {
      read += chunk.byteLength;
      if (read > max) { done(new Error(`${OURS} is over ${mb(max)}.`)); return; }
      done(null, chunk);
    },
  });
}

// Streams the file's rows to onPart in parts (awaited in turn); onPart returns false to stop (the run stopped).
export async function readResultsFile(
  url: string, onPart: (rows: FileRecord[]) => boolean | Promise<boolean>,
): Promise<FileRead> {
  const timeoutMs = ENRICH_ASYNC_FILE_TIMEOUT_MS;
  const late = `${OURS} didn't arrive within ${Math.max(1, Math.round(timeoutMs / 60_000))} minutes.`;
  // One deadline for the guard's lookups, the connection, the headers and every byte of the body.
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  let dispatcher: Agent | null = null;
  let body: Readable | null = null;
  try {
    const guard = await Promise.race([
      checkOutboundUrl(url),
      new Promise<{ ok: false; reason: string }>(resolve => {
        if (deadline.signal.aborted) resolve({ ok: false, reason: late });
        deadline.signal.addEventListener('abort', () => resolve({ ok: false, reason: late }), { once: true });
      }),
    ]);
    if (deadline.signal.aborted) return { error: late };
    if (!guard.ok) return { error: `${OURS}'s link isn't allowed (${guard.reason || 'blocked'}).` };
    dispatcher = new Agent({ connect: { lookup: pinnedLookup(guard.addresses || []), timeout: timeoutMs } });
    const res = await request(url, {
      method: 'GET', headers: { Accept: 'text/csv, */*' }, headersTimeout: timeoutMs, bodyTimeout: timeoutMs,
      dispatcher, signal: deadline.signal,
    });
    body = res.body as unknown as Readable;
    if (res.statusCode < 200 || res.statusCode > 299) {
      return { error: `The provider's file host answered ${res.statusCode} for the results file.` };
    }
    const parser = csv({ mapHeaders: headerOf, maxRowBytes: ENRICH_ASYNC_MAX_ROW_BYTES });
    // The error any stage ended with reaches the loop below through the parser; leaving the loop early ends
    // them all (the premature close that reports is expected then).
    pipeline(body, capped(ENRICH_ASYNC_FILE_MAX_BYTES), parser, () => {});
    let part: FileRecord[] = [];
    let rows = 0, cut = false;
    const flush = async (): Promise<boolean> => {
      const out = part;
      part = [];
      return out.length === 0 || await onPart(out);
    };
    for await (const raw of parser as AsyncIterable<Record<string, unknown>>) {
      if (rows >= ENRICH_ASYNC_MAX_ROWS) { cut = true; break; }
      const rec: FileRecord = {};
      for (const [k, v] of Object.entries(raw)) rec[k] = v === null || v === undefined ? '' : String(v);
      part.push(rec);
      rows++;
      if (part.length >= ENRICH_ASYNC_PART_ROWS && !await flush()) return { error: 'stopped' };
    }
    if (!await flush()) return { error: 'stopped' };
    return { rows, cut };
  } catch (error) {
    if (deadline.signal.aborted) return { error: late };
    const message = error instanceof Error ? error.message : String(error);
    return { error: message.startsWith(OURS) ? message : `${OURS} couldn't be read (${message.slice(0, 160)}).` };
  } finally {
    clearTimeout(timer);
    body?.destroy();
    dispatcher?.destroy().catch(() => {});
  }
}
