// Splits test files between CI runners so that the runners end at about the same time: people wait for the last one.
// The files known to be slow (tests/times.json) are dealt first, each to the share with the least to do so far,
// then the rest, taken as equal. So every file is on exactly one share: a wrong time makes a share longer, never a file
// missing, and a time that isn't a number stops the run. Each runner works its share out by itself, so nothing here may
// depend on the machine it runs on, apart from its platform. Used by unit-tests.mjs and e2e-harness.mjs. Plain Node, as
// they are.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { aloneFiles, MOST_LANES } from './unit-lanes.mjs';

export const TIMES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'times.json');

// The share asked for: null when it's unset or empty (every file), or { k, n }. Anything else throws.
export function parseShard(text, name = 'UNIT_SHARD') {
  if (text === undefined || text === '') return null;
  const m = /^(\d{1,3})\/(\d{1,3})$/.exec(text);
  const k = m ? Number(m[1]) : 0;
  const n = m ? Number(m[2]) : 0;
  if (!m || n < 1 || k < 1 || k > n) {
    throw new Error(`${name} must be k/n with k from 1 to n (2/3: the second of 3 shares), not '${text}'`);
  }
  return { k, n };
}

// The files of share k of n, in their order; every file when there is no share. cost(file) is what it adds to a share.
export function filesOfShard(files, shard, cost = () => 1) {
  if (!shard) return files;
  const costs = new Map(files.map(file => [file, cost(file)]));
  for (const [file, s] of costs) {
    if (!Number.isFinite(s) || s < 0) throw new Error(`the time of ${file} must be a number of seconds, not '${s}'`);
  }
  const load = Array(shard.n).fill(0);
  const mine = new Set();
  // Longest first; the same order everywhere, so files of equal cost go by name.
  const dealt = [...files].sort((a, b) => costs.get(b) - costs.get(a) || (a < b ? -1 : 1));
  for (const file of dealt) {
    const least = load.indexOf(Math.min(...load));
    load[least] += costs.get(file);
    if (least === shard.k - 1) mine.add(file);
  }
  return files.filter(file => mine.has(file));
}

// { unit: { <file>: [seconds on Linux, on Windows] }, e2e: { <file>: seconds } }: the slow files only, written by
// scripts/unit-times.mjs from a run on GitHub. None (a copy of the runner without the file): every file alike.
export function readTimes() {
  if (!fs.existsSync(TIMES)) return { unit: {}, e2e: {} };
  return JSON.parse(fs.readFileSync(TIMES, 'utf8'));
}

// What a unit test file adds to its share: its time when it runs alone, and its part of it beside others.
const UNLISTED = 1.2;
export function unitCost(dir, files, times = readTimes(), platform = process.platform) {
  const alone = aloneFiles(dir, files);
  return file => {
    const seconds = times.unit[file]?.[platform === 'win32' ? 1 : 0] ?? UNLISTED;
    return alone.has(file) ? seconds : seconds / MOST_LANES;
  };
}

const UNLISTED_SPEC = 1.5;
export const specCost = (times = readTimes()) => file => times.e2e[file] ?? UNLISTED_SPEC;

// The browser tests under a folder, by Playwright's own rule for what is a test file, so also one in a folder below it
// or with another ending: a spec left out here would run on no share, with every share passing.
export const specFiles = dir => fs.readdirSync(dir, { recursive: true }).map(f => f.split(path.sep).join('/'))
  .filter(f => /\.(spec|test)\.[cm]?[jt]sx?$/i.test(f)).sort();

// Playwright takes the names it is given as patterns, and says nothing of one that matches no file: this pattern
// matches that file, whatever characters are in its name, and no other.
export const specPattern = file => `/${file.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}$`;
