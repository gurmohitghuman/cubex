// "Only run if" for the rule box (drawers, auto-run dialog), /api/v1 and MCP:
// check a rule against the sheet (free: how many rows pass, the first rows
// with their verdict), say which model would write one, and write one from
// plain words with ONE call to that model (lib/run-condition-prompt.ts), which
// sees the column names and a few values from the first rows. The rule is then
// checked like any other, and runs check rows against it without the model.
import { db } from '../lib/db';
import { NO_MODEL_ERROR, resolveAiModel } from '../lib/ai-model-resolve';
import { getSheetColumns, parseRowData, verifySheetOwnership } from '../lib/sql-helpers';
import { checkRule, RuleError, type CheckedRule } from '../lib/run-condition';
import { holdsRunMarker } from '../lib/run-markers';
import { CUBEX_PATHS } from '../lib/enrich-run-config';
import { EMAIL_STATUS_WORDS } from '../lib/enrich-email-status';
import { columnSamples, readRuleReply, ruleUserMessage, RULE_SYSTEM_PROMPT } from '../lib/run-condition-prompt';
import {
  AI_HELPER_ANSWER_TOKENS, RULE_CHECK_SAMPLE_ROWS, RULE_GENERATE_SAMPLE_ROWS, RULE_WORDS_MAX_CHARS,
} from '../lib/constants-ai';
import { getOpenRouterClient } from './openrouter';
import {
  askWriterModel, helperClock, maySecondTry, noAnswer, ranOutOfRoom, type HelperClock, type HelperReply,
} from './ai-writer-call';
import { scanRule } from './run-condition-rows';
import type { RunFail } from './run-shared';
import { actorSpendRefusal } from './token-spend';
import { batchOnlyRefusal } from '../lib/ai-model-check';
import { ruleMisses } from '../lib/run-condition-explain';

export interface RuleCheckResult {
  rule: string; columns: string[];
  rows_checked: number; rows_passing: number; rows_skipped: number;
  // why: for a row the rule keeps out, each part that fails (lib/run-condition-explain.ts).
  sample: Array<{ row_index: number; values: Record<string, string>; passes: boolean; why?: string[] }>;
}

const bad = (message: string): RunFail => ({ fail: 'bad_request', message });

// stop: the asker has gone (the box holds a newer rule): the scan ends early, its answer unread.
export async function checkRuleOnSheet(
  userId: string, sheetId: string, text: string, targets: number[] | null = null, stop?: () => boolean,
): Promise<{ ok: RuleCheckResult } | RunFail> {
  if (!verifySheetOwnership(sheetId, userId)) return { fail: 'not_found', message: 'Sheet not found' };
  let rule: CheckedRule;
  try { rule = checkRule(text, getSheetColumns(sheetId, userId, false)); } catch (e) {
    if (e instanceof RuleError) return bad(e.message);
    throw e;
  }
  const scan = await scanRule({
    sheetId, userId, tree: rule.tree, columns: rule.columns, targets, keepFirst: RULE_CHECK_SAMPLE_ROWS, stop,
  });
  return {
    ok: {
      rule: rule.rule, columns: rule.columns, rows_checked: scan.considered, rows_passing: scan.passing,
      rows_skipped: scan.considered - scan.passing,
      sample: scan.firstRows.map(r => ({
        row_index: r.rowIndex, values: r.values, passes: r.passes,
        ...(r.passes ? {} : { why: ruleMisses(rule.tree, r.values) }),
      })),
    },
  };
}

// The model "Generate" would use: the one asked for, else the sheet's default,
// else the account's. Never a built-in one.
export function ruleModel(
  userId: string, sheetId: string, explicit?: string | null,
): { model: string; source: 'picked' | 'sheet' | 'account' } | null {
  const model = resolveAiModel(explicit, sheetId, userId);
  if (!model) return null;
  if (explicit && explicit.trim()) return { model, source: 'picked' };
  const sheet = db.prepare('SELECT default_ai_model FROM sheets WHERE id = ? AND user_id = ?')
    .pluck().get(sheetId, userId) as string | null | undefined;
  return { model, source: sheet ? 'sheet' : 'account' };
}

// ruleModel for a call about to ask the model (write_run_condition, formula_column's from_words): refused before
// anything is sent when there is none, or when it is a ":batch" variant, which OpenRouter runs only through its
// batch API.
export function writerModel(
  userId: string, sheetId: string, explicit?: string | null,
): { ok: NonNullable<ReturnType<typeof ruleModel>> } | { fail: 'no_model' | 'bad_request'; message: string } {
  const picked = ruleModel(userId, sheetId, explicit);
  if (!picked) return { fail: 'no_model', message: NO_MODEL_ERROR };
  const batch = batchOnlyRefusal(picked.model);
  return batch ? { fail: 'bad_request', message: batch } : { ok: picked };
}

