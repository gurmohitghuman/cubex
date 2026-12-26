// Shows that unit tests catch what they are for: puts one fault at a time into a copy of this checkout, runs the tests
// you name there, and says for each fault whether they failed, as they should. Up to 4 copies run side by side.
// Usage: node scripts/unit-faults.mjs <faults.json> <test name>...   (the names as `npm run test:unit` takes them)
//   faults.json: [{ "name": "the limit is off by one", "file": "server/src/lib/x.ts", "find": "<=", "replace": "<" }]
//   "find" must be in the file exactly once.
//   FAULTS_JOBS=1 runs one at a time, for tests that measure time.
// Says for each: caught; MISSED (the tests pass with it); or BROKEN, which shows nothing: the file can't be read any
// more, a module isn't found, or the test was killed, as when memory runs out (on Windows that looks like any failure).
// A test that runs into its time limit counts as caught: it fails in the suite too. Each fault gets one run, so a test
// that fails now and then can look like a catch: read why it failed. Ends with 0 when the tests pass without a fault
// and every fault is caught.
//
// Everything is copied once, at the start, your uncommitted and new files too, so you can go on working. Only files git
// lists can be changed, never one it ignores: node_modules is a link to yours in each copy, and a fault in it would
// land there. The tests run under the runner as it is in your checkout, also when the fault is in the runner itself.
// A copy has no .git: a test that asks git something can't run there.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const refuse = message => { console.error(`[x] ${message}`); process.exit(2); };
const [list, ...names] = process.argv.slice(2);
if (!list || !names.length) refuse('usage: node scripts/unit-faults.mjs <faults.json> <test name>...');
const jobsText = process.env.FAULTS_JOBS || '4';
if (!/^[1-9]\d?$/.test(jobsText)) refuse(`FAULTS_JOBS must be a number from 1 to 99, not '${jobsText}'`);

const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 28 });
// Files only: git also lists a link to a folder, and a repository inside this one.
const files = [...new Set(listed.split('\0'))].filter(f =>
  f && fs.statSync(path.join(root, f), { throwIfNoEntry: false })?.isFile());

let faults;
try { faults = JSON.parse(fs.readFileSync(list, 'utf8')); } catch (err) { refuse(`${list}: ${err.message}`); }
if (!Array.isArray(faults) || !faults.length) refuse(`${list} must be a list of faults`);
faults = faults.map(fault => {
  const { name, file, find, replace } = fault ?? {};
  if (![name, file, find, replace].every(v => typeof v === 'string') || !find) {
    refuse(`a fault needs name, file, find and replace: ${JSON.stringify(fault)}`);
  }
  const inside = path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
  if (!files.includes(inside)) refuse(`${name}: ${file} is not a file of this checkout, or git ignores it`);
  const text = fs.readFileSync(path.join(root, inside), 'utf8');
  const times = text.split(find).length - 1;
  if (times !== 1) refuse(`${name}: "find" is in ${file} ${times} times, not once`);
  if (find === replace) refuse(`${name}: "replace" is the same as "find"`);
  return { name, file: inside, text: text.replace(find, () => replace) };
});

// Why a changed file can't be read at all (any test would fail on it), or null. tsx's own compiler says.
const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve('tsx/cli'))('esbuild');
const LOADERS = { '.ts': 'ts', '.mts': 'ts', '.cts': 'ts', '.tsx': 'tsx', '.jsx': 'jsx', '.js': 'js', '.mjs': 'js',
  '.cjs': 'js', '.json': 'json' };
function unreadable({ file, text }) {
  const loader = LOADERS[path.extname(file)];
  try { if (loader) esbuild.transformSync(text, { loader, logLevel: 'silent' }); return null; } catch (err) {
    return err.errors?.[0]?.text ?? err.message;
  }
}

const modules = path.join(root, 'node_modules');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cubex-faults-'));
const children = new Set();
const stop = child => {
  // On Windows a signal ends the runner alone, at once: the tests it runs would go on.
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGTERM');
};
// However it ends: done, a signal, an error, or nobody reading what it prints any more (`| head -1`).
process.on('exit', () => {
  for (const child of children) stop(child);
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(130));
for (const stream of [process.stdout, process.stderr]) stream.on('error', () => process.exit(1));

// A clone of each file where the disk can make one: no time and no space.
const snapshot = path.join(base, 'as-is');
const RUNNER = 'unit-runner-as-is'; // beside scripts/, since the runner looks for the tests from its own folder
function takeSnapshot() {
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(snapshot, file)), { recursive: true });
    fs.copyFileSync(path.join(root, file), path.join(snapshot, file), fs.constants.COPYFILE_FICLONE);
  }
  fs.mkdirSync(path.join(snapshot, RUNNER));
  for (const f of fs.readdirSync(path.join(snapshot, 'scripts')).filter(name => /^unit-.*\.mjs$/.test(name))) {
    fs.copyFileSync(path.join(snapshot, 'scripts', f), path.join(snapshot, RUNNER, f));
  }
}

