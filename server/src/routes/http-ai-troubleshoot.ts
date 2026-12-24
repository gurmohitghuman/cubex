import express from 'express';
import { db } from '../lib/db';
import { authenticateToken, AuthRequest } from '../middleware/auth';
import { getSheetColumns } from '../lib/sql-helpers';
import { templateTokenIs } from '../lib/template-token-match';
import { lookupApiKey } from '../lib/http-api-key-lookup';
import {
  KEY_AGAIN, putKeysBack, withoutStandIns, type HelperConfig, type HiddenKey, type HiddenKeys,
} from '../lib/http-config-keys';
import { hideEchoes } from '../lib/http-config-key-echo';
import { hideKnownKeys } from '../lib/http-config-key-memory';
import { keyNote, namesIn, whereKeysGo } from '../lib/http-config-key-site';
import { resolveAiModel } from '../lib/ai-model-resolve';
import { getOpenRouterClient } from '../services/openrouter';
import { redactSecrets } from '../lib/http-request';
import { safeParseJSON, toModalConfig } from '../lib/http-config-shape';
import { AI_HELPER_ANSWER_TOKENS } from '../lib/constants-ai';
import { askWriterModel, helperClock, noAnswer, ranOutOfRoom, type HelperReply } from '../services/ai-writer-call';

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
// [KEY_1], [KEY_2]… and put back in the answer, wherever the model moved it (lib/http-config-keys.ts), unless that
// calls another website (lib/http-config-key-site.ts). References ({{key_name}}, /key_name) stay as they are: they
// aren't secrets themselves. earlier: the requests the form held before, so a key that a fix moved is still known
// (lib/http-config-key-memory.ts).
router.post('/troubleshoot-config', authenticateToken, async (req: AuthRequest, res) => {
  try {
    const { goal, sheetId, currentConfig, errorSamples, earlier } = req.body as {
      goal?: unknown; sheetId?: unknown; currentConfig?: unknown; errorSamples?: unknown; earlier?: unknown;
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
    const isColumn = (name: string) => columns.some(c => templateTokenIs(name, c));
    const hidden = hideKnownKeys(before, earlier, name => saved.has(name) || isColumn(name));
    // A saved key the request names can come back in the API's error too: there it reads as its {{name}}.
    const echoes: HiddenKeys = new Map(hidden.keys);
    for (const name of namesIn(before)) {
      const key = saved.has(name) ? lookupApiKey(req.userId!, name) : null;
      if (key) echoes.set(`{{${name}}}`, { plain: key, raw: {} });
    }
    // Upstream error bodies can echo the user's own API key. Hide the keys the request holds or names, then anything
    // else shaped like one (redactSecrets), BEFORE truncating, so one straddling the 800-char boundary is caught.
    // One the request no longer holds reads as a sample: the model has nothing to put it back with.
    const all = [...echoes, ...hidden.old.map((key): [string, HiddenKey] => [KEY_AGAIN, key])];
    const clean = (text: string) => redactSecrets(hideEchoes(text, all));
    const samplesText = (errorSamples as any[])
      .slice(0, 3)
      .map((s, i) => `Sample ${i + 1}: ${truncate(clean(typeof s === 'string' ? s : JSON.stringify(s)), 800)}`)
      .join('\n\n');

    const userMessage = JSON.stringify({
      goal: typeof goal === 'string' ? clean(goal) : '(not provided)',
      currentConfig: hidden.config,
      errorSamples: samplesText,
    }, null, 2);

    if (hidden.shows(userMessage)) {
      return res.status(400).json({ error: 'A key you pasted is in a part of this request where AI would read it, so '
        + 'nothing was sent. Save the key in Settings, put its {{name}} there instead, and try again.' });
    }

    const openai = await getOpenRouterClient(req.userId!);
    const clock = helperClock();
    let reply: HelperReply;
    try {
      reply = await askWriterModel(openai, { userId: req.userId!, sheetId, model, system: TROUBLESHOOT_SYSTEM_PROMPT,
        user: userMessage, temperature: 0.2, answerTokens: AI_HELPER_ANSWER_TOKENS.httpFix }, clock);
    } catch (error) {
      return res.status(502).json({
        error: `${noAnswer(model, error, clock)} Try again, or fill in the request yourself.`,
      });
    }

    const raw = reply.text;
    const parsed = safeParseJSON(raw, reply.whole);
    if (!parsed) {
      if (reply.cut) {
        return res.status(502).json({ error: `${ranOutOfRoom(model)}, or fill in the request yourself.` });
      }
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
    // Read from the request as it would be sent, its own user name and password included.
    const go = whereKeysGo(before, putKeysBack(config as HelperConfig, hidden.keys, true).config);
    const back = putKeysBack(config, hidden.keys, go === 'same');
    res.json({
      config: back.config,
      explanation: withoutStandIns((parsed as any).explanation
        + keyNote(before, config, go, back.left, name => saved.has(name) && !isColumn(name)), hidden.keys),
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
- Keep references as they are: {{name}} and /name stand for a column or a saved API key, and Cubex fills them in for each row. They are not broken values. Write any reference you add as {{name}}.
- One exception: a /name in the URL path is sent as written. If one was meant as a column or a saved key, that is the fault: write /users/{{Email}}, not /users/Email.
- [KEY_1], [KEY_2] and so on stand for the user's real keys, hidden from you. Write them back exactly as they are. You may move one, to another header for example. One before the @ in the address is a user name and password: for basic authentication write "Basic [KEY_1]", and it is encoded for you.
- Keep responseMapping entries the user already added.
- Only edit fields you're changing as part of the fix.`;

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, n) + '… (truncated)';
}

export default router;
