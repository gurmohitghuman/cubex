// Local business tables over /api/v1 (services/local-agent.ts): make one
// (write), read it, find businesses (run: paid, an estimate unless
// estimate_only is false; then it needs max_cost_usd, and over it answers 409
// with the estimate now).
import express from 'express';
import { requireScope, TokenAuthRequest } from '../middleware/access-token-auth';
import { runFailHttpStatus, type RunFail } from '../services/run-shared';
import { agentCreateLocal, agentFindBusinesses, agentGetLocal, type AgentFindFail } from '../services/local-agent';

const router = express.Router();
const send = (res: express.Response, out: { ok: unknown } | RunFail | AgentFindFail, created = false) => ('ok' in out
  ? res.status(created ? 201 : 200).json(out.ok)
  : res.status(runFailHttpStatus(out)).json({ error: out.message,
    ...('estimate' in out && out.estimate ? { over_ceiling: true, estimate: out.estimate } : {}) }));

router.post('/local-businesses', requireScope('write'), async (req: TokenAuthRequest, res) => {
  try { send(res, await agentCreateLocal(req.userId!, req.body), true); } catch (error) {
    console.error('POST /v1/local-businesses error:', error);
    if (!res.headersSent) res.status(500).json({ error: 'Failed to make the local business table' });
  }
});

router.get('/local-businesses/:id', requireScope('read'), (req: TokenAuthRequest, res) => {
  try { send(res, agentGetLocal(req.userId!, req.params.id)); } catch (error) {
    console.error('GET /v1/local-businesses/:id error:', error);
    res.status(500).json({ error: 'Failed to read the local business table' });
  }
});

// Find businesses is an estimate unless estimate_only is false, as MCP's is.
router.post('/local-businesses/:id/find-businesses', requireScope('run'), async (req: TokenAuthRequest, res) => {
  try {
    const b = (req.body ?? {}) as { estimate_only?: unknown; time_zone?: unknown; max_cost_usd?: unknown };
    const out = await agentFindBusinesses(req.userId!, req.accessTokenId!, req.params.id,
      { estimateOnly: b.estimate_only, timeZone: b.time_zone, maxCostUsd: b.max_cost_usd });
    send(res, out);
  } catch (error) {
    console.error('POST /v1/local-businesses/:id/find-businesses error:', error);
    if (!res.headersSent) res.status(500).json({ error: "Couldn't find businesses" });
  }
});

export default router;
