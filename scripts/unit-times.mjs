// Writes tests/times.json, the times of the slow test files that scripts/unit-shards.mjs splits CI's runners by, from
// runs on GitHub. Run it now and then, when CI's parts end far apart. Needs gh, signed in.
// Usage: node scripts/unit-times.mjs <run id>...   (CI and E2E runs, both kinds in one call; several give the median)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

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

function main(ids) {
  const gh = path => execFileSync('gh', ['api', `repos/gurmohitghuman/cubex/actions/${path}`],
    { encoding: 'utf8', maxBuffer: 2 ** 28 });
  const seen = { linux: {}, windows: {}, e2e: {} };
  const add = (kind, times) => {
    for (const [file, s] of Object.entries(times)) (seen[kind][file] ??= []).push(s);
  };
  for (const id of ids) {
    for (const job of JSON.parse(gh(`runs/${id}/jobs?per_page=100`)).jobs) {
      if (job.conclusion !== 'success') continue;
      if (/Unit tests \d+\/\d+$/.test(job.name)) {
        add(/^Linux/.test(job.name) ? 'linux' : 'windows', unitTimes(gh(`jobs/${job.id}/logs`)));
      } else if (/^E2E \d+\/\d+$/.test(job.name)) add('e2e', specTimes(gh(`jobs/${job.id}/logs`)));
    }
  }
  const unit = {}, e2e = {};
  for (const file of Object.keys({ ...seen.linux, ...seen.windows }).sort()) {
    const pair = ['linux', 'windows'].map(kind => Math.round(median(seen[kind][file] ?? [0])));
    if (Math.max(...pair) >= LISTED_FROM_S) unit[file] = pair;
  }
  for (const file of Object.keys(seen.e2e).sort()) {
    const s = Math.round(median(seen.e2e[file]));
    if (s >= LISTED_FROM_S) e2e[file] = s;
  }
  if (!Object.keys(unit).length || !Object.keys(e2e).length) {
    console.error('need at least one finished CI run and one E2E run that ran the suite');
    process.exit(1);
  }
  const lines = part => Object.entries(part).map(([file, s]) => `    ${JSON.stringify(file)}: ${JSON.stringify(s)}`);
  fs.writeFileSync('tests/times.json', `{\n  "unit": {\n${lines(unit).join(',\n')}\n  },\n  "e2e": {\n`
    + `${lines(e2e).join(',\n')}\n  }\n}\n`);
  console.log(`tests/times.json: ${Object.keys(unit).length} unit test files and ${Object.keys(e2e).length} specs`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
