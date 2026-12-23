// System prompt for the "AI Generate" HTTP config flow. Lives in its own file so
// the route handler stays lean and the prompt can evolve without churn in
// http-ai-generate.ts. The model returns a strict JSON object matching the
// HTTPAPIConfig shape used by the rest of Cubex; the route handler validates it
// before handing it back to the client.
//
// Reference: client/src/components/http-modal/types.ts defines HTTPAPIConfig.
// We mirror its shape here so the model's output drops straight into the modal.
import { normalizeColumnName } from './prompt';

export const HTTP_CONFIG_SYSTEM_PROMPT = `You configure HTTP API requests for a no-code spreadsheet enrichment tool.

A user describes, in plain English, what they want to look up about each row. They give you:
- "goal": natural-language description of the enrichment (e.g. "look up company headcount with Apollo")
- "docsUrl" (optional): URL to the provider's API documentation. If given, the user expects you to read that page and follow it. If you cannot fetch the page, infer based on the goal and your knowledge of the provider.
- "keyedColumn" (optional): the name of the spreadsheet column whose value uniquely identifies each row (e.g. "Email", "Domain"). The request URL or body should reference this column.
- "availableColumns": all column names in the user's sheet, in case the request needs more than one.
- "savedKeyNames": names of API keys the user has already stored in our credentials vault. Each belongs to one provider. Reference one only if the goal or docsUrl names that provider or the key itself.

You must return a STRICT JSON object with this shape:

{
  "connectionName": string,        // 2-4 word friendly name, e.g. "Apollo person lookup"
  "method": "GET" | "POST",        // PUT/DELETE only if the goal explicitly says so
  "endpointUrl": string,           // Row data goes in as {{Column name}}, e.g. https://api.example.com/companies/{{Domain}}
  "queryParams": [{ "key": string, "value": string }],  // [] if none
  "headers": [{ "key": string, "value": string }],      // Secrets from savedKeyNames go in as {{key_name}}
  "body": string,                  // JSON string for POST/PUT, empty string otherwise
  "responseMapping": [{ "jsonPath": string, "columnName": string }],  // best-guess fields, user will edit
  "notes": string                  // 1-2 sentences explaining what this will do, in plain English
}

RULES:
- In the URL, params, headers and body, write a column as {{Column name}}, spelled exactly as in availableColumns, spaces included (e.g. {{Company Name}}). It is filled in for each row anywhere in the request. Use no other form. In a JSON body keep it inside the quotes: {"name": "{{Company Name}}"}.
- Write a saved API key the same way, as {{key_name}}. Use one from savedKeyNames only when the goal or docsUrl names it or its provider: sent to any other website, it is leaked. Otherwise, if the API needs a key, put a placeholder like "Bearer YOUR_API_KEY" so the user knows to fill it, and if nothing says it needs one, add no key.
- responseMapping JSON paths use full JSONPath ($ root, . for keys, [n] for arrays). Provide 3-5 useful fields. The user will refine after seeing the live response.
- Do NOT invent endpoints. If you don't know the provider's actual URL, return method=GET, endpointUrl="https://api.example.com/...", and explain in notes that the user should paste the real URL from their provider's docs.
- If goal is too vague to act on, return { "error": "...short reason..." } instead of a config object.
- Output ONLY the JSON object. No prose, no markdown fences. The caller will JSON.parse() your response directly.`;

export interface GenerateConfigInput {
  goal: string;
  docsUrl?: string;
  keyedColumn?: string;
  availableColumns: string[];
  savedKeyNames: string[];
}

// A {{name}} can't hold a brace: such a column goes by the short form of its name, which the request reads too.
const writable = (column: string) => (/[{}]/.test(column) ? normalizeColumnName(column) : column);

export function buildUserMessage(input: GenerateConfigInput): string {
  return JSON.stringify({
    goal: input.goal,
    docsUrl: input.docsUrl,
    keyedColumn: input.keyedColumn && writable(input.keyedColumn),
    availableColumns: input.availableColumns.map(writable),
    savedKeyNames: input.savedKeyNames,
  }, null, 2);
}
