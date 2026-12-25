// Which half of the build (server, client) must be built again before the end-to-end tests run: one whose sources and
// built files are byte for byte what they were when the scripts here last built it is kept. A build takes about 15
// seconds and a gigabyte of memory, and most changes touch one half or only the tests.
//
// After a build, noteBuilt() keeps two hashes in node_modules/.cache: of what the half is built from, and of what came
// out. Either one differing means building again, so a half built by hand, by `npm run dev` or from another branch,
// or with a file missing, is never taken for this one. A fresh install clears the notes with node_modules.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SHARED = ['package.json', 'package-lock.json', '.npmrc', 'node_modules/.package-lock.json'];
export const HALVES = {
  server: { from: ['server', 'plugins/cubex/skills', 'scripts/server-dist.mjs'], out: 'server/dist' },
  client: { from: ['client'], out: 'client/dist' },
};
// Not read by a build: what it makes, installed packages (their list is in SHARED) and the server's databases.
const SKIP = new Set(['client/dist', 'client/node_modules', 'server/dist', 'server/node_modules', 'server/data']);

function addFiles(hash, root, rel) {
  const full = path.join(root, rel);
  const stat = fs.statSync(full, { throwIfNoEntry: false });
  if (stat?.isDirectory()) {
    for (const name of fs.readdirSync(full).sort()) {
      const child = `${rel}/${name}`;
      if (!SKIP.has(child)) addFiles(hash, root, child);
    }
  } else {
    // The length marks where a file's text ends.
    const text = stat ? fs.readFileSync(full) : null;
    hash.update(`${rel}\0${text ? text.length : 'missing'}\0`);
    if (text) hash.update(text);
  }
}

function hashOf(root, paths, more = '') {
  const hash = createHash('sha256').update(more);
  for (const rel of paths) addFiles(hash, root, rel);
  return hash.digest('hex');
}

// What the half would be built from now. Vite reads VITE_* variables and NODE_ENV.
export function sourcesOf(root, half, env = process.env) {
  const settings = Object.keys(env).filter(k => k.startsWith('VITE_') || k === 'NODE_ENV').sort().map(k => [k, env[k]]);
  return hashOf(root, [...HALVES[half].from, ...SHARED], JSON.stringify([process.version, settings]));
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

// sources: sourcesOf() from before the build, so a file changed while it ran means building again next time.
export function noteBuilt(root, half, sources) {
  const file = noteFile(root, half);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ sources, built: hashOf(root, [HALVES[half].out]) }));
}

// Builds what changed; build(half) resolves to its exit code. Returns the half that failed, or null.
export async function buildChanged(root, build, log = console.log) {
  for (const half of Object.keys(HALVES)) {
    const sources = sourcesOf(root, half);
    if (isKept(root, half, sources)) { log(`[build] ${half}: unchanged since the last build, kept`); continue; }
    log(`[build] ${half} ...`);
    if (await build(half) !== 0) return half;
    noteBuilt(root, half, sources);
  }
  return null;
}
