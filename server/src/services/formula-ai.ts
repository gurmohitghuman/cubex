// "Write it with AI" in the Formula dialog, /api/v1 and MCP formula_column's from_words: a
// formula from plain words with ONE call to the sheet's model (the one an
// "Only run if" rule is written with), which sees the column names and what
// the first rows hold (lib/formula-prompt.ts). The formula is then previewed
// like any other: it must compile and work out at least one sample row; if not,
// the model is told why and tries once more. Nothing is saved: the person (or
// agent) reads it and saves it as a formula column, which costs nothing per row.
import { db } from '../lib/db';
import { getSheetColumns, parseRowData, verifySheetOwnership } from '../lib/sql-helpers';
import { holdsRunMarker } from '../lib/run-markers';
import { FORMULA_SAMPLE_ROWS, FORMULA_WORDS_MAX_CHARS } from '../lib/constants';
import { AI_HELPER_ANSWER_TOKENS } from '../lib/constants-ai';
import { FORMULA_SYSTEM_PROMPT, formulaSamples, formulaUserMessage, readFormulaReply } from '../lib/formula-prompt';
import { getOpenRouterClient } from './openrouter';
import {
  askWriterModel, helperClock, maySecondTry, noAnswer, ranOutOfRoom, type HelperReply, type WriterClient,
} from './ai-writer-call';
import { writerModel } from './run-condition-ai';
import { previewFormulaColumn, type FormulaPreview } from './formula-preview';
import type { RunFail } from './run-shared';
import { actorSpendRefusal } from './token-spend';

export interface WrittenFormula {
  model: string; model_source: 'picked' | 'sheet' | 'account'; cost_usd: number | null;
  formula: string; preview: FormulaPreview;
}

const bad = (message: string): RunFail => ({ fail: 'bad_request', message });

// Why a previewed formula isn't good enough to hand back, or null.
function previewProblem(p: FormulaPreview): string | null {
  if (p.stopped) return p.stopped;
  const errors = p.samples.filter(s => s.error);
  if (p.samples.length > 0 && errors.length === p.samples.length) {
    return `It gave an error on every sample row, like "${errors[0].error}".`;
  }
  return null;
}

export async function writeFormula(
  userId: string, sheetId: string, words: string, explicitModel?: string | null,
): Promise<{ ok: WrittenFormula } | RunFail> {
  if (!verifySheetOwnership(sheetId, userId)) return { fail: 'not_found', message: 'Sheet not found' };
  const capped = actorSpendRefusal(userId);
  if (capped) return { fail: 'forbidden', message: capped };
  const asked = words.trim();
  if (!asked) return bad('Say what the column should hold, for example: the work email from Response.');
  if (asked.length > FORMULA_WORDS_MAX_CHARS) return bad(`Keep it under ${FORMULA_WORDS_MAX_CHARS} characters.`);
  const writer = writerModel(userId, sheetId, explicitModel);
  if ('fail' in writer) return writer;
  const picked = writer.ok;
  let openai: WriterClient;
  try { openai = await getOpenRouterClient(userId); } catch {
    return bad('No OpenRouter API key is saved. Add one in Settings → AI, or write the formula yourself.');
  }
  const columns = getSheetColumns(sheetId, userId, false);
  const rows = (db.prepare('SELECT data FROM rows WHERE sheet_id = ? AND user_id = ? ORDER BY row_index LIMIT ?')
    .pluck().all(sheetId, userId, FORMULA_SAMPLE_ROWS) as string[]).map(parseRowData);
  const samples = formulaSamples(columns, rows, holdsRunMarker);
  const clock = helperClock();
  const ask = (user: string) => askWriterModel(openai, { userId, sheetId, model: picked.model,
    system: FORMULA_SYSTEM_PROMPT, user, temperature: 0, answerTokens: AI_HELPER_ANSWER_TOKENS.formula }, clock);
  const message = (retry?: string) => formulaUserMessage(asked, samples, retry);
  const out = await formulaAttempts(userId, sheetId, ask, message, () => maySecondTry(userId, clock));
  if ('noAnswer' in out) {
    const why = noAnswer(picked.model, out.noAnswer, clock);
    return { fail: 'upstream', message: `${why} Try again, or write the formula yourself.` };
  }
  if ('cut' in out) {
    return { fail: 'upstream', message: `${ranOutOfRoom(picked.model)}, or write the formula yourself.` };
  }
  if ('fail' in out) return out;
  return { ok: { model: picked.model, model_source: picked.source, ...out.ok } };
}

type Ask = (user: string) => Promise<Pick<HelperReply, 'text' | 'costUsd'> & { cut?: boolean }>;

// The model's tries (two at most): each reply is previewed; a refusal is told
// back to the model once, if again says so. An answer cut short isn't asked for
// again: it would be paid for twice and cut again. ask is the call (a test
// passes its own).
export async function formulaAttempts(
  userId: string, sheetId: string, ask: Ask, message: (retry?: string) => string,
  again: () => RunFail | boolean = () => true,
): Promise<{ ok: Omit<WrittenFormula, 'model' | 'model_source'> } | RunFail | { noAnswer: unknown } | { cut: true }> {
  let cost: number | null = null, refused: string | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    const go = attempt === 0 || again();
    if (go === false) break;
    if (go !== true) return go;
    let answer: Awaited<ReturnType<Ask>>;
    try { answer = await ask(message(refused)); } catch (error) { return { noAnswer: error }; }
    if (answer.costUsd !== null) cost = (cost ?? 0) + answer.costUsd;
    if (answer.cut && !answer.text.trim()) return { cut: true };
    const reply = readFormulaReply(answer.text);
    if ('cannot' in reply) return bad(`The AI couldn't write that as a formula: ${reply.cannot}`);
    const p = await previewFormulaColumn(userId, sheetId, { formula: reply.formula });
    if ('fail' in p && p.fail !== 'bad_request') return p;
    refused = 'fail' in p ? p.message : previewProblem(p.ok) ?? undefined;
    if ('ok' in p && !refused) return { ok: { cost_usd: cost, formula: p.ok.formula, preview: p.ok } };
    if (answer.cut) return { cut: true };
  }
  return bad(`The AI's formula didn't work: ${refused} Try other words, or write the formula yourself.`);
}
