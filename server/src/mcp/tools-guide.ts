// get_tool_guide: a tool's guide, the details its description leaves out (services/tool-guide.ts, from
// mcp/guides), or a skill's steps for a common job (lib/agent-skills.ts). Read-only; the scope check stays the
// first statement.
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/server';
import { toolGuide } from '../services/tool-guide';
import { McpAuthCtx, ok, err, missingScope, registerTool } from './tool-helpers';
import { GUIDE_POINTER } from './guides/guide';

// When to load each skill, as the description lists them: a few words each, where its SKILL.md description says
// it at length. One per skill in plugins/cubex/skills (tests/unit/mcp-tool-guide.test.ts).
export const SKILL_SUMMARIES: Record<string, string> = {
  onboard: 'check the connection and explain what a sheet holds',
  'enrich-with-cost-control': 'before adding data that costs money: AI, HTTP API or paid enrichment',
  'clean-and-dedupe': 'tidy names, emails, domains or phones and remove duplicate rows, for free',
  'fix-failed-rows': 'find why rows failed and rerun only those',
  'trace-a-value': 'where a cell\'s value came from and what it cost',
  'check-limits': 'rows, money and request limits before a big job, or after one is refused',
};

const SKILL_LIST = Object.entries(SKILL_SUMMARIES).map(([name, when]) => `${name} (${when})`).join(', ');

export function registerToolGuideTool(server: McpServer, ctx: McpAuthCtx) {
  registerTool(server, 'get_tool_guide', {
    description:
      `The full details of a tool whose description ends with "${GUIDE_POINTER}": its edge cases, examples, `
      + 'long lists and rarer limits, and the whole notes of its long input fields. Read it before a first call '
      + 'of a paid or destructive tool, and after a call is refused. With skill instead of tool, the steps for a '
      + `common job; load the one that fits before you start it: ${SKILL_LIST}. Without tool or skill, it lists `
      + 'the tools that have a guide and the skills. Read-only: costs nothing.',
    inputSchema: {
      tool: z.string().max(200).optional()
        .describe('A tool\'s name, e.g. run_ai_column. Without tool or skill: the tools with a guide, and the '
          + 'skills.'),
      skill: z.string().max(200).optional()
        .describe('A skill\'s name, e.g. enrich-with-cost-control, in place of tool: its steps.'),
    },
  }, async ({ tool, skill }: { tool?: string; skill?: string }) => {
    const denied = missingScope(ctx, 'read');
    if (denied) return denied;
    const out = toolGuide(tool, skill);
    return 'error' in out ? err(out.error) : ok(out.ok);
  });
}
