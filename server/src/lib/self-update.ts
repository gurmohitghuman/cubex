// Settings' "Update now" (routes/settings-version.ts, plans/settings-update-now.md): Cubex updates itself as
// `cubex update` does, started where the service manager won't stop it with Cubex, since the update stops Cubex
// first (lib/self-update-start.ts). bin/cubex-update-run.sh (.ps1 on Windows), copied to the install folder, holds
// update.lock with its pid (lib/self-update-lock.ts), writes the update's output to update.log and, once the update
// ends, update-status.json with its exit code. The server writes update-status.json first, with the versions, so a
// restart reads how it went. `cubex uninstall` removes these files (bin/cubex, bin/cubex.ps1).
// Only an install the installer made, following releases (not pinned to a ref), updates this way. A Docker build
// and a source checkout get the commands to run: giving the app control of Docker would let anyone signed in run
// anything on the host.
import fs from 'node:fs';
import path from 'node:path';
import { db } from './db';
import { compareVersions, installFolder, parseTag, runningVersion } from './cubex-version';
import { UPDATE_LOG_CHARS, UPDATE_LOG_LINES } from './constants';
import { clockAt, lockHeld, lockPath, readLock } from './self-update-lock';
import { startUpdater, updaterStarter, UpdateStartError } from './self-update-start';

export type UpdateHow = 'button' | 'pinned' | 'docker' | 'source';

// An update started from Settings: running, or how it ended (code: the update's exit code; null when the updater
// stopped without saying, a restart of the computer midway). log: the update's last lines.
export interface UpdateRun {
  state: 'running' | 'done' | 'failed';
  from: string;
  to: string;
  started_at: string | null;
  ended_at: string | null;
  code: number | null;
  log: string;
}

const VERSION = /^v\d{1,9}\.\d{1,9}\.\d{1,9}$/;

const file = (home: string, name: string) => path.join(home, name);
const read = (p: string) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
// A byte order mark at the start, as Windows PowerShell may write one.
const noBom = (text: string) => text.replace(/^\uFEFF/, '');

// How this install updates: the button, or what to run instead.
export function updateHow(): UpdateHow {
  if (installFolder() === null) return fs.existsSync('/.dockerenv') ? 'docker' : 'source';
  return runningVersion().pinned ? 'pinned' : 'button';
}

