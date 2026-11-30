// Settings' "Update now" (lib/self-update.ts): where the updater starts, since the update stops Cubex first and must
// not stop with it, and with what environment.
// - Linux, Cubex running as its own systemd user service (its cgroup is that unit's): a transient unit of its own
//   (systemd-run --user), outside Cubex's cgroup, which stopping Cubex's unit ends whole. The installer starts Cubex
//   again through systemd, in Cubex's own unit. If systemd-run fails, nothing starts: a child left in Cubex's cgroup
//   would end with it, midway. Started from any other unit (a CI runner's, another service's shell), Cubex is a plain
//   background process that the installer starts again from inside the updater: a unit of the updater's own would
//   stop it as the update ends, so it starts detached, as it also does with no user manager;
// - macOS (a launchd login item, which stops Cubex's process group) and a plain background process: detached, in
//   a session of its own;
// - Windows: the script starts itself as a one-time scheduled task, or (no tasks) from a launcher that exits at
//   once, so `cubex stop`'s tree kill (taskkill /t) can't reach it.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import {
  DB_CHECKED_ENV, UPDATE_ERROR_CHARS, UPDATE_SYSTEMD_RUN_MS, UPDATE_WINDOWS_START_MS, WAL_WATCHED_ENV,
} from './constants';

export type Starter = 'systemd' | 'detached' | 'windows';

// The updater couldn't start: nothing runs, and the message says why.
export class UpdateStartError extends Error {}

// Pure: where the updater starts, from the platform, the server's environment and, on Linux, its cgroups
// (/proc/self/cgroup): a unit of its own only when Cubex runs in its own service's unit (bin/cubex-service.sh).
export function starterFor(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, cgroups: string | null = null): Starter {
  if (platform === 'win32') return 'windows';
  const unit = `/${env.CUBEX_SERVICE_UNIT || 'cubex'}.service`;
  const inUnit = (cgroups ?? '').split(/\r?\n/).some(line => line.trimEnd().endsWith(unit));
  return platform === 'linux' && env.INVOCATION_ID && inUnit ? 'systemd' : 'detached';
}

// This server's starter (starterFor, from what it runs in).
export function updaterStarter(): Starter {
  let cgroups: string | null = null;
  if (process.platform === 'linux') try { cgroups = fs.readFileSync('/proc/self/cgroup', 'utf8'); } catch { /**/ }
  return starterFor(process.platform, process.env, cgroups);
}

// What the updater doesn't take from the server's environment: the markers this server set on itself for the threads
// it starts (DB_CHECKED_ENV would make a Cubex the update starts in the background skip its database check, on the
// boot that runs the new migrations), and the systemd unit Cubex runs in, which the updater isn't part of.
const NOT_PASSED = [DB_CHECKED_ENV, WAL_WATCHED_ENV, 'INVOCATION_ID', 'JOURNAL_STREAM', 'NOTIFY_SOCKET'];

// Pure: the updater's environment. The rest is kept: the download and `npm ci` may need a proxy, a CA file or npm's
// own settings from it. Names compare case-blind, as Windows reads them.
export function updaterEnv(env: NodeJS.ProcessEnv, home: string): NodeJS.ProcessEnv {
  const drop = new Set(NOT_PASSED.map(k => k.toUpperCase()));
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (!drop.has(k.toUpperCase())) out[k] = v;
  out.CUBEX_HOME = home;
  return out;
}

// Pure: systemd-run's arguments. systemd expands $NAME in a command's words, so a $ in a path goes in as $$.
export function systemdRunArgs(unit: string, home: string, script: string, from: string, to: string): string[] {
  const word = (s: string) => s.replace(/\$/g, () => '$$');
  return ['--user', '--collect', '--quiet', `--unit=${unit}`, `--setenv=CUBEX_HOME=${home}`,
    `--working-directory=${home}`, '/bin/sh', word(script), word(home), from, to];
}

// Windows PowerShell by its full path: a bare name is looked up in the working folder first.
const powershell = () =>
  path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const why = (out: SpawnSyncReturns<string>) =>
  (out.stderr || out.error?.message || `exit code ${out.status}`).trim().slice(0, UPDATE_ERROR_CHARS);

// Starts the updater (bin/cubex-update-run.sh or .ps1, copied to `home`), or throws UpdateStartError. `gone`: the
// detached updater couldn't start after all, which spawn reports a moment later.
export function startUpdater(starter: Starter, home: string, script: string, from: string, to: string,
  gone: (why: string) => void): void {
  const env = updaterEnv(process.env, home);
  if (starter === 'systemd') {
    const out = spawnSync('systemd-run', systemdRunArgs(`cubex-update-${Date.now()}`, home, script, from, to),
      { env, encoding: 'utf8', timeout: UPDATE_SYSTEMD_RUN_MS });
    if (out.status === 0) return;
    throw new UpdateStartError(`systemd couldn't start the update outside Cubex's service (${why(out)}).`);
  }
  if (starter === 'windows') {
    const out = spawnSync(powershell(), ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Start',
      '-CubexHome', home, '-From', from, '-To', to],
    { env, encoding: 'utf8', timeout: UPDATE_WINDOWS_START_MS, windowsHide: true });
    if (out.status !== 0) throw new UpdateStartError(`Windows couldn't start the update (${why(out)}).`);
    return;
  }
  const child = spawn('/bin/sh', [script, home, from, to], { cwd: home, env, detached: true, stdio: 'ignore' });
  child.on('error', e => gone(e.message));
  child.unref();
}