// Columns whose words are fixed, so the model is told all of them, not just
// the ones in the first rows: an enrichment's "Email status". Only each
// column's newest run is read (a column can hold thousands of auto-run runs).
function fixedWords(sheetId: string, userId: string): Record<string, string[]> {
  const configs = db.prepare(`SELECT config FROM http_runs WHERE rowid IN (
      SELECT MAX(rowid) FROM http_runs WHERE sheet_id = ? AND user_id = ? GROUP BY master_column_name)`)
    .pluck().all(sheetId, userId) as Array<string | null>;
  const out: Record<string, string[]> = {};
  for (const raw of configs) {
    try {
      for (const m of JSON.parse(raw ?? 'null')?.responseMapping ?? []) {
        if (m?.jsonPath === CUBEX_PATHS.email_status && typeof m.columnName === 'string') {
          out[m.columnName] = EMAIL_STATUS_WORDS;
        }
      }
    } catch { /* a malformed config adds nothing */ }
  }
  return out;
}

export interface GeneratedRule {
  model: string; model_source: 'picked' | 'sheet' | 'account'; cost_usd: number | null; check: RuleCheckResult;
}

export async function generateRule(
  userId: string, sheetId: string, words: string, explicitModel?: string | null,
): Promise<{ ok: GeneratedRule } | RunFail | { fail: 'no_model'; message: string }> {
  if (!verifySheetOwnership(sheetId, userId)) return { fail: 'not_found', message: 'Sheet not found' };
  const capped = actorSpendRefusal(userId);
  if (capped) return { fail: 'forbidden', message: capped };
  const asked = words.trim();
  if (!asked) return bad('Say which rows should run, for example: industry is SaaS and more than 50 employees.');
  if (asked.length > RULE_WORDS_MAX_CHARS) return bad(`Keep it under ${RULE_WORDS_MAX_CHARS} characters.`);
  const writer = writerModel(userId, sheetId, explicitModel);
  if ('fail' in writer) return writer;
  const picked = writer.ok;
  let openai: Awaited<ReturnType<typeof getOpenRouterClient>>;
  try { openai = await getOpenRouterClient(userId); } catch {
    return bad('No OpenRouter API key is saved. Add one in Settings → AI, or write the rule yourself.');
  }
  const columns = getSheetColumns(sheetId, userId, false);
  const rows = (db.prepare(`SELECT data FROM rows WHERE sheet_id = ? AND user_id = ? ORDER BY row_index LIMIT ?`)
    .pluck().all(sheetId, userId, RULE_GENERATE_SAMPLE_ROWS) as string[]).map(parseRowData);
  const samples = { ...columnSamples(columns, rows, holdsRunMarker), ...fixedWords(sheetId, userId) };

  const clock = helperClock();
  return ruleAttempts(userId, sheetId, picked, refused => askWriterModel(openai, { userId, sheetId, model: picked.model,
    system: RULE_SYSTEM_PROMPT, user: ruleUserMessage(asked, samples, refused), temperature: 0,
    answerTokens: AI_HELPER_ANSWER_TOKENS.rule }, clock), clock);
}

// The model's tries (two at most): each reply is checked on the sheet; a refusal is told back once, if there is time
// and the token's spend cap has room. An answer cut short isn't asked for again: it would be paid for twice.
async function ruleAttempts(
  userId: string, sheetId: string, picked: NonNullable<ReturnType<typeof ruleModel>>,
  ask: (refused: string | undefined) => Promise<HelperReply>, clock: HelperClock,
): Promise<{ ok: GeneratedRule } | RunFail> {
  let cost: number | null = null, refused: string | undefined;
  const cutShort: RunFail = { fail: 'upstream', message: `${ranOutOfRoom(picked.model)}, or write the rule yourself.` };
  for (let attempt = 0; attempt < 2; attempt++) {
    const go = attempt === 0 || maySecondTry(userId, clock);
    if (go === false) break;
    if (go !== true) return go;
    let answer: HelperReply;
    try {
      answer = await ask(refused);
    } catch (error) {
      const why = noAnswer(picked.model, error, clock);
      return { fail: 'upstream', message: `${why} Try again, or write the rule yourself.` };
    }
    if (answer.costUsd !== null) cost = (cost ?? 0) + answer.costUsd;
    if (answer.cut && !answer.text.trim()) return cutShort;
    const reply = readRuleReply(answer.text);
    if ('cannot' in reply) return bad(`The AI couldn't write that as a rule: ${reply.cannot}`);
    const checked = await checkRuleOnSheet(userId, sheetId, reply.rule);
    if ('ok' in checked) {
      return { ok: { model: picked.model, model_source: picked.source, cost_usd: cost, check: checked.ok } };
    }
    if (answer.cut) return cutShort;
    refused = checked.message;
  }
  return bad(`The AI's rule didn't work: ${refused} Try other words, or write the rule yourself.`);
}
