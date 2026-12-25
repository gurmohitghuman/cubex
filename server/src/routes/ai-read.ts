import express from 'express';
import { aiRunDataColumn, type AiRunDataColumnFields } from '../lib/ai-data-column';
import { parseSearchQueries } from '../lib/ai-data-cell';
import { aiRowOutcomes } from '../services/ai-run-outcomes';
import { AI_RUN_LAST_RESULTS_MAX } from '../lib/constants-ai';
import { db } from '../lib/db';
import { authenticateToken, AuthRequest } from '../middleware/auth';
import { type AIRunRow } from '../services/ai-runner';
import { runSpentUsd } from '../services/ai-spend-gate';
import { aiLimitView } from '../services/ai-run-limit';
import { withPauseWords } from '../services/run-pause-words';
import { withWaiting } from '../services/run-waiting-status';

const router = express.Router();
router.use(authenticateToken);

// ?last=N (1 to AI_RUN_LAST_RESULTS_MAX): only the N results furthest down the sheet, in row order. The AI Column
// drawer reads its run every second and shows a few of them; all of them, for a run of 20,000 rows, was a 19 MB
// answer made on this thread each time. Without it, or with anything else as its value: every result.
router.get('/runs/:id', (req: AuthRequest, res) => {
  try {
    const { id } = req.params;
    const run = db.prepare('SELECT * FROM ai_runs WHERE id = ? AND user_id = ?')
      .get(id, req.userId!) as AIRunRow | undefined;
    if (!run) return res.status(404).json({ error: 'AI run not found' });

    const last = typeof req.query.last === 'string' && /^\d{1,3}$/.test(req.query.last) ? Number(req.query.last) : 0;
    const results = last >= 1 && last <= AI_RUN_LAST_RESULTS_MAX
      ? db.prepare('SELECT * FROM ai_results WHERE run_id = ? AND user_id = ? ORDER BY row_index DESC LIMIT ?')
        .all(id, req.userId!, last).reverse()
      : db.prepare('SELECT * FROM ai_results WHERE run_id = ? AND user_id = ? ORDER BY row_index ASC')
        .all(id, req.userId!);
    // What the run has cost and searched so far (an index-only count), and
    // what its spend limit counts as spent (its usage record).
    const { cost_usd, searches } = aiRowOutcomes(id, req.userId!);
    res.json({ run, results, spend: { cost_usd, searches, spent_usd: runSpentUsd(id, req.userId!) } });
  } catch (error) {
    console.error('Get AI run error:', error);
    res.status(500).json({ error: 'Failed to fetch AI run' });
  }
});

// A run's spend limit for the app's "Raise the spend limit" dialog: the
// limit, what it spent, the least it can resume with and a suggestion
// (services/ai-run-limit.ts). A light read: never the run's results, which
// GET /runs/:id loads in full.
router.get('/runs/:id/spend-limit', (req: AuthRequest, res) => {
  try {
    const view = aiLimitView(req.params.id, req.userId!);
    if (!view) return res.status(404).json({ error: 'AI run not found' });
    res.json(view);
  } catch (error) {
    console.error('Get AI run spend limit error:', error);
    res.status(500).json({ error: 'Failed to fetch the run' });
  }
});

router.get('/runs', (req: AuthRequest, res) => {
  try {
    const { sheetId } = req.query as { sheetId?: string };
    if (!sheetId) return res.status(400).json({ error: 'sheetId is required' });
    // A run that paused itself carries pause_message: the sheet shows it beside Resume.
    // A run whose rows wait for another run's column carries waiting (services/run-waiting-status.ts).
    res.json(withWaiting(withPauseWords(db.prepare(`
      SELECT * FROM ai_runs WHERE sheet_id = ? AND user_id = ?
      ORDER BY created_at DESC, rowid DESC
    `).all(sheetId, req.userId!) as Array<{ status: string; user_id: string }>)));
  } catch (error) {
    console.error('Get AI runs error:', error);
    res.status(500).json({ error: 'Failed to get AI runs' });
  }
});

// The sources behind one "(Data)" cell, and what the row searched for and
// cost: at this row, the newest result with any of them from the runs whose
// "(Data)" column this is (aiRunDataColumn, the rule locks and column types
// use). Looked up per click through (run_id, row_index), so the grid loads
// nothing about results up front: a sheet can hold a million. A result whose
// cell an undo put back (migration 044) falls through to the run before.
router.get('/sheets/:sheetId/sources', (req: AuthRequest, res) => {
  try {
    const { sheetId } = req.params;
    const rowIndex = Number(req.query.row_index);
    const column = typeof req.query.column === 'string' ? req.query.column : '';
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0 || !column) {
      return res.status(400).json({ error: 'row_index and column are required' });
    }
    const runs = db.prepare(`
      SELECT id, column_name, output_columns, data_column, use_openrouter_web_search FROM ai_runs
      WHERE sheet_id = ? AND user_id = ? ORDER BY created_at DESC, rowid DESC
    `).all(sheetId, req.userId!) as Array<AiRunDataColumnFields & { id: string }>;
    const sourced = db.prepare(`
      SELECT scraped_data, web_searches, web_search_queries, cost_usd FROM ai_results
      WHERE run_id = ? AND row_index = ? AND user_id = ? AND undone = 0
        AND (scraped_data IS NOT NULL OR web_search_queries IS NOT NULL OR cost_usd IS NOT NULL)
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `);
    // Newest run first; one that has nothing at this row (a rerun of other
    // rows) falls through to the run whose sources the cell still shows.
    for (const run of runs) {
      if (aiRunDataColumn(run) !== column) continue;
      const hit = sourced.get(run.id, rowIndex, req.userId!) as
        { scraped_data: string | null; web_searches: number | null; web_search_queries: string | null; cost_usd: number | null } | undefined;
      if (!hit) continue;
      try {
        const queries = parseSearchQueries(hit.web_search_queries);
        return res.json({
          scrapedData: hit.scraped_data ? JSON.parse(hit.scraped_data) : null,
          search: queries ? { searches: hit.web_searches ?? 0, queries } : null,
          costUsd: hit.cost_usd,
        });
      } catch {
        return res.status(500).json({ error: 'Failed to parse scraped data' });
      }
    }
    res.json({ scrapedData: null, search: null, costUsd: null });
  } catch (error) {
    console.error('Get cell sources error:', error);
    res.status(500).json({ error: 'Failed to get sources' });
  }
});

export default router;