// A copy with one fault in it (none for null), and how the tests end there: their exit code and output.
async function tryOut(n, fault) {
  const dir = path.join(base, String(n));
  fs.cpSync(snapshot, dir, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
  if (fs.existsSync(modules)) fs.symlinkSync(modules, path.join(dir, 'node_modules'), 'junction');
  if (fault) fs.writeFileSync(path.join(dir, fault.file), fault.text);
  // Every file named, once: neither a share of them (UNIT_SHARD left set in a shell) nor a second try.
  const child = spawn(process.execPath, [path.join(RUNNER, 'unit-tests.mjs'), ...names],
    { cwd: dir, env: { ...process.env, UNIT_SHARD: '', UNIT_FILE_RETRIES: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', part => { out = (out + part).slice(-200_000); });
  const code = await new Promise(resolve => { child.on('close', resolve); });
  children.delete(child);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  return { code, out };
}

const started = Date.now();
let shown = 0;
let clean = null; // the lines printed without a fault: it runs beside the others, and nothing counts unless they pass
// As Node reports it, at a line's start: a failed test may quote the same words.
const NOT_FOUND = /^Error( \[\w+\])?: Cannot find (module|package) /;
// As the runner reports it: a test ended by a signal exits with 128 and the signal's number.
const KILLED = /^\[x\] tests\/unit\/\S+ failed \(exit 1(29|[3-5]\d)\)$/;
const FAILED = /^\[x\] tests\/unit\/\S+ (failed|did not end) /;
function judge({ code, out }) {
  if (code === 0) return ['MISSED'];
  if (code !== 1) return ['BROKEN', `the tests were stopped (${code === null ? 'killed' : `exit ${code}`})`];
  // What the tests print when they pass says nothing of the fault.
  const lines = out.split(/\r?\n/).map(line => line.trim()).filter(line => line && !clean.has(line));
  const missing = lines.find(line => NOT_FOUND.test(line));
  if (missing) return ['BROKEN', missing];
  const failed = lines.filter(line => FAILED.test(line));
  if (failed.length && failed.every(line => KILLED.test(line))) return ['BROKEN', `a test was killed: ${failed[0]}`];
  return ['caught', lines.find(line => /^(FAIL|not ok)\b/.test(line)) ?? lines.find(line => /^\w*Error\b/.test(line))
    ?? lines.findLast(line => /Error\b/.test(line)) ?? lines.findLast(line => line.startsWith('[x]')) ?? 'exit 1'];
}
const report = (fault, [how, why]) => {
  if (how === 'caught') shown++;
  console.log(`[${how}] ${fault.name}${why ? `: ${why.slice(0, 140)}` : ''}`);
};
takeSnapshot();
const queue = [[0, null]];
for (const [n, fault] of faults.entries()) {
  const why = unreadable(fault);
  if (why) report(fault, ['BROKEN', why]); else queue.push([n + 1, fault]);
}
const early = []; // ended before the tests without a fault did
await Promise.all(Array.from({ length: Math.min(Number(jobsText), queue.length) }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [n, fault] = next;
    const result = await tryOut(n, fault);
    if (fault) {
      if (clean) report(fault, judge(result)); else early.push([fault, result]);
      continue;
    }
    if (result.code !== 0 || !/^\[done\] all [1-9]\d* unit tests passed/m.test(result.out)) {
      queue.length = 0;
      for (const child of children) stop(child);
      console.error(`${result.out}\n[x] the tests fail without any fault: nothing to show`);
      process.exitCode = 1;
      return;
    }
    clean = new Set(result.out.split(/\r?\n/).map(line => line.trim()));
    console.log('[ok] the tests pass without a fault');
    for (const [one, its] of early) report(one, judge(its));
  }
}));
if (clean) {
  console.log(`[done] ${shown} of ${faults.length} faults caught (${Math.round((Date.now() - started) / 1000)}s)`);
  if (shown < faults.length) process.exitCode = 1;
}
