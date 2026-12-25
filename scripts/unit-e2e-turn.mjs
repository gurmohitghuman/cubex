// One heavy test run at a time on this computer: the whole unit suite and `npm run e2e:all` each fill it for many
// minutes, so two at once (from two checkouts, or two agents) take its memory, slow both and fail each other's timing
// tests. The second waits here for the first to end, and says what it waits for. Named tests and one area's specs are
// light: they never wait.
//
// The turn is one file in the user's home (~/.cache/cubex), as a session may have a temp folder of its own. It is made
// only if it isn't there, and names the run that holds it. That run touches it every 10 seconds; a file left by a run
// that was killed (its process gone, or untouched for a minute and a half) is taken over. CUBEX_HEAVY_TESTS=now runs
// without waiting; CI's runners do one job each and never wait.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BEAT_MS = 10_000;
const STALE_MS = 90_000;
const LOOK_MS = 1000;
const SAY_AGAIN_MS = 60_000;
export const turnFile = () => process.env.CUBEX_HEAVY_TESTS_FILE
  || path.join(os.homedir(), '.cache', 'cubex', 'heavy-tests.json');

const running = pid => {
  try { process.kill(pid, 0); return true; } catch (err) { return err.code === 'EPERM'; }
};

// Who holds the turn: null for nobody, or a file left behind.
function holderOf(file) {
  try {
    const age = Date.now() - fs.statSync(file).mtimeMs;
    const text = fs.readFileSync(file, 'utf8');
    // Made a moment ago and not written yet.
    if (!text && age < STALE_MS) return { what: 'another run', where: 'a folder it has not named yet' };
    const holder = JSON.parse(text);
    return age < STALE_MS && running(holder.pid) ? holder : null;
  } catch {
    return null;
  }
}

function take(file, me) {
  try {
    fs.writeFileSync(file, JSON.stringify(me), { flag: 'wx' });
    return true;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    return false;
  }
}

// Removes a file a killed run left. Moved aside first: of two runs finding it at once, one move succeeds, and a turn
// taken in between is put back.
function clearLeft(file) {
  const aside = `${file}.${process.pid}`;
  try { fs.renameSync(file, aside); } catch { return; }
  if (holderOf(aside)) try { fs.linkSync(aside, file); } catch { /* taken again meanwhile */ }
  fs.rmSync(aside, { force: true });
}

// Resolves when this run has the turn, to a function that ends it (also called when the process exits).
// stopped() true while waiting: resolves to null at once.
export async function heavyTurn(what, { log = console.log, stopped = () => false } = {}) {
  if (process.env.CI || process.env.CUBEX_HEAVY_TESTS === 'now') return () => {};
  const file = turnFile();
  const me = { pid: process.pid, what, where: process.cwd(), since: new Date().toISOString() };
  let said = 0;
  while (!stopped()) {
    let got = false;
    try {
      // On its own: a file where the folder should be answers EEXIST too, which means "taken" only for the turn.
      if (!fs.existsSync(path.dirname(file))) fs.mkdirSync(path.dirname(file), { recursive: true });
      got = take(file, me);
    } catch (err) {
      log(`[turn] can't write ${file} (${err.code}): not waiting for other heavy test runs`);
      return () => {};
    }
    if (got) {
      const touch = () => { try { fs.utimesSync(file, new Date(), new Date()); } catch { /* gone */ } };
      const beat = setInterval(touch, BEAT_MS);
      beat.unref();
      const end = () => {
        clearInterval(beat);
        try { if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) fs.rmSync(file); } catch { /* gone */ }
      };
      process.once('exit', end);
      return end;
    }
    const holder = holderOf(file);
    if (!holder) clearLeft(file);
    else if (Date.now() - said >= SAY_AGAIN_MS) {
      said = Date.now();
      log(`[turn] waiting for ${holder.what} in ${holder.where}${holder.since ? `, running since ${holder.since}` : ''}`
        + ' (CUBEX_HEAVY_TESTS=now runs without waiting)');
    }
    await new Promise(resolve => setTimeout(resolve, holder ? LOOK_MS : 50));
  }
  return null;
}
