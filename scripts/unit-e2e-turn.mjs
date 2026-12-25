// One heavy test run at a time on this computer: the whole unit suite and `npm run e2e:all` each fill it for many
// minutes, so two at once (from two checkouts, or two agents) take its memory, slow both and fail each other's timing
// tests. The second waits here for the first to end, and says what it waits for. Named tests and one area's specs are
// light: they never wait.
//
// The turn is one file in the user's home (~/.cache/cubex), as a session may have a temp folder of its own. It is made
// only if it isn't there, and names the run that holds it, which touches it every 10 seconds. A file whose run has
// ended (a kill left it) is taken over at once. So is one whose process id is running but that nobody touches while
// this run looks at it 45 times, a second apart: the id went to another program. Looks, not the clock: after a sleep
// the file seems hours old to whichever run wakes first. Whatever goes wrong with the file, the run goes ahead without
// waiting. CUBEX_HEAVY_TESTS=now never waits either, nor do CI's runners, which do one job each.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TIMES = { beatMs: 10_000, lookMs: 1000, looks: 45, sayMs: 60_000 };
export const turnFile = () => process.env.CUBEX_HEAVY_TESTS_FILE
  || path.join(os.homedir(), '.cache', 'cubex', 'heavy-tests.json');

const running = pid => {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
};
const ignore = (code, act) => {
  try { act(); return true; } catch (err) {
    if (err.code !== code) throw err;
    return false;
  }
};

// The file as it is now, or null when there is none: the run it names, whether that run has ended, and a stamp that
// changes with each touch. One not written yet, or unreadable, names nobody and counts as running.
function look(file) {
  let mtime = 0, text = '';
  const there = ignore('ENOENT', () => { mtime = fs.statSync(file).mtimeMs; text = fs.readFileSync(file, 'utf8'); });
  if (!there) return null;
  let holder = null;
  try { holder = JSON.parse(text); } catch { /* not written yet */ }
  const known = Number.isInteger(holder?.pid) && holder.pid > 0;
  return { holder: known ? holder : null, ended: known && !running(holder.pid), stamp: `${mtime} ${text}` };
}

// Removes a file left behind, seen with this stamp. Moved aside first: of two runs finding it at once one move
// succeeds, and a turn another run took in between is put back.
function clearLeft(file, stamp) {
  const aside = `${file}.${process.pid}`;
  if (!ignore('ENOENT', () => fs.renameSync(file, aside))) return;
  try {
    if (look(aside)?.stamp !== stamp) ignore('EEXIST', () => fs.linkSync(aside, file));
  } finally {
    fs.rmSync(aside, { force: true });
  }
}

// Resolves when this run has the turn, to a function that ends it (also called when the process exits), or to null
// once stopped() is true. times: for the tests.
export async function heavyTurn(what, { log = console.log, stopped = () => false, times = {} } = {}) {
  if (process.env.CI || process.env.CUBEX_HEAVY_TESTS === 'now') return () => {};
  const { beatMs, lookMs, looks, sayMs } = { ...TIMES, ...times };
  const file = turnFile();
  const me = JSON.stringify({ pid: process.pid, what, where: process.cwd(), since: new Date().toISOString() });
  let said = -Infinity, stamp = null, same = 0;
  while (!stopped()) {
    let now;
    try {
      // On its own: a file where the folder should be answers EEXIST too, which means "taken" only for the turn.
      if (!fs.existsSync(path.dirname(file))) fs.mkdirSync(path.dirname(file), { recursive: true });
      if (ignore('EEXIST', () => fs.writeFileSync(file, me, { flag: 'wx' }))) return holding(file, beatMs);
      now = look(file);
      same = now && now.stamp === stamp ? same + 1 : 0;
      stamp = now?.stamp ?? null;
      if (now && (now.ended || same >= looks)) { clearLeft(file, stamp); now = null; }
    } catch (err) {
      log(`[turn] can't use ${file} (${err.code ?? err.message}): not waiting for other heavy test runs`);
      return () => {};
    }
    if (now && performance.now() - said >= sayMs) {
      said = performance.now();
      const { holder } = now;
      log(`[turn] waiting for ${holder ? `${holder.what} in ${holder.where}, running since ${holder.since}`
        : 'another run'} (CUBEX_HEAVY_TESTS=now runs without waiting)`);
    }
    await new Promise(resolve => setTimeout(resolve, now ? lookMs : 50));
  }
  return null;
}

// The turn is this run's: touches the file until the returned function, or the end of the process, gives it back.
function holding(file, beatMs) {
  const touch = () => { try { fs.utimesSync(file, new Date(), new Date()); } catch { /* gone */ } };
  const beat = setInterval(touch, beatMs);
  beat.unref();
  const end = () => {
    clearInterval(beat);
    try { if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) fs.rmSync(file); } catch { /* gone */ }
  };
  process.once('exit', end);
  return end;
}
