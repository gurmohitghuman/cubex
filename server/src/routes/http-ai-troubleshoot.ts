import express from 'express';
import { db } from '../lib/db';
import { authenticateToken, AuthRequest } from '../middleware/auth';
import { resolveAiModel } from '../lib/ai-model-resolve';
import { getOpenRouterClient } from '../services/openrouter';
import { redactSecrets } from '../lib/http-request';
import { safeParseJSON, toModalConfig } from '../lib/http-config-shape';
import { usageOf } from '../lib/responses-adapter';
import { recordOneCall } from '../services/usage-calls';
import { getSheetColumns } from '../lib/sql-helpers';
import { templateTokenIs } from '../lib/template-token-match';
import { extractTemplateTokenNames } from '../lib/http-request-template';
import { lookupApiKey } from '../lib/http-api-key-lookup';
import {
  hideEchoes, hideKeys, holdsStandIn, keysFit, putKeysBack, siteOf, withoutStandIns, type HelperConfig, type HiddenKeys,
} from '../lib/http-config-keys';

const router = express.Router();

// POST /http/troubleshoot-config — "AI fix this" given a failed preview.
//
// User has already auto-filled and tried; the preview returned errors. We
// send the model the original goal, the request shape it built, and the
// upstream error response(s). The model proposes a corrected HTTPAPIConfig
// — typically fixing wrong header name, wrong endpoint path, missing query
// param, etc.
//
// The model never sees a real key: each one in the request (a header, the address, the query, the body) is shown as
// [KEY_1], [KEY_2]… and put back in the answer, wherever the model moved it (lib/http-config-keys.ts). References
// ({{key_name}}, /key_name) stay as they are: they aren't secrets themselves.
router.post('/troubleshoot-config', authenticateToken, async (req: AuthRequest, res) => {
  try {
    const { goal, sheetId, currentConfig, errorSamples } = req.body as {
      goal?: unknown; sheetId?: unknown; currentConfig?: unknown; errorSamples?: unknown;
    };
    if (typeof sheetId !== 'string' || !sheetId) {
      return res.status(400).json({ error: 'sheetId is required' });
    }
    if (!currentConfig || typeof currentConfig !== 'object') {
      return res.status(400).json({ error: 'currentConfig is required' });
    }
    if (!Array.isArray(errorSamples) || errorSamples.length === 0) {
      return res.status(400).json({ error: 'errorSamples is required' });
    }

    const sheet = db.prepare('SELECT id FROM sheets WHERE id = ? AND user_id = ? AND trash_id IS NULL')
      .get(sheetId, req.userId!);
    if (!sheet) return res.status(404).json({ error: 'Sheet not found' });

    // Strict, same as AI columns / generate-config: bills the user's key, so it
    // only runs on a chosen model (sheet default > account default, no fallback).
    const model = resolveAiModel(undefined, sheetId, req.userId!);
    if (!model) {
      return res.status(400).json({
        error: 'No AI model set. Choose a default model in Settings to use AI-assisted config generation.',
      });
    }

    const before = currentConfig as HelperConfig;
    const columns = getSheetColumns(sheetId, req.userId!);
    const saved = new Set(db.prepare('SELECT name FROM api_keys WHERE user_id = ?')
      .pluck().all(req.userId!) as string[]);
    const hidden = hideKeys(before, name => saved.has(name) || columns.some(c => templateTokenIs(name, c)));
    // A saved key the request names can come back in the API's error too: there it reads as its {{name}}.
    const echoes: HiddenKeys = new Map(hidden.keys);
    for (const name of extractTemplateTokenNames(JSON.stringify(before))) {
      const key = saved.has(name) ? lookupApiKey(req.userId!, name) : null;
      if (key) echoes.set(`{{${name}}}`, { key, inJson: false });
    }
    // Upstream error bodies can echo the user's own API key. Hide the keys the request holds or names, then anything
    // else shaped like one (redactSecrets), BEFORE truncating, so one straddling the 800-char boundary is caught.
    const clean = (text: string) => redactSecrets(hideEchoes(text, echoes));
    const samplesText = (errorSamples as any[])
      .slice(0, 3)
      .map((s, i) => `Sample ${i + 1}: ${truncate(clean(typeof s === 'string' ? s : JSON.stringify(s)), 800)}`)
      .join('\n\n');

    const userMessage = JSON.stringify({
      goal: typeof goal === 'string' ? clean(goal) : '(not provided)',
      currentConfig: hidden.config,
      errorSamples: samplesText,
    }, null, 2);

    const openai = await getOpenRouterClient(req.userId!);
    const completion = await openai.chat.completions.create({
      model,
      messages: [
        { role: 'system', content: TROUBLESHOOT_SYSTEM_PROMPT },
        { role: 'user', content: userMessage },
      ],
      temperature: 0.2,
      max_tokens: 1500,
      // OpenRouter says what the call cost: it goes in the usage history (services/usage-calls.ts).
      ...({ usage: { include: true } } as object),
    });
    recordOneCall(req.userId!, sheetId, usageOf(completion as never));

    const raw = completion.choices[0]?.message?.content || '';
    const parsed = safeParseJSON(raw);
    if (!parsed) {
      return res.status(502).json({
        error: 'AI returned an unparseable response. Try editing the config manually.',
        raw: raw.slice(0, 500),
      });
    }
    if (typeof (parsed as any).explanation !== 'string') {
      return res.status(502).json({ error: 'AI did not explain its fix.' });
    }
    const config = toModalConfig(parsed);
    if (!config) {
      return res.status(502).json({ error: 'AI returned an unexpected config shape.' });
    }
    const fit = keysFit(before.endpointUrl ?? '', config.endpointUrl);
    res.json({
      config: putKeysBack(config, hidden.keys, fit),
      explanation: withoutStandIns((parsed as any).explanation) + (fit ? '' : siteNote(config, saved)),
    });
  } catch (error: any) {
    const msg = error?.message || 'Failed to troubleshoot';
    if (msg.includes('OpenRouter API key not configured')) {
      return res.status(400).json({ error: 'Set your OpenRouter API key in Settings first.' });
    }
    console.error('http-ai-troubleshoot error:', error);
    res.status(500).json({ error: 'Failed to troubleshoot' });
  }
});