// The update's last lines, its terminal colors dropped.
// `frozen`: the lines the updater kept as it ended (Windows: Cubex, started by the update, can go on writing to
// update.log), else update.log as it is now.
function logTail(home: string, frozen: string | null = null): string {
  const text = noBom(frozen ?? read(file(home, 'update.log')) ?? '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
  return text.split(/\r?\n/).filter(l => l.trim()).slice(-UPDATE_LOG_LINES).join('\n').slice(-UPDATE_LOG_CHARS);
}

// The last update started from Settings, or null.
export function updateRun(now = Date.now()): UpdateRun | null {
  const home = installFolder();
  if (home === null) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(noBom(read(file(home, 'update-status.json')) ?? '')); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const s = parsed as Record<string, unknown>;
  const text = (k: string) => (typeof s[k] === 'string' ? s[k] as string : null);
  const from = text('from'), to = text('to');
  if (!from || !to) return null;
  const code = typeof s.code === 'number' ? s.code : null;
  const ended = code !== null || !lockHeld(readLock(home), clockAt(now));
  return {
    state: !ended ? 'running' : code === 0 ? 'done' : 'failed',
    from, to, started_at: text('started_at'), ended_at: text('ended_at'), code,
    log: logTail(home, ended ? text('log') : null),
  };
}

// Runs that would be cut short: their calls in flight would be paid for again when they resume after the update.
// A paused run picks up after it as it is. Once the update holds its lock, no run starts or resumes until it ends.
function runsGoing(userId: string): number {
  return db.prepare(`SELECT (SELECT COUNT(*) FROM ai_runs WHERE user_id = ? AND status IN ('pending', 'running'))
    + (SELECT COUNT(*) FROM http_runs WHERE user_id = ? AND status IN ('pending', 'running'))`)
    .pluck().get(userId, userId) as number;
}

export type StartFail = { fail: 'how' | 'current' | 'running' | 'runs' | 'start'; message: string };
type Start = typeof startUpdater;
let startForTests: Start | null = null;
// Tests only: record the start instead of running an update.
export function setUpdateStartForTests(start: Start | null): void { startForTests = start; }

// Starts the update to `latest` (the release the check found), or says why not.
export function startUpdate(latest: string | null, userId: string): { ok: UpdateRun } | StartFail {
  const how = updateHow();
  if (how !== 'button') return { fail: 'how', message: HOW_WORDS[how] };
  const home = installFolder()!;
  const from = runningVersion().version;
  const a = latest ? parseTag(latest) : null, b = from ? parseTag(from) : null;
  if (!latest || !VERSION.test(latest) || !from || !a || !b || compareVersions(a, b) <= 0) {
    return { fail: 'current', message: 'Cubex is on the latest release it knows of. Check for a new one first.' };
  }
  if (updateRun()?.state === 'running') return { fail: 'running', message: 'An update is already running.' };
  // `cubex update` in a terminal, or the install command, holds the installer's own lock, which would refuse this one.
  const installing = file(home, '.install-lock');
  if (fs.existsSync(installing)) {
    return { fail: 'running', message: 'Another install or update is running (cubex update, or the install command).'
      + ` If none is, delete ${installing} and try again.` };
  }
  const going = runsGoing(userId);
  if (going > 0) {
    return { fail: 'runs', message: `${going === 1 ? 'A run is' : `${going} runs are`} going. The update stops `
      + 'Cubex, so its calls in flight would be paid for again: wait for the runs to finish, or pause them, first.' };
  }
  const lock = lockPath(home);
  const now = new Date();
  try {
    if (fs.existsSync(lock) && !lockHeld(readLock(home), clockAt(now.getTime()))) fs.rmSync(lock, { force: true });
    fs.writeFileSync(lock, `starting ${now.toISOString()}\n`, { flag: 'wx' });
  } catch {
    return { fail: 'running', message: 'An update is already running.' };
  }
  try {
    const name = process.platform === 'win32' ? 'cubex-update-run.ps1' : 'cubex-update-run.sh';
    const script = file(home, name);
    fs.copyFileSync(file(home, path.join('app', 'bin', name)), script);
    fs.rmSync(file(home, 'update.log'), { force: true });
    fs.writeFileSync(file(home, 'update-status.json'),
      `${JSON.stringify({ from, to: latest, started_at: now.toISOString() })}\n`);
    (startForTests ?? startUpdater)(updaterStarter(), home, script, from, latest, why => gaveUp(home, why));
  } catch (error) {
    // Nothing started: no update to show as failed.
    fs.rmSync(lock, { force: true });
    fs.rmSync(file(home, 'update-status.json'), { force: true });
    if (!(error instanceof UpdateStartError)) throw error;
    return { fail: 'start', message: `${error.message} Run cubex update on the computer Cubex runs on.` };
  }
  return { ok: updateRun()! };
}

// The detached updater couldn't start after all: the page says so at once, with why, instead of after the lock's
// two minutes.
function gaveUp(home: string, why: string): void {
  console.error(`The update couldn't start: ${why}`);
  if (!/^starting /.test(readLock(home).text ?? '')) return;
  fs.writeFileSync(file(home, 'update.log'), `The update couldn't start: ${why}\n`);
  fs.rmSync(lockPath(home), { force: true });
}

const HOW_WORDS: Record<Exclude<UpdateHow, 'button'>, string> = {
  pinned: 'This install stays on the version it was installed with. Run cubex update --ref <version> to move it.',
  docker: 'This Cubex runs in Docker, built from its folder: git pull there, then docker compose up -d --build (on '
    + 'Coolify, redeploy).',
  source: 'This Cubex runs from a source checkout: git pull, npm ci and npm run build, then start it again.',
};
