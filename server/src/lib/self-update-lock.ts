// Settings' "Update now" (lib/self-update.ts): update.lock in the install folder. A start writes "starting <time>"
// there (an exclusive create); the updater (bin/cubex-update-run.sh, .ps1) then writes its pid and removes the file as
// it ends. While the lock holds, no other update starts, and no run starts or resumes (services/run-seed.ts,
// services/run-lifecycle.ts): the update stops Cubex a minute or two after it starts, and a run cut short then pays
// for its calls in flight again when it resumes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installFolder } from './cubex-version';
import { UPDATE_BOOT_SLACK_MS, UPDATE_LOCK_MAX_MS, UPDATE_STARTING_MS } from './constants';

export interface LockRead { text: string | null; writtenAt: number | null }
// now and when the computer last started (ms); isAlive answers for a pid (tests pass their own).
export interface LockClock { now: number; bootAt: number; isAlive?: (pid: number) => boolean }

export const UPDATING_MESSAGE = 'Cubex is updating: it stops in a moment and is back in a minute or two. Start or '
  + 'resume the run then.';

const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
};

// Pure: whether a lock still holds. "starting <time>": for UPDATE_STARTING_MS around that time (a clock set back
// doesn't stretch it). A pid: while it lives, unless the lock was written before the computer last started or more
// than UPDATE_LOCK_MAX_MS ago, when the updater is gone and its pid may be another program's.
export function lockHeld(lock: LockRead, clock: LockClock): boolean {
  if (lock.text === null) return false;
  const t = lock.text.trim();
  if (/^\d+$/.test(t)) {
    const at = lock.writtenAt;
    if (at !== null && (at < clock.bootAt || clock.now - at > UPDATE_LOCK_MAX_MS)) return false;
    return (clock.isAlive ?? alive)(Number(t));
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

export function clockAt(now = Date.now()): LockClock {
  return { now, bootAt: now - os.uptime() * 1000 - UPDATE_BOOT_SLACK_MS };
}

// Whether an update started from Settings holds this install now (never off an install the installer made).
export function updateUnderway(): boolean {
  const home = installFolder();
  return home !== null && lockHeld(readLock(home), clockAt());
}
