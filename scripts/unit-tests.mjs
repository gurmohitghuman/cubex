// Over 200 lines: one runner, from picking the files to the last result; most of it stops and reports a late file.
// Runs the unit tests (tests/unit/*.test.ts), each in its own process with its own fresh database, all
// inside ONE temp folder that is deleted afterwards: a run makes over a hundred databases and nothing
// else removes them (they once filled a disk with thousands of folders). Plain Node, no shell, so it
// runs the same from cmd.exe, PowerShell and sh. Every test runs; the exit code is 1 if any failed.
// Up to 4 files run at once, each printing its output when it ends; then the files that measure time run one by one,
// alone on the machine (scripts/unit-lanes.mjs).
// A test file still running after its time limit fails by name, and it and every process it started are
// stopped: a file that never ended (once, after all its checks passed, inside Node's own exit) would hold
// the run, here and in CI, until the job's own limit. The slowest file takes a little over 2 minutes in CI.
// Usage: node scripts/unit-tests.mjs [name...]   (only the tests whose file name contains a name)
//        UNIT_FILE_TIMEOUT_S=<seconds> changes each file's limit (300 by default)
//        UNIT_SHARD=k/n runs the k-th of n shares of those files, as CI's runners do (scripts/unit-shards.mjs)
//        UNIT_SLOW_START_S=<seconds> changes when a file's process counts as slow to start (5 by default)
//        UNIT_FILE_RETRIES=0 turns off the one retry below
//        UNIT_JOBS=<number> changes how many files run at once (one per core, up to 4); 1 runs each alone, in order
// Flaky files (Hermes Agent's policy, WORKFLOW.md 7): a file that fails runs once more in a fresh process with a
// fresh database. Passing then, it is green but listed under FLAKY at the end (and as a warning on GitHub): a bug to
// fix, not noise. A file stopped at its time limit is never retried: running a runaway again doubles the damage. One
// that failed beside others is retried alone, after them.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { aloneFiles, heldOutput, lanesFrom } from './unit-lanes.mjs';
import { filesOfShard, parseShard, unitCost } from './unit-shards.mjs';

const PREFIX = 'cubex-unit-';
const DEFAULT_LIMIT_S = 300;
const MAX_LIMIT_S = 2_147_483; // Node's longest timer, in whole seconds
const slowText = process.env.UNIT_SLOW_START_S ?? '';
const SLOW_START_S = slowText === '' ? 5 : Number(slowText);
const WINDOWS = process.platform === 'win32';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tsx = createRequire(import.meta.url).resolve('tsx/cli');
const limitText = process.env.UNIT_FILE_TIMEOUT_S ?? '';
const LIMIT_S = limitText === '' ? DEFAULT_LIMIT_S : Number(limitText);
if (!Number.isFinite(LIMIT_S) || LIMIT_S <= 0 || LIMIT_S > MAX_LIMIT_S) {
  console.error(`UNIT_FILE_TIMEOUT_S must be a number of seconds over 0 and up to ${MAX_LIMIT_S}, not '${limitText}'`);
  process.exit(2);
}
if (!Number.isFinite(SLOW_START_S) || SLOW_START_S < 0 || SLOW_START_S > MAX_LIMIT_S) {
  console.error(`UNIT_SLOW_START_S must be a number of seconds from 0 up to ${MAX_LIMIT_S}, not '${slowText}'`);
  process.exit(2);
}
let shard = null;
let lanes = 1;
try {
  shard = parseShard(process.env.UNIT_SHARD);
  lanes = lanesFrom(process.env.UNIT_JOBS);
} catch (err) { console.error(err.message); process.exit(2); }
const names = process.argv.slice(2);
const named = fs.readdirSync(path.join(root, 'tests', 'unit'))
  .filter(f => f.endsWith('.test.ts') && (!names.length || names.some(n => f.includes(n))))
  .sort();
if (!named.length) {
  console.error(`no unit test file name contains: ${names.join(' ')}`);
  process.exit(2);
}
const tests = shard ? filesOfShard(named, shard, unitCost(path.join(root, 'tests', 'unit'), named)) : named;
const ofShard = shard ? ` of shard ${shard.k}/${shard.n}` : '';
if (shard) console.log(`[shard ${shard.k}/${shard.n}] ${tests.length} of ${named.length} unit test files`);
if (!tests.length) { console.log(`[done] no unit tests${ofShard}`); process.exit(0); }
let alone = lanes > 1 ? aloneFiles(path.join(root, 'tests', 'unit'), tests) : new Set(tests);
// One file has nothing to run beside: it runs as a lone one does, its output shown as it comes.
if (tests.length - alone.size < 2) alone = new Set(tests);
const together = tests.filter(file => !alone.has(file));
if (together.length) {
  console.log(`[lanes] ${together.length} files, ${lanes} at once, then ${alone.size} that measure time, one by one`);
}

