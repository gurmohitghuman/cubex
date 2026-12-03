import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/server';
import { STEPS } from '../lib/local/names';
import { LOCAL_CITY_MAX_MOST, LOCAL_MAX_AREAS } from '../lib/constants';
import { agentCreateLocal, agentFindBusinesses, agentGetLocal } from '../services/local-agent';
import { McpAuthCtx, ok, err, missingScope, registerTool, lenientBoolean, lenientInt } from './tool-helpers';
import { changedOf, madeSheet } from './changed';

// A number that may come as text ("4.5"), as lenientInt takes whole numbers.
const lenientNumber = (min: number, max: number, message: string) => z.preprocess(
  v => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v),
  z.number(message).min(min, message).max(max, message));

// local_businesses: a ready-made table of the businesses Google Maps finds in a place (services/local-*.ts),
// searched by hand or by an agent, with research steps set up on Businesses that run when asked.
export function registerLocalTool(server: McpServer, ctx: McpAuthCtx): void {
  registerTool(server, 'local_businesses', {
    description:
      'Local businesses from Google Maps, up to 100 per area. create (free): Searches (one row per area), '
      + 'Businesses with the steps picked set up and not run, a Matches view from the filters. find_businesses (run '
      + 'scope, PAID): every Searches row with an Area searches, adding only new businesses. estimate_only (default '
      + 'true): high_usd; then estimate_only false with max_cost_usd = high_usd. More businesses: more areas (add '
      + 'Searches rows with Area: an empty Search takes the table\'s business, the country is added). '
      + 'every_business true: every business of a Google Maps category in each city instead (US, CA, GB, AU; '
      + 'areas "City, State"), $0.0019 per business with an email, the rest free, up to most_per_city with an '
      + 'email a city; find_businesses then searches only the cities not searched yet. Run the steps with '
      + 'run_columns on Businesses. get: the table.',
    inputSchema: z.object({
      action: z.enum(['create', 'find_businesses', 'get']).describe('find_businesses is paid'),
      id: z.string().optional().describe('find_businesses, get: from create, or one of its sheet ids'),
      business: z.string().optional().describe('create: what kind, as typed in Google Maps (plumbers)'),
      areas: z.array(z.string()).max(LOCAL_MAX_AREAS).optional()
        .describe('create: towns, suburbs or neighbourhoods, one search each; every_business: "City, State"'),
      country: z.string().optional().describe('create: two letters (US, GB, AU)'),
      steps: z.array(z.enum(STEPS)).optional()
        .describe('create (default contacts): contacts (email, Facebook, Instagram, LinkedIn from the business\'s own '
          + 'website; a social page as Website is skipped, free), facebook, instagram, meta_ads (live ads; these '
          + 'three read the page: Website when it is one, else the link contacts finds; with neither, skipped, '
          + 'free), reviews (newest 10 into Reviews), maps_rank (not with every_business)'),
      every_business: lenientBoolean().optional()
        .describe('create: every business in each city (areas "Austin, TX"), not up to 100 an area'),
      category: z.string().optional()
        .describe('create, every_business: Google Maps category (Plumber); default: worked out from business'),
      most_per_city: lenientInt(1, LOCAL_CITY_MAX_MOST, `most_per_city is 1 to ${LOCAL_CITY_MAX_MOST}.`).optional()
        .describe('create, every_business: most businesses with an email a city buys (default 500)'),
      no_website: lenientBoolean().optional().describe('create: Matches keeps businesses with no website'),
      min_rating: lenientNumber(1, 5, 'min_rating is a number from 1 to 5.').optional().describe('create: Matches'),
      min_reviews: lenientInt(0, 1e9, 'min_reviews must be a whole number.').optional().describe('create: Matches'),
      estimate_only: lenientBoolean().optional().describe('find_businesses: default true'),
      max_cost_usd: z.number().optional().describe('find_businesses: the estimate\'s high_usd'),
      time_zone: z.string().optional().describe('find_businesses: IANA zone for First seen (default UTC)'),
    }).strict(),
  }, async (a) => {
    if (a.action === 'create') {
      const denied = missingScope(ctx, 'write');
      if (denied) return denied;
      const out = await agentCreateLocal(ctx.userId, a);
      if (!('ok' in out)) return err(out.message);
      const sheets = [out.ok.searches_sheet_id, out.ok.businesses_sheet_id, out.ok.reviews_sheet_id]
        .filter((s): s is string => !!s);
      return ok({ ...out.ok, changed: changedOf(ctx.userId, sheets.map(s => madeSheet(ctx.userId, s))) });
    }
    if (a.action === 'get') {
      const denied = missingScope(ctx, 'read');
      if (denied) return denied;
      const out = agentGetLocal(ctx.userId, a.id);
      return 'ok' in out ? ok({ ...out.ok, changed: [] }) : err(out.message);
    }
    const denied = missingScope(ctx, 'run');
    if (denied) return denied;
    const out = await agentFindBusinesses(ctx.userId, ctx.tokenId, a.id,
      { estimateOnly: a.estimate_only, timeZone: a.time_zone, maxCostUsd: a.max_cost_usd });
    if (!('ok' in out)) {
      return err(out.estimate ? `${out.message} Estimate: ${JSON.stringify(out.estimate)}` : out.message);
    }
    return ok({ ...out.ok, changed: changedOf(ctx.userId,
      (out.sheetIds ?? []).map(sheetId => ({ sheetId, moreComing: true }))) });
  });
}
