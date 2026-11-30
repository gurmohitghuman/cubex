// Settings' "Update now" (lib/self-update.ts): update.lock in the install folder. A start writes "starting <time>"
// there (an exclusive create); the updater (bin/cubex-update-run.sh, .ps1) then writes its pid and removes the file as
// it ends. While the lock holds, no other update starts, and no run starts or resumes (services/run-seed.ts,
// services/run-lifecycle.ts): the update stops Cubex a minute or two after it starts, and a run cut short then pays
// for its calls in flight again when it resumes.
import fs from 'node:fs';
import path from 'node:path';
import { installFolder } from './cubex-version';
import { UPDATE_LOCK_GRACE_MS, UPDATE_LOCK_STALE_MS, UPDATE_STARTING_MS } from './constants';

export interface LockRead { text: string | null; writtenAt: number | null }
// now (ms); isAlive answers for a pid (tests pass their own); firstUntouched: when an untouched lock (by its key) was
// first seen so, recording now the first time (clockAt keeps it; without it, an untouched lock counts as gone at once).
export interface LockClock {
  now: number;
  isAlive?: (pid: number) => boolean;
  firstUntouched?: (key: string) => number;
}

export const UPDATING_MESSAGE = 'Cubex is updating: it stops in a moment and is back in a minute or two. Start or '
  + 'resume the run then.';
// A refusal that passes once the update ends (a setup run's step waits for it: services/setup-runner.ts).
export const isUpdatingMessage = (message: string): boolean => message === UPDATING_MESSAGE;

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

// Pure: whether a lock still holds. "starting <time>": for UPDATE_STARTING_MS around that time (a clock set back
// doesn't stretch it). A pid: while it lives and the lock was touched within UPDATE_LOCK_STALE_MS (the updater touches
// it as it runs). Untouched while the pid lives: the updater is gone and another program has its pid, or the computer
// just woke from sleep; held for UPDATE_LOCK_GRACE_MS from when that was first seen, past the updater's next touch.
// Empty: the updater writing its pid at this instant, held as a start.
export function lockHeld(lock: LockRead, clock: LockClock): boolean {
  if (lock.text === null) return false;
  const t = lock.text.trim();
  const touched = (ms: number) => lock.writtenAt !== null && Math.abs(clock.now - lock.writtenAt) < ms;
  if (t === '') return touched(UPDATE_STARTING_MS);
  if (/^\d+$/.test(t)) {
    if (!(clock.isAlive ?? alive)(Number(t))) return false;
    if (touched(UPDATE_LOCK_STALE_MS)) return true;
    const since = clock.firstUntouched ? clock.firstUntouched(`${t}@${lock.writtenAt}`) : -Infinity;
    return clock.now - since < UPDATE_LOCK_GRACE_MS;
  }
  const m = /^starting (\S+)$/.exec(t);
  return !!m && Math.abs(clock.now - Date.parse(m[1])) < UPDATE_STARTING_MS;
}

export const lockPath = (home: string): string => path.join(home, 'update.lock');

// The lock's text and when it was last written, or nulls when there is none.
export function readLock(home: string): LockRead {
  try {
    const file = lockPath(home);
    const text = fs.readFileSync(file, 'utf8');
    return { text, writtenAt: fs.statSync(file).mtimeMs };
  } catch {
    return { text: null, writtenAt: null };
  }
}

// The one lock's untouched sighting, kept across reads (the run gates, the page's polls, a start).
let untouched: { key: string; since: number } | null = null;
export function clockAt(now = Date.now()): LockClock {
  return {
    now,
    firstUntouched: key => {
      if (untouched?.key !== key) untouched = { key, since: now };
      return untouched.since;
    },
  };
}

// Whether an update started from Settings holds this install now (never off an install the installer made).
export function updateUnderway(): boolean {
  const home = installFolder();
  return home !== null && lockHeld(readLock(home), clockAt());
}
