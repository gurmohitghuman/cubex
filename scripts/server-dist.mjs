// Finishes the server build after tsc: copies the SQL migrations next to the compiled code, copies the agent
// plugin's skills (each SKILL.md, which get_tool_guide answers: server/src/lib/agent-skills.ts) to
// server/dist/skills, and marks server/dist as CommonJS (the root package.json says "type": "module", tsc emits
// require()).
// Plain Node, so it runs the same from cmd.exe, PowerShell and sh.
// Usage: node scripts/server-dist.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'server', 'dist');
const from = path.join(root, 'server', 'src', 'db', 'migrations');
const to = path.join(dist, 'db', 'migrations');

// Start empty, so a migration renamed or removed in src never lingers in dist.
fs.rmSync(to, { recursive: true, force: true });
fs.mkdirSync(to, { recursive: true });
for (const name of fs.readdirSync(from)) {
  if (name.endsWith('.sql')) fs.copyFileSync(path.join(from, name), path.join(to, name));
}

// The same for the skills. A build without them would answer no skill, so a missing folder stops it
// (a Docker build needs plugins/cubex/skills in its context: .dockerignore keeps it).
const skillsFrom = path.join(root, 'plugins', 'cubex', 'skills');
const skillsTo = path.join(dist, 'skills');
if (!fs.existsSync(skillsFrom)) {
  console.error(`server-dist: ${skillsFrom} is missing, so the build would have no skills`);
  process.exit(1);
}
fs.rmSync(skillsTo, { recursive: true, force: true });
let skills = 0;
for (const name of fs.readdirSync(skillsFrom)) {
  const file = path.join(skillsFrom, name, 'SKILL.md');
  if (!fs.existsSync(file)) continue;
  fs.mkdirSync(path.join(skillsTo, name), { recursive: true });
  fs.copyFileSync(file, path.join(skillsTo, name, 'SKILL.md'));
  skills++;
}
if (!skills) {
  console.error(`server-dist: no SKILL.md in ${skillsFrom}`);
  process.exit(1);
}
fs.writeFileSync(path.join(dist, 'package.json'), '{"type":"commonjs"}\n');
