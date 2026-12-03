// Local business tables in the app (services/local-*.ts): what the dialog can offer, make one, read it, and find
// businesses (the estimate first). One implementation with /api/v1 and MCP (services/local-agent.ts).
import express from 'express';
import { authenticateToken, AuthRequest } from '../middleware/auth';
import { LOCAL_MAX_TEXT_CHARS, UUID_PATTERN } from '../lib/constants';
import { countryCodeOf } from '../lib/local/countries';
import { isCityCountry } from '../lib/local/regions';
import { checkWords } from '../services/local-maps-free';
import { getSheetForClient, getTableForClient } from '../lib/sheet-crud-helpers';
import { timeZoneOf } from '../lib/ai-visibility/check';
import { usdLimitOf } from '../lib/cost-ceiling';
import { localInputOf } from '../lib/local/input';
import { createLocalTable } from '../services/local-create';
import { estimateFindBusinesses, startFindBusinesses } from '../services/local-find';
import { localOptions } from '../services/local-options';
import { loadLocal, localView } from '../services/local-store';
import { runFailHttpStatus } from '../services/run-shared';

const router = express.Router();
router.use(authenticateToken);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const recordOf = (req: AuthRequest, res: express.Response) => {
  const rec = UUID_PATTERN.test(req.params.id) ? loadLocal(req.userId!, req.params.id) : undefined;
  if (!rec) res.status(404).json({ error: 'Local business table not found' });
  return rec;
};

// What a search and each step cost. The countries to pick from come with the app (client/src/components/local).
router.get('/options', async (_req: AuthRequest, res) => {
  try {
    const out = await localOptions();
    if ('fail' in out) {
      return res.status(502).json({ error: `Can't set up the Google Maps search now: ${out.message}` });
    }
    res.json(out.ok);
  } catch (error) {
    console.error('Local businesses options error:', error);
    res.status(502).json({ error: "Can't reach treg's catalog right now. Try again in a moment." });
  }
});

// GET /category?words=&country=: the Google Maps category the words are, for a city table (a free check:
// services/local-maps-free.ts). {category, suggestions, rare, alternatives, not?} (words with commas: each checked),
// or {checked: false} when it can't be checked now (the table can still be made with the words as the category).
router.get('/category', async (req: AuthRequest, res) => {
  try {
    const words = typeof req.query.words === 'string' ? req.query.words.slice(0, LOCAL_MAX_TEXT_CHARS) : '';
    const country = typeof req.query.country === 'string' ? countryCodeOf(req.query.country) : '';
    if (!words.trim() || !isCityCountry(country)) {
      return res.status(400).json({ error: 'words and a country the city search covers (US, CA, GB, AU) are needed.' });
    }
    const out = await checkWords(req.userId!, words, country);
    res.json(out ? { checked: true, ...out } : { checked: false });
  } catch (error) {
    console.error('Local businesses category error:', error);
    res.json({ checked: false });
  }
});

// POST /: a new table; answers like POST /api/social-research (the table, its sheets and the sheet to open:
// Businesses), plus the record.
router.post('/', async (req: AuthRequest, res) => {
  try {
    const input = localInputOf(isObj(req.body) ? req.body : {}, 'app');
    if ('error' in input) return res.status(400).json({ error: input.error });
    const made = await createLocalTable(req.userId!, input.ok);
    if ('fail' in made) return res.status(runFailHttpStatus(made)).json({ error: made.message });
    const t = made.ok;
    const sheets = [t.searchesSheetId, t.businessesSheetId, ...(t.reviewsSheetId ? [t.reviewsSheetId] : [])];
    res.json({
      ...(getTableForClient(t.tableId, req.userId!) as object),
      sheets: sheets.map(id => getSheetForClient(id, req.userId!)),
      sheetId: t.businessesSheetId, local: localView(loadLocal(req.userId!, t.id)!),
    });
  } catch (error) {
    console.error('Create local business table error:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to make the local business table' });
  }
});

router.get('/:id', (req: AuthRequest, res) => {
  const rec = recordOf(req, res);
  if (rec) res.json({ local: localView(rec) });
});

// POST /:id/find-businesses: {estimateOnly, timeZone, maxCostUsd}: the estimate answers {estimate}; the start
// (maxCostUsd: the most the estimate showed) answers once the search has started, or 409 {over_ceiling, estimate}
// when the most is now higher.
router.post('/:id/find-businesses', async (req: AuthRequest, res) => {
  try {
    const rec = recordOf(req, res);
    if (!rec) return;
    const b = isObj(req.body) ? req.body : {};
    if (b.estimateOnly === true) {
      const est = await estimateFindBusinesses(req.userId!, rec);
      if ('fail' in est) return res.status(runFailHttpStatus(est)).json({ error: est.message });
      return res.json({ estimate: est.ok });
    }
    const most = usdLimitOf(b.maxCostUsd, 'maxCostUsd');
    if ('error' in most || most.value === null) {
      return res.status(400).json({ error: 'maxCostUsd is required: the most the estimate showed.' });
    }
    const out = await startFindBusinesses(req.userId!, rec,
      { maxCostUsd: most.value, timeZone: timeZoneOf(b.timeZone) });
    if ('fail' in out) {
      return res.status(runFailHttpStatus(out)).json({ error: out.message,
        ...(out.estimate ? { over_ceiling: true, estimate: out.estimate } : {}) });
    }
    res.json(out.ok);
  } catch (error) {
    console.error('Find businesses error:', error);
    if (!res.headersSent) res.status(500).json({ error: "Couldn't find businesses" });
  }
});

export default router;
