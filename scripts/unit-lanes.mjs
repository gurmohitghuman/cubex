// Which unit test files may share the machine. Most only check answers, so several run at once; a file that measures
// time or CPU (or whose helper files in tests/unit do) runs alone, after the others, so nothing slows what it times.
// Decided from the text, so a new test that reads a clock is alone without being listed anywhere: any mention counts,
// also one in a comment. A file that must be alone for another reason says so in a comment: unit-runner: alone
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLOCK = new RegExp(['performance', 'hrtime', 'cpuUsage', 'monitorEventLoopDelay', 'uptime', 'console\\.time',
  'Date\\.now'].map(word => `\\b${word}\\b`).join('|') + '|unit-runner: alone');
const HELPER = /['"`](\.\.?\/[\w./-]+)['"`]/g;
export const MOST_LANES = 4;
const KEPT_BYTES = 2 * 1024 * 1024;

// The helper a file names, as its path in tests/unit, or null for anything outside that folder (the server's code).
const helperOf = (file, named) => {
  const at = path.posix.join(path.posix.dirname(file), named);
  if (at.startsWith('..')) return null;
  return /\.[cm]?ts$/.test(at) ? at : `${at.replace(/\.([cm]?)js$/, '')}.ts`;
};

// The files (names in `dir`) that must run alone, as a Set.
export function aloneFiles(dir, files) {
  const seen = new Map(); // name -> its text's answer, and the helpers it names
  const read = name => {
    if (!seen.has(name)) {
      let text = null;
      try { text = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { /* not a file here */ }
      seen.set(name, text === null ? null : {
        clock: CLOCK.test(text),
        helpers: [...text.matchAll(HELPER)].map(m => helperOf(name, m[1])).filter(Boolean),
      });
    }
    return seen.get(name);
  };
  return new Set(files.filter(file => {
    const names = [file];
    for (let i = 0; i < names.length; i++) {
      const it = read(names[i]);
      if (it?.clock) return true;
      for (const helper of it?.helpers ?? []) if (!names.includes(helper)) names.push(helper);
    }
    return false;
  }));
}

// The output of a file that runs beside others, held until it ends: whole up to 4 MB, past that its first and last 2 MB
// and how much is missing. A file stuck in a loop that prints would otherwise fill the memory before its time limit.
export function heldOutput() {
  const first = [];
  let last = [], from = 0; // the last pieces are last[from] on
  let firstBytes = 0, lastBytes = 0, dropped = 0;
  return {
    push(part) {
      const room = KEPT_BYTES - firstBytes;
      if (room > 0) { first.push(part.subarray(0, room)); firstBytes += Math.min(room, part.length); }
      if (part.length <= room) return;
      last.push(part.subarray(Math.max(room, 0)));
      lastBytes += part.length - Math.max(room, 0);
      while (lastBytes - last[from].length >= KEPT_BYTES) {
        const gone = last[from].length;
        last[from++] = null;
        lastBytes -= gone; dropped += gone;
      }
      // Now and then, not at each piece: a loop printing short lines makes millions.
      if (from > 1000 && from > last.length / 2) { last = last.slice(from); from = 0; }
    },
    all() {
      const cut = dropped ? [Buffer.from(`\n[output] ${(dropped / 1e6).toFixed(1)} MB left out here\n`)] : [];
      return Buffer.concat([...first, ...cut, ...last.slice(from)]);
    },
  };
}

// How many files run at once: UNIT_JOBS, or one per core up to MOST_LANES. 1 runs every file alone, in order.
export function lanesFrom(text) {
  if (text === undefined || text === '') return Math.min(MOST_LANES, os.availableParallelism());
  if (!/^[1-9]\d?$/.test(text)) throw new Error(`UNIT_JOBS must be a number from 1 to 99, not '${text}'`);
  return Number(text);
}
