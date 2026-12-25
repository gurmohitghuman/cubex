// Shows that unit tests catch what they are for: puts one fault at a time into a copy of this checkout, runs the tests
// you name there, and says for each fault whether they failed, as they should. Up to 4 copies run side by side, and
// your own files are never touched. A fault that makes a file unreadable to Node shows nothing: it is called broken.
// Usage: node scripts/unit-faults.mjs <faults.json> <test name>...   (the names as `npm run test:unit` takes them)
//   faults.json: [{ "name": "the limit is off by one", "file": "server/src/lib/x.ts", "find": "<=", "replace": "<" }]
//   "find" must be in the file exactly once. The copy holds your uncommitted changes, and files not yet added too.
//   FAULTS_JOBS=1 runs one at a time, for tests that measure time.
// Ends with 0 when the tests pass without a fault and every fault is caught, else 1.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const refuse = message => { console.error(`[x] ${message}`); process.exit(2); };
const [list, ...names] = process.argv.slice(2);
if (!list || !names.length) refuse('usage: node scripts/unit-faults.mjs <faults.json> <test name>...');
const jobsText = process.env.FAULTS_JOBS || '4';
if (!/^[1-9]\d?$/.test(jobsText)) refuse(`FAULTS_JOBS must be a number from 1 to 99, not '${jobsText}'`);

let faults;
try { faults = JSON.parse(fs.readFileSync(list, 'utf8')); } catch (err) { refuse(`${list}: ${err.message}`); }
if (!Array.isArray(faults) || !faults.length) refuse(`${list} must be a list of faults`);
for (const fault of faults) {
  const { name, file, find, replace } = fault ?? {};
  if (![name, file, find, replace].every(v => typeof v === 'string') || !find) {
    refuse(`a fault needs name, file, find and replace: ${JSON.stringify(fault)}`);
  }
  const full = path.resolve(root, file);
  if (!full.startsWith(root + path.sep) || !fs.existsSync(full)) refuse(`${name}: there is no ${file}`);
  const times = fs.readFileSync(full, 'utf8').split(find).length - 1;
  if (times !== 1) refuse(`${name}: "find" is in ${file} ${times} times, not once`);
}

const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 28 });
const files = listed.split('\0').filter(f => f && fs.existsSync(path.join(root, f)));
const modules = path.join(root, 'node_modules');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'cubex-faults-'));
const children = new Set();
const cleanUp = () => {
  for (const child of children) child.kill('SIGTERM');
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { cleanUp(); process.exit(130); });

// A copy with one fault in it (none for null), and how the tests end there: their exit code and output.
async function tryOut(n, fault) {
  const dir = path.join(base, String(n));
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    // A clone where the disk can make one: no time and no space.
    fs.copyFileSync(path.join(root, file), path.join(dir, file), fs.constants.COPYFILE_FICLONE);
  }
  if (fs.existsSync(modules)) fs.symlinkSync(modules, path.join(dir, 'node_modules'), 'junction');
  if (fault) {
    const at = path.join(dir, fault.file);
    fs.writeFileSync(at, fs.readFileSync(at, 'utf8').replace(fault.find, () => fault.replace));
  }
  const child = spawn(process.execPath, ['scripts/unit-tests.mjs', ...names],
    { cwd: dir, env: { ...process.env, UNIT_FILE_RETRIES: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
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
let clean = null; // how the tests end without a fault: it runs beside the others, and nothing counts unless they pass
const report = (fault, { code, out }) => {
  const why = /^.*Error\b.*$/m.exec(out)?.[0].trim().slice(0, 140) ?? `exit ${code}`;
  const how = code === 0 ? 'MISSED' : /\bSyntaxError\b|\bTransformError\b/.test(out) ? 'BROKEN' : 'caught';
  if (how === 'caught') shown++;
  console.log(`[${how}] ${fault.name}${code === 0 ? '' : `: ${why}`}`);
};
try {
  const queue = [null, ...faults].map((fault, n) => [n, fault]);
  const early = []; // ended before the tests without a fault did
  await Promise.all(Array.from({ length: Math.min(Number(jobsText), queue.length) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [n, fault] = next;
      const result = await tryOut(n, fault);
      if (fault) {
        if (clean) report(fault, result); else early.push([fault, result]);
        continue;
      }
      if (result.code !== 0) {
        queue.length = 0;
        for (const child of children) child.kill('SIGTERM');
        console.error(`${result.out}\n[x] the tests fail without any fault: nothing to show`);
        process.exitCode = 1;
        return;
      }
      clean = result;
      console.log('[ok] the tests pass without a fault');
      for (const one of early) report(...one);
    }
  }));
  if (clean) {
    console.log(`[done] ${shown} of ${faults.length} faults caught (${Math.round((Date.now() - started) / 1000)}s)`);
    if (shown < faults.length) process.exitCode = 1;
  }
} finally { cleanUp(); }
