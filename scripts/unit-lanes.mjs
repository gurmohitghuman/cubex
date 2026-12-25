// Which unit test files may share the machine. Most only check answers, so several run at once; a file that measures
// time or CPU (or whose helper files in tests/unit do) runs alone, after the others, so nothing slows what it times.
// Decided from the text, so a new test that reads a clock is alone without being listed anywhere: any mention counts,
// also one in a comment. A file that must be alone for another reason says so in a comment: unit-runner: alone
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const CLOCK = /\bperformance\b|\bhrtime\b|\bcpuUsage\b|\bmonitorEventLoopDelay\b|\bDate\.now\b|unit-runner: alone/;
const HELPER = /['"]\.\/([\w.-]+)['"]/g;
export const MOST_LANES = 4;

// The files (names in `dir`) that must run alone, as a Set.
export function aloneFiles(dir, files) {
  const seen = new Map(); // name -> its text's answer, and the helpers it names
  const read = name => {
    if (!seen.has(name)) {
      let text = null;
      try { text = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { /* not a file here */ }
      seen.set(name, text === null ? null : {
        clock: CLOCK.test(text),
        helpers: [...text.matchAll(HELPER)].map(m => (/\.[cm]?ts$/.test(m[1]) ? m[1] : `${m[1]}.ts`)),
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

// How many files run at once: UNIT_JOBS, or one per core up to MOST_LANES. 1 runs every file alone, in order.
export function lanesFrom(text) {
  if (text === undefined || text === '') return Math.min(MOST_LANES, os.availableParallelism());
  if (!/^[1-9]\d?$/.test(text)) throw new Error(`UNIT_JOBS must be a number from 1 to 99, not '${text}'`);
  return Number(text);
}
