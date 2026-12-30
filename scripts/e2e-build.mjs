// Which half of the build (server, client) must be built again before the end-to-end tests run: one whose sources and
// built files are byte for byte what they were when the scripts here last built it is kept. A build takes several
// seconds and most of a gigabyte of memory, and most changes touch one half or only the tests.
//
// After a build, noteBuilt() keeps two hashes in node_modules/.cache: of what the half is built from, and of what came
// out. Either one differing means building again, so a half built by hand, by `npm run dev` or from another branch,
// or with a file missing, is never taken for this one. No note is kept when a source was written while its half was
// being built, even if it was put back: the build may hold what was there in between. A fresh install clears the notes
// with node_modules. What it can't see is a package edited by hand in node_modules: delete client/dist or server/dist.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SHARED = ['package.json', 'package-lock.json', '.npmrc', '.browserslistrc', 'node_modules/.package-lock.json'];
export const HALVES = {
  server: { from: ['server', 'plugins/cubex/skills', 'scripts/server-dist.mjs'], out: 'server/dist' },
  client: { from: ['client'], out: 'client/dist' },
};
// Not read by a build: what it makes, and the server's databases.
const SKIP = new Set(['client/dist', 'server/dist', 'server/data']);

// Every file under these paths, in the same order each time: visit(its path, its stat or undefined when missing).
// A folder is visited too, before what is in it: its stat tells when a file in it was added, renamed or removed.
function walk(root, paths, visit) {
  for (const rel of paths) {
    const stat = fs.statSync(path.join(root, rel), { throwIfNoEntry: false });
    visit(rel, stat);
    if (stat?.isDirectory()) {
      const names = fs.readdirSync(path.join(root, rel)).sort().map(name => `${rel}/${name}`);
      walk(root, names.filter(child => !SKIP.has(child)), visit);
    }
  }
}

function hashOf(root, paths, more = '') {
  const hash = createHash('sha256').update(more);
  walk(root, paths, (rel, stat) => {
    if (stat?.isDirectory()) return;
    // The length marks where a file's text ends.
    const text = stat ? fs.readFileSync(path.join(root, rel)) : null;
    hash.update(`${rel}\0${text ? text.length : 'missing'}\0`);
    if (text) hash.update(text);
  });
  return hash.digest('hex');
}

const inputsOf = half => [...HALVES[half].from, ...SHARED];

// What the half would be built from now. Vite reads VITE_* variables and NODE_ENV, its CSS tools BROWSERSLIST*.
export function sourcesOf(root, half, env = process.env, node = process.version) {
  const read = Object.keys(env).filter(k => /^(VITE_|BROWSERSLIST)|^NODE_ENV$/.test(k));
  const settings = read.sort().map(k => [k, env[k]]);
  return hashOf(root, inputsOf(half), JSON.stringify([node, settings]));
}

// Was any of them written since then? By when the file itself last changed (ctime), which putting back the old text,
// or an old modification time, doesn't undo. Not the half's own folder, as the build makes dist in it: a file added
// right there and removed again within one build goes unseen.
export function writtenSince(root, half, ms) {
  let written = false;
  walk(root, inputsOf(half), (rel, stat) => { if (stat && rel !== half && stat.ctimeMs >= ms) written = true; });
  return written;
}

const noteFile = (root, half) => path.join(root, 'node_modules', '.cache', `cubex-build-${half}.json`);

// Is this half's build the one noted, made from exactly these sources?
export function isKept(root, half, sources) {
  try {
    const note = JSON.parse(fs.readFileSync(noteFile(root, half), 'utf8'));
    return note.sources === sources && note.built === hashOf(root, [HALVES[half].out]);
  } catch {
    return false;
  }
}

// sources: sourcesOf() from before the build.
export function noteBuilt(root, half, sources) {
  const file = noteFile(root, half);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ sources, built: hashOf(root, [HALVES[half].out]) }));
}

const dropNote = (root, half) => fs.rmSync(noteFile(root, half), { force: true });

// Builds what changed; build(half) resolves to its exit code. Returns the half that failed, or null.
export async function buildChanged(root, build, log = console.log) {
  for (const half of Object.keys(HALVES)) {
    const started = Date.now();
    const sources = sourcesOf(root, half);
    if (isKept(root, half, sources)) { log(`[build] ${half}: unchanged since the last build, kept`); continue; }
    log(`[build] ${half} ...`);
    if (await build(half) !== 0) return half;
    if (!writtenSince(root, half, started)) { noteBuilt(root, half, sources); continue; }
    dropNote(root, half);
    log(`[build] ${half}: a source was written meanwhile, so the next run builds it again`);
  }
  return null;
}
