// `npm run reset-password` — set a new password for the Cubex account from the
// server's shell. This is the only recovery path: Cubex has no email and no
// reset link. Signs out every browser (bumps session_epoch).
//
//   local:   npm run reset-password
//   Docker:  docker compose exec cubex npm run reset-password
import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Writable } from 'node:stream';

// Same .env files as the server (server/.env, then the repo root). Everything
// that reads env at import time (db-path, db) is imported dynamically below, so
// it sees these values.
dotenv.config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
dotenv.config({ path: path.resolve(__dirname, '../../../.env'), quiet: true });

// The question goes straight to the terminal, and readline (which reads the keys) writes to a stream that drops
// everything, so neither the typed keys nor its redraws reach the screen. Muting readline's echo let its redraws
// through (they move the cursor and clear the line on their own): a Backspace, or typing past the terminal's edge
// (the 18th key after the 62-character question on 80 columns), wiped the line, question included.
function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const dropAll = new Writable({ write: (_chunk, _encoding, done) => done() });
    // Before the question: this turns the terminal's own echo off, so keys typed the moment it shows stay hidden.
    const rl = readline.createInterface({ input: process.stdin, output: dropAll, terminal: true });
    process.stdout.write(question);
    // Ctrl-C: say that nothing changed, rather than leaving the question on screen.
    rl.on('SIGINT', () => {
      rl.close();
      process.stdout.write('\nNothing was changed.\n');
      process.exit(130);
    });
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function main(): Promise<void> {
  if (!process.stdin.isTTY) {
    console.error('Run this in an interactive terminal (with Docker: docker compose exec cubex npm run reset-password).');
    process.exit(1);
  }
  // Before anything opens the database: a Node that can't hash passwords changes nothing.
  const { hashPassword, newPasswordError, passwordHashingUnavailable } = await import('../lib/password');
  const unusable = passwordHashingUnavailable();
  if (unusable) {
    console.error(unusable);
    process.exit(1);
  }
  const { DB_PATH } = await import('../lib/db-path');
  // Check before opening: opening a missing database would create an empty one.
  if (!fs.existsSync(DB_PATH)) {
    console.error(`No database at ${DB_PATH}. Set DB_PATH if Cubex keeps its data somewhere else.`);
    process.exit(1);
  }
  // Opening the database reads the whole file first to check it (lib/db.ts), unless this mark says it was checked.
  // The reset changes one row, a failed check only logs, and the server checks the file at each start, so the reset
  // skips that read: on a 1.1 GB database the screen sat on "Checking the database file" with no question in sight.
  const { DB_CHECKED_ENV } = await import('../lib/constants');
  process.env[DB_CHECKED_ENV] = DB_PATH;
  console.log(`Cubex data: ${DB_PATH}`);
  const { db } = await import('../lib/db');

  const user = db.prepare('SELECT id FROM users LIMIT 1').get() as { id: string } | undefined;
  if (!user) {
    console.log('No password has been set yet. Open Cubex in your browser to choose one.');
    return;
  }

  // Nothing shows while a password is typed, so the question says so: no echo looked like a stuck command.
  const password = await askHidden('New password (it stays hidden as you type, then press Enter): ');
  const invalid = newPasswordError(password);
  if (invalid) {
    console.error(invalid);
    process.exit(1);
  }
  if ((await askHidden('Type it again: ')) !== password) {
    console.error('The two passwords don\'t match. Nothing was changed.');
    process.exit(1);
  }

  db.prepare("UPDATE users SET password_hash = ?, session_epoch = session_epoch + 1, updated_at = datetime('now') WHERE id = ?")
    .run(await hashPassword(password), user.id);
  console.log('Password updated. Every browser has been signed out.');
}

main().catch((err) => {
  console.error('reset-password failed:', err);
  process.exit(1);
});
