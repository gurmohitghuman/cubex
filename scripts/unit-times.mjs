// Writes tests/times.json, the times of the slow test files that scripts/unit-shards.mjs splits CI's runners by, from
// runs on GitHub. Run it now and then, when CI's parts end far apart. Needs gh, signed in.
// Usage: node scripts/unit-times.mjs <run id>...   (CI and E2E runs, both kinds in one call; several give the median)
// A run with a part that failed or was cancelled is refused: its files would be missing, or timed from half a log.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { TIMES } from './unit-shards.mjs';

const LISTED_FROM_S = 3;
const median = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const stamp = line => Date.parse(line.replace(/^\ufeff/, '').split(' ', 1)[0]);

// Seconds of each unit test file in one runner's log: what the runner says for one run beside others, and up to the
// next file's start for one run alone.
export function unitTimes(log) {
  const lines = log.split(/\r?\n/);
  const times = {};
  for (const line of lines) {
    const m = /\[ended\] tests\/unit\/(\S+), after ([\d.]+) s/.exec(line);
    if (m) times[m[1]] = Number(m[2]);
  }
  let last = null;
  for (const line of lines) {
    const begun = /^\S+Z \[\d+\/\d+\] tests\/unit\/(\S+),/.exec(line.replace(/^\ufeff/, ''));
    if (!begun && !/^\S+Z \[done\]/.test(line)) continue;
    if (last && !(last.file in times)) times[last.file] = (stamp(line) - last.at) / 1000;
    last = begun && { file: begun[1], at: stamp(line) };
  }
  return times;
}

// Seconds of each spec file's passed tests in one runner's log.
export function specTimes(log) {
  const times = {};
  for (const m of log.matchAll(/✓ +\d+ \[\w+\] › tests\/e2e\/(\S+?):\d+:\d+ › .* \(([\d.]+)(ms|s|m)\)/g)) {
    times[m[1]] = (times[m[1]] ?? 0) + Number(m[2]) * { ms: 0.001, s: 1, m: 60 }[m[3]];
  }
  return times;
}

// Whose times a job's log holds, by the job's name as CI, a release's run or a Windows pass has it; null for others.
export function kindOf(name) {
  if (/(^|\/ )E2E \d+\/\d+$/.test(name)) return 'e2e';
  const m = /(?:^|\/ )(Linux|Windows|Pass \d+) \/ Unit tests \d+\/\d+$/.exec(name);
  return m && (m[1] === 'Linux' ? 'linux' : 'windows');
}

// The table for tests/times.json, from { linux, windows, e2e: { <file>: [seconds in each run] } }. A file timed on one
// platform only counts as much on the other: 0 there would put every such file on one share.
export function tableOf(seen) {
  const unit = {}, e2e = {};
  const time = (kind, file) => seen[kind][file] && Math.round(median(seen[kind][file]));
  for (const file of Object.keys({ ...seen.linux, ...seen.windows }).sort()) {
    const [linux, windows] = [time('linux', file), time('windows', file)];
    if (Math.max(linux ?? 0, windows ?? 0) >= LISTED_FROM_S) unit[file] = [linux ?? windows, windows ?? linux];
  }
  for (const file of Object.keys(seen.e2e).sort()) {
    if (time('e2e', file) >= LISTED_FROM_S) e2e[file] = time('e2e', file);
  }
  return { unit, e2e };
}

function main(ids) {
  const refuse = message => { console.error(`[x] ${message}`); process.exit(1); };
  const gh = path => execFileSync('gh', ['api', `repos/gurmohitghuman/cubex/actions/${path}`],
    { encoding: 'utf8', maxBuffer: 2 ** 28 });
  const seen = { linux: {}, windows: {}, e2e: {} };
  const add = (kind, times) => {
    for (const [file, s] of Object.entries(times)) (seen[kind][file] ??= []).push(s);
  };
  for (const id of ids) {
    for (const job of JSON.parse(gh(`runs/${id}/jobs?per_page=100`)).jobs) {
      const kind = kindOf(job.name);
      if (!kind) continue;
      if (job.conclusion !== 'success') refuse(`run ${id}: ${job.name} is ${job.conclusion ?? 'not finished'}`);
      const log = gh(`jobs/${job.id}/logs`);
      add(kind, kind === 'e2e' ? specTimes(log) : unitTimes(log));
    }
  }
  for (const [kind, what] of [['linux', 'unit tests on Linux'], ['windows', 'unit tests on Windows'],
    ['e2e', 'browser tests']]) {
    if (!Object.keys(seen[kind]).length) refuse(`no times of the ${what}: give a CI run and an E2E run that ran them`);
  }
  const { unit, e2e } = tableOf(seen);
  const lines = part => Object.entries(part).map(([file, s]) => `    ${JSON.stringify(file)}: ${JSON.stringify(s)}`);
  fs.writeFileSync(TIMES, `{\n  "unit": {\n${lines(unit).join(',\n')}\n  },\n  "e2e": {\n`
    + `${lines(e2e).join(',\n')}\n  }\n}\n`);
  console.log(`tests/times.json: ${Object.keys(unit).length} unit test files and ${Object.keys(e2e).length} specs`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
