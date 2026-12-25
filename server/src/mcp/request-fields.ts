// How many list items and fields an /mcp request holds besides a tool's arguments. The SDK checks those against its
// own schemas, which make an error object for every wrong one: a 2 MB `initialize` whose client listed 900,000 wrong
// icons grew the server by 3.5 GB and was answered with 219 MB. No real request holds more than a few dozen, so
// routes/mcp.ts refuses one past MCP_MAX_REQUEST_FIELDS. A tool's arguments, which can be long lists of rows, have
// their own check (argument-problems.ts). Walked with a stack, and stops at the first field too many.
import { MCP_MAX_REQUEST_FIELDS } from '../lib/api-v1-constants';

export const TOO_MANY_FIELDS = `Invalid Request: more than ${MCP_MAX_REQUEST_FIELDS.toLocaleString('en-US')} fields `
  + 'and list items besides a tool\'s arguments. Send only the ones the method takes.';

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function tooManyFields(body: unknown, max = MCP_MAX_REQUEST_FIELDS): boolean {
  const params = isObject(body) && body.method === 'tools/call' && isObject(body.params) ? body.params : null;
  const args = params && isObject(params.arguments) ? params.arguments : null;
  const stack: unknown[] = [body];
  let fields = 0;
  while (stack.length) {
    const v = stack.pop();
    if (v === null || typeof v !== 'object' || v === args) continue;
    const children = Array.isArray(v) ? v : Object.values(v);
    fields += children.length;
    if (fields > max) return true;
    for (const child of children) stack.push(child);
  }
  return false;
}