// Not realpath'd: tsx puts a socket in here and macOS caps socket paths near 104 characters.
const base = path.resolve(os.tmpdir());
const dir = fs.mkdtempSync(path.join(base, PREFIX));
// A test's process (tsx's second one, the file its main script) notes when it started, so a machine stall before a
// test begins is named in the log at once (once, a 5-minute stall took an hour to tell apart from a test bug). Normal
// is under 2.5 s; past UNIT_SLOW_START_S the runner says so while it waits, and again with the time once it started.
const startNote = path.join(dir, 'start-note.cjs');
fs.writeFileSync(startNote, "const f = process.env.UNIT_STARTED_FILE;\n"
  + "if (f && /\\.test\\.ts$/.test(process.argv[1] || '')) {\n"
  + "  try { require('fs').writeFileSync(f, String(Date.now()), { flag: 'wx' }); } catch {}\n}\n");
const nodeOptions = `${process.env.NODE_OPTIONS ?? ''} --require ${JSON.stringify(startNote)}`.trim();
const slowStart = (file, why) => console.log(`[slow start] tests/unit/${file}: ${why} (normally under 2.5 s); `
  + 'the machine may have stalled');
// A test and every process it started. tsx runs each test in a second Node process, so stopping only the
// first would leave the test itself running. On Windows taskkill follows the process tree. On macOS and Linux
// the tree comes from one look at the process table (ps), parents first; a process started after that look is
// missed. The test stays in the runner's process group, so a signal to the whole run, even a SIGKILL that
// ends the runner at once, still reaches the test and what it started. Says whether it reached the whole tree.
const treeOf = pid => {
  const ps = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  if (ps.status !== 0) return null;
  const children = new Map();
  for (const line of ps.stdout.split('\n')) {
    const [id, parent] = line.trim().split(/\s+/).map(Number);
    if (id && parent) children.set(parent, [...(children.get(parent) ?? []), id]);
  }
  const tree = [pid];
  for (let i = 0; i < tree.length; i++) tree.push(...(children.get(tree[i]) ?? []));
  return tree;
};
const stopTree = (child, signal) => {
  if (!child.pid) return true;
  if (WINDOWS) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return true;
  }
  const tree = treeOf(child.pid);
  if (!tree) console.error(`[!] could not list processes with ps: ${signal} went to process ${child.pid} alone`);
  for (const pid of tree ?? [child.pid]) {
    try { process.kill(pid, signal); } catch { /* it has ended */ }
  }
  return tree !== null;
};

// Linux, for the log: what each process of a late test is doing before it is stopped. Each thread's name, state,
// the kernel function it waits in, its system call, and its CPU time over one second, which tells busy work from
// waiting. Reading a thread's system call is allowed to an ancestor of the process only: the runner is one. A
// process is known by its id and start time, so an id given to a new process meanwhile is never taken for it.
const SYSCALLS = {
  x64: { 0: 'read', 7: 'poll', 35: 'nanosleep', 61: 'wait4', 202: 'futex', 232: 'epoll_wait', 281: 'epoll_pwait' },
  arm64: { 22: 'epoll_pwait', 63: 'read', 73: 'ppoll', 98: 'futex', 101: 'nanosleep', 260: 'wait4' },
}[process.arch] ?? {};
const readProc = file => { try { return fs.readFileSync(file, 'utf8').trim(); } catch { return '?'; } };
const startOf = pid => {
  const stat = readProc(`/proc/${pid}/stat`);
  return stat === '?' ? undefined : stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
};
const threadsOf = pid => {
  let tids = [];
  try { tids = fs.readdirSync(`/proc/${pid}/task`); } catch { /* it has ended */ }
  return tids.map(tid => {
    const at = `/proc/${pid}/task/${tid}`;
    const stat = readProc(`${at}/stat`);
    const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { tid, at, state: f[0], cpu: Number(f[11]) + Number(f[12]) };
  });
};
const printThreads = async listed => {
  const before = new Map(listed.flatMap(([pid]) => threadsOf(pid)).map(t => [t.at, t.cpu]));
  await new Promise(res => setTimeout(res, 1000));
  for (const [pid, at] of listed) {
    if (!at || startOf(pid) !== at) { console.error(`[threads] process ${pid}: ended`); continue; }
    const cmd = readProc(`/proc/${pid}/cmdline`).replace(/\0/g, ' ').trim();
    console.error(`[threads] process ${pid}: ${cmd.length > 120 ? `...${cmd.slice(-120)}` : cmd}`);
    const alike = new Map(); // threads doing the same thing share a line
    for (const t of threadsOf(pid)) {
      const call = readProc(`${t.at}/syscall`).split(' ')[0];
      const line = `${readProc(`${t.at}/comm`)}: ${t.state}, in ${readProc(`${t.at}/wchan`)}, syscall `
        + `${SYSCALLS[call] ?? call}, CPU +${t.cpu - (before.get(t.at) ?? t.cpu)} ticks in 1 s`;
      alike.set(line, (alike.get(line) ?? 0) + 1);
    }
    for (const [line, n] of alike) console.error(`  ${n > 1 ? `${n} threads, ` : ''}${line}`);
  }
};

