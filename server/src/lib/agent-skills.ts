// The agent plugin's skills (plugins/cubex/skills/<name>/SKILL.md), which get_tool_guide also answers with skill
// (services/tool-guide.ts), so an agent without the plugin can follow the same steps. One copy: the server build
// copies each SKILL.md to server/dist/skills (scripts/server-dist.mjs), so a release archive or a Docker image
// carries them, and a build reads only that copy: a build that lost it answers no skill, which the e2e test of the
// build catches (a fallback to the checkout's plugin folder would hide it there and fail only in Docker). Run from
// source (tsx: dev and unit tests), it reads the plugin's own files. Only SKILL.md is served, so a skill must hold
// its whole steps there. Read once, at first use.
import fs from 'node:fs';
import path from 'node:path';

export interface AgentSkill {
  name: string;
  // When to use it: the SKILL.md frontmatter's description.
  description: string;
  // The steps: SKILL.md after its frontmatter.
  steps: string;
}

// server/src/lib (tsx) to the plugin's skills; server/dist/lib (a build) to its own copy.
const DIR = __filename.endsWith('.ts')
  ? path.resolve(__dirname, '../../../plugins/cubex/skills') : path.resolve(__dirname, '../skills');
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FIELD = /^([a-z][a-z0-9_-]*):[ \t]*(.*)$/;

// Pure: a frontmatter line's value: plain (a " #" starts a comment), "double-quoted" (JSON's escapes) or
// 'single-quoted' ('' is a quote). YAML's block forms (| and >) and lists aren't read: our skills keep each field
// on its one line.
function fieldValue(raw: string): string | undefined {
  const v = raw.trim();
  if (v.startsWith('"')) {
    try { const s: unknown = JSON.parse(v); return typeof s === 'string' ? s : undefined; } catch { return undefined; }
  }
  if (v.startsWith('\'')) return v.length > 1 && v.endsWith('\'') ? v.slice(1, -1).replace(/''/g, '\'') : undefined;
  const plain = v.replace(/\s+#.*$/, '');
  return plain === '' || /^[|>[{#]/.test(plain) ? undefined : plain;
}

// Pure: one SKILL.md's text as a skill, or why it isn't one. Its name must be its folder's (as Agent Skills asks).
export function parseSkill(folder: string, text: string): AgentSkill | { error: string } {
  // A byte order mark some editors write first would hide the frontmatter.
  const doc = (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n/g, '\n');
  const m = /^---\n([\s\S]*?)\n---\n/.exec(doc);
  if (!m) return { error: `${folder}/SKILL.md has no frontmatter` };
  const front: Record<string, string | undefined> = {};
  for (const line of m[1].split('\n')) {
    const f = FIELD.exec(line);
    if (f) front[f[1]] = fieldValue(f[2]);
  }
  if (front.name !== folder || !NAME.test(folder)) {
    return { error: `${folder}/SKILL.md names ${String(front.name)}, not its folder` };
  }
  const description = front.description?.trim();
  if (!description) return { error: `${folder}/SKILL.md has no one-line description` };
  const steps = doc.slice(m[0].length).trim();
  if (!steps) return { error: `${folder}/SKILL.md has no steps` };
  return { name: folder, description, steps };
}

function readSkills(dir: string): AgentSkill[] {
  const out: AgentSkill[] = [];
  for (const folder of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, folder, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const skill = parseSkill(folder, fs.readFileSync(file, 'utf8'));
    if ('error' in skill) console.warn(`[agent-skills] skipped: ${skill.error}`);
    else out.push(skill);
  }
  return out;
}

let cached: AgentSkill[] | null = null;

// Every skill, by name. Empty (with a warning) when this build has none, which the e2e test of the build rules out.
export function agentSkills(): AgentSkill[] {
  if (cached) return cached;
  const found = fs.existsSync(DIR);
  if (!found) console.warn(`[agent-skills] no skills at ${DIR}: get_tool_guide answers no skill`);
  cached = found ? readSkills(DIR) : [];
  return cached;
}

export function agentSkill(name: string): AgentSkill | undefined {
  return agentSkills().find(s => s.name === name);
}