const TROUBLESHOOT_SYSTEM_PROMPT = `You debug HTTP API configurations for a no-code spreadsheet enrichment tool.

The user previously auto-generated a request config, ran it on a sample row, and got an error. Your job: read the request shape and the upstream error, propose a corrected config, and explain what you changed in one sentence.

Common fixes you should consider:
- Wrong header name (e.g. provider wants X-API-Key, not Authorization).
- Wrong endpoint path (e.g. /v1/users instead of /api/users, or vice versa).
- Missing required query param visible in the error message.
- Wrong HTTP method (e.g. needs POST with a body, not GET).
- Extra path segments from a docs viewer URL leaking into the endpoint.

If the upstream error is purely an authentication failure (401/403) and the header shape looks correct, the user's API key is probably wrong/expired — say so in the explanation and DO NOT change the config in a way that hides the real cause.

Output ONLY a strict JSON object with this exact shape (no markdown):
{
  "method": "GET" | "POST" | "PUT" | "DELETE",
  "endpointUrl": string,
  "queryParams": [{ "key": string, "value": string }],
  "headers": [{ "key": string, "value": string }],
  "body": string,
  "responseMapping": [{ "jsonPath": string, "columnName": string }],
  "explanation": string  // ONE plain-English sentence on what you changed and why
}

Preserve user-supplied values unless changing them is the fix:
- Keep references as they are: {{name}} and /name stand for a column or a saved API key, and Cubex fills them in for each row. They are not broken values. Write any reference you add as {{name}}: a /name inside the URL path is sent as written.
- [KEY_1], [KEY_2] and so on stand for the user's real keys, hidden from you. Write them back exactly as they are. You may move one, to another header for example.
- Keep responseMapping entries the user already added.
- Only edit fields you're changing as part of the fix.`;

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n) + '… (truncated)';
}

// What the person is told when the fix calls another site than their request did, before they apply it: a key they
// pasted is left out then (putKeysBack), and one named as a reference would go there.
function siteNote(answer: HelperConfig, saved: Set<string>): string {
  const other = ` This calls a different website (${siteOf(answer.endpointUrl ?? '') || 'unknown'}).`;
  if (holdsStandIn(answer)) return `${other} Your key was left out: put it in again if you trust it.`;
  const names = extractTemplateTokenNames(JSON.stringify(answer));
  return names.some(n => saved.has(n)) ? `${other} Apply it only if you trust it with your saved key.` : '';
}

export default router;