// A test past its limit is stopped with every process it started; on Linux after the print above. If the test
// ends by itself during the print, what it started is no longer under it, so each process listed before the print
// is stopped too, while it is still the same process. Says whether it reached the whole tree.
const stopLate = async (child, hasEnded) => {
  if (process.platform !== 'linux') return stopTree(child, 'SIGKILL');
  const tree = treeOf(child.pid);
  const listed = (tree ?? [child.pid]).map(pid => [pid, startOf(pid)]);
  await printThreads(listed);
  const all = hasEnded() ? tree !== null : stopTree(child, 'SIGKILL');
  for (const [pid, at] of listed) {
    if (at && startOf(pid) === at) try { process.kill(pid, 'SIGKILL'); } catch { /* it has ended */ }
  }
  return all;
};

// A signal to the runner alone is passed on to the running tests and every process they started (Ctrl+C reaches
// them all anyway, as one process group); start no more tests, and still clean up below.
let interrupted = false;
const running = new Set();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    interrupted = true;
    if (!WINDOWS) for (const child of running) stopTree(child, signal);
  });
}

// A test's DB_PATH is its own; os.tmpdir() inside it is the folder above (TMPDIR on macOS and
// Linux, TEMP/TMP on Windows), so whatever else it makes is removed with that folder too. Beside other files (`held`)
// its output waits until it ends, so the files' lines never mix.
// A file that can't even start (a full disk) fails by name: thrown, it would end the run under the files beside it.
const run = (file, n, held = false) => runFile(file, n, held).catch(err => {
  console.error(`[!] tests/unit/${file} could not start: ${err.message}`);
  return 1;
});
const runFile = (file, n, held) => new Promise(resolve => {
  const db = path.join(fs.mkdtempSync(path.join(dir, `db${n}-`)), 'unit.db');
  const startedFile = path.join(path.dirname(db), 'started');
  const env = { ...process.env, DB_PATH: db, TMPDIR: dir, TEMP: dir, TMP: dir, NODE_OPTIONS: nodeOptions,
    UNIT_STARTED_FILE: startedFile };
  const spawnedAt = Date.now();
  const startMs = () => {
    try { return Number(fs.readFileSync(startedFile, 'utf8')) - spawnedAt; } catch { return null; }
  };
  const waited = setTimeout(() => {
    if (startMs() === null) slowStart(file, `its process hasn't started after ${SLOW_START_S} s`);
  }, SLOW_START_S * 1000);
  const child = spawn(process.execPath, [tsx, path.join('tests', 'unit', file)],
    { cwd: root, env, stdio: held ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
  running.add(child);
  const output = heldOutput();
  // A spawn that failed (too many open files) has no streams; its 'error' comes next.
  for (const stream of held ? [child.stdout, child.stderr] : []) stream?.on('data', part => output.push(part));
  let late = null;
  let stopping = null;
  let ended = false;
  const timer = setTimeout(() => {
    stopping = stopLate(child, () => ended).then(all => { late = all ? 'late' : 'late-part'; });
  }, LIMIT_S * 1000);
  // A late test's print and stop finish before its result, and before the next test starts.
  const end = async status => {
    ended = true; clearTimeout(timer); clearTimeout(waited); running.delete(child);
    if (held) {
      console.log(`[ended] tests/unit/${file}, after ${((Date.now() - spawnedAt) / 1000).toFixed(1)} s:`);
      process.stdout.write(output.all());
      // A process the test left running may hold these open, and the runner with them.
      child.stdout?.destroy(); child.stderr?.destroy();
    }
    const ms = startMs();
    if (ms !== null && ms > SLOW_START_S * 1000) {
      slowStart(file, `its process took ${(ms / 1000).toFixed(1)} s to start`);
    }
    await stopping; resolve(late ?? status);
  };
  child.on('error', err => { console.error(err.message); end(1); });
  // Held output is complete at 'close'. A process the test left running can keep that from coming: a second is enough.
  child.on('exit', code => {
    if (!held) { end(code ?? 1); return; }
    const last = setTimeout(() => end(code ?? 1), 1000);
    child.on('close', () => { clearTimeout(last); if (!ended) end(code ?? 1); });
  });
});

// The whole suite waits for another one, or for e2e:all, running on this computer (scripts/unit-e2e-turn.mjs).
const HEAVY_FILES = 100;
if (tests.length >= HEAVY_FILES) {
  const { heavyTurn } = await import('./unit-e2e-turn.mjs');
  await heavyTurn(`${tests.length} unit test files`, { stopped: () => interrupted });
}

const started = Date.now();
const failed = [];
const flaky = [];
const RETRIES = process.env.UNIT_FILE_RETRIES === '0' ? 0 : 1;
let begun = 0;
const begin = file => {
  // Each file's start and the run's time so far: a log that ends early names the files it was in.
  console.log(`[${++begun}/${tests.length}] tests/unit/${file}, ${Math.round((Date.now() - started) / 1000)} s in`);
  return begun - 1;
};
const isLate = status => status === 'late' || status === 'late-part';
// A file's result: nothing for a pass, a line and a place in the list below for a failure.
const settle = (file, status) => {
  if (isLate(status)) {
    failed.push(`${file} (did not end within ${LIMIT_S} s)`);
    const all = status === 'late' ? ': stopped it and every process it started' : '';
    console.error(`[x] tests/unit/${file} did not end within ${LIMIT_S} s${all}`);
  } else if (status !== 0) {
    failed.push(file);
    console.error(`[x] tests/unit/${file} failed (exit ${status})`);
  }
};
const retries = status => status !== 0 && !isLate(status) && RETRIES > 0 && !interrupted;
const runAgain = async (file, n, first) => {
  const status = await run(file, `${n}r`);
  if (status === 0) {
    flaky.push(`${file} (failed with exit ${first}, then passed)`);
    if (process.env.GITHUB_ACTIONS) {
      console.log(`::warning title=Flaky unit test::tests/unit/${file} failed, then passed on its retry`);
    }
  }
  settle(file, status);
};
try {
  const again = [];
  const queue = [...together];
  await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, async () => {
    while (queue.length && !interrupted) {
      const file = queue.shift();
      const n = begin(file);
      const status = await run(file, n, true);
      if (retries(status)) {
        console.error(`[!] tests/unit/${file} failed (exit ${status}) beside others; running it once more alone later`);
        again.push([file, n, status]);
      } else settle(file, status);
    }
  }));
  for (const [file, n, first] of again) {
    if (interrupted) break;
    console.error(`[!] tests/unit/${file} failed (exit ${first}); running it once more in a fresh process`);
    await runAgain(file, n, first);
  }
  for (const file of tests) {
    if (interrupted) break;
    if (!alone.has(file)) continue;
    const n = begin(file);
    const status = await run(file, n);
    if (retries(status)) {
      console.error(`[!] tests/unit/${file} failed (exit ${status}); running it once more in a fresh process`);
      await runAgain(file, n, status);
    } else settle(file, status);
  }
} finally {
  // Only ever the folder made above. The retries ride out Windows releasing a finished test's files;
  // a folder that still won't go is reported, and the results below stand.
  if (path.dirname(dir) === base && path.basename(dir).startsWith(PREFIX)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      console.error(`[!] could not remove ${dir} (${err.code})`);
    }
  }
}

const secs = Math.round((Date.now() - started) / 1000);
if (interrupted) {
  console.error(`[stopped] interrupted after ${secs}s`);
  process.exitCode = 130; // not exit(): output still on its way to a pipe would be cut off
} else if (flaky.length) {
  console.error(`[!] FLAKY: ${flaky.length} unit test file(s) passed only on a retry, a bug to fix (WORKFLOW.md 7):`
    + `\n  ${flaky.join('\n  ')}`);
}
if (failed.length && !interrupted) {
  const list = failed.join('\n  ');
  console.error(`[done] ${failed.length} of ${tests.length} unit tests${ofShard} failed (${secs}s):\n  ${list}`);
  process.exitCode = 1;
} else if (!interrupted) console.log(`[done] all ${tests.length} unit tests${ofShard} passed (${secs}s)`);
