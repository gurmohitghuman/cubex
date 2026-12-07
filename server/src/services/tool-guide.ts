// get_tool_guide (mcp/tools-guide.ts): the details a tool's description in tools/list leaves out, from its guide
// (mcp/guides), or with skill a skill's steps for a common job (lib/agent-skills.ts, the agent plugin's skills);
// without either, the tools that have a guide and the skills. A name that is no tool or skill gets the close ones.
import { closeMatches } from '../lib/close-matches';
import { agentSkill, agentSkills } from '../lib/agent-skills';
import { TOOL_ANNOTATIONS } from '../mcp/tool-annotations';
import { TOOL_GUIDES } from '../mcp/guides';
import { guideText } from '../mcp/guides/guide';
import type { ToolName } from '../mcp/tool-outputs';

export type SkillSummary = { name: string; description: string };
export type ToolGuideAnswer =
  | { tool: string; guide: string }
  | { skill: string; description: string; guide: string }
  | { tools: string[]; skills: SkillSummary[] };
type Answer = { ok: ToolGuideAnswer } | { error: string };

const shown = (name: string) => JSON.stringify(name.length > 60 ? `${name.slice(0, 57)}...` : name);

function skillGuide(skill: string): Answer {
  const name = skill.trim();
  const found = agentSkill(name);
  if (found) return { ok: { skill: found.name, description: found.description, guide: found.steps } };
  const names = agentSkills().map(s => s.name);
  if (!names.length) return { error: 'This Cubex build has no skills.' };
  const close = closeMatches(name, names, n => [n]);
  return { error: `No skill is named ${shown(name)}.${close.length ? ` Close matches: ${close.join(', ')}.` : ''} `
    + `The skills: ${names.join(', ')}.` };
}

// A blank tool or skill counts as not given: some clients send "" for an optional field they leave empty.
const given = (v: string | undefined) => (v !== undefined && v.trim() !== '' ? v : undefined);

export function toolGuide(toolArg: string | undefined, skillArg?: string): Answer {
  const tool = given(toolArg), skill = given(skillArg);
  if (tool !== undefined && skill !== undefined) return { error: 'Pass tool or skill, not both.' };
  if (skill !== undefined) return skillGuide(skill);
  if (tool === undefined) {
    const skills = agentSkills().map(({ name, description }) => ({ name, description }));
    return { ok: { tools: Object.keys(TOOL_GUIDES).sort(), skills } };
  }
  const name = tool.trim();
  const guide = Object.prototype.hasOwnProperty.call(TOOL_GUIDES, name) ? TOOL_GUIDES[name as ToolName] : undefined;
  if (guide) return { ok: { tool: name, guide: guideText(guide) } };
  if (Object.prototype.hasOwnProperty.call(TOOL_ANNOTATIONS, name)) {
    return { ok: { tool: name, guide: `${name} has no guide: its description in the tool list says it all.` } };
  }
  const close = closeMatches(name, Object.keys(TOOL_ANNOTATIONS), n => [n]);
  return { error: `No tool is named ${shown(name)}.${close.length ? ` Close matches: ${close.join(', ')}.` : ''} `
    + 'get_tool_guide without tool lists the tools that have a guide, and the skills.' };
}
