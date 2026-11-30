// The running version and the release check (lib/cubex-version.ts, services/release-check.ts, migration 058).
// Re-exported from constants.ts.

import { envMs } from './env-int';

// Cubex's own repository: where releases are published and their notes live.
export const CUBEX_RELEASES_PAGE = 'https://github.com/gurmohitghuman/cubex/releases';
// Where the release check asks for the latest release: GitHub's releases API. An operator setting
// (the e2e harness points it at a local receiver), never user input.
export const RELEASE_CHECK_URL = process.env.RELEASE_CHECK_URL
  || 'https://api.github.com/repos/gurmohitghuman/cubex/releases/latest';
// At most one automatic check in this long, across restarts (release_tried_at).
export const RELEASE_CHECK_EVERY_MS = 24 * 60 * 60 * 1000;
// The first automatic look after a start, so a start never waits on it; then a look this often to see
// whether a day has passed.
export const RELEASE_CHECK_FIRST_MS = 60 * 1000;
export const RELEASE_CHECK_SWEEP_MS = 60 * 60 * 1000;
// "Check now" asks GitHub again only after this long since the last check went out; sooner, it answers with what
// that check kept. GitHub allows 60 unsigned calls an hour per address, and the daily check needs one of them.
// The e2e harness shortens it so specs can ask several times in a row.
export const RELEASE_CHECK_NOW_MIN_MS = envMs('RELEASE_CHECK_NOW_MIN_MS', 60 * 1000);
// One check gives up after this long, and reads at most this much of the answer.
export const RELEASE_CHECK_TIMEOUT_MS = 10_000;
export const RELEASE_CHECK_MAX_BYTES = 512 * 1024;

// Settings' "Update now" (lib/self-update.ts). A start's lock ("starting <time>") is given up after this long without
// the updater's pid in it: the updater never started.
export const UPDATE_STARTING_MS = 2 * 60 * 1000;
// The updater touches its lock every 20 seconds while the update runs (bin/cubex-update-run.sh, .ps1;
// CUBEX_UPDATE_BEAT_S): a lock with a pid holds while that pid lives and the lock was touched within this long. Left
// untouched, its updater is gone (a restart or a kill midway) and its pid may be another program's by then.
export const UPDATE_LOCK_STALE_MS = 2 * 60 * 1000;
// A computer that slept wakes with the lock looking untouched (the updater's waits stopped while it slept; the
// clock didn't), so an untouched lock whose pid lives counts as gone only this long after the server first saw it so:
// past the updater's next touch.
export const UPDATE_LOCK_GRACE_MS = 45_000;
// Settings shows the update's last lines, at most this many characters of them.
export const UPDATE_LOG_LINES = 15;
export const UPDATE_LOG_CHARS = 2_000;
// Starting the updater gives up after this long: systemd-run on Linux, the scheduled task on Windows.
export const UPDATE_SYSTEMD_RUN_MS = 30_000;
export const UPDATE_WINDOWS_START_MS = 60_000;
// Why the updater couldn't start, as Settings shows it: at most this many characters.
export const UPDATE_ERROR_CHARS = 300;
