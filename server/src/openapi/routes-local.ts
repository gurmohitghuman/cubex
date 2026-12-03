// /api/v1 routes: local business tables (api-v1-local-businesses.ts, services/local-agent.ts).
import { z } from 'zod';
import { STEPS } from '../lib/local/names';
import { LOCAL_MAX_AREAS, LOCAL_PER_SEARCH } from '../lib/constants';
import { op, type RouteDoc } from './route-doc';

export const localRoutes = (): RouteDoc[] => [
  op({
    method: 'post', path: '/local-businesses', operationId: 'createLocalBusinesses', tag: 'local', scope: 'write',
    summary: 'Make a table of the businesses in a place: Searches (one row per area), Businesses and the steps picked.',
    description: 'Nothing is searched or run yet: find-businesses searches Google Maps, and each step (set up, not '
      + 'run) runs on Businesses when asked. The filters make a Matches view on Businesses.',
    body: z.object({
      business: z.string().describe('What kind of business, as typed in Google Maps, such as plumbers.'),
      areas: z.array(z.string()).describe(`Towns, suburbs or neighbourhoods, one search each (up to `
        + `${LOCAL_PER_SEARCH} businesses). At most ${LOCAL_MAX_AREAS}.`),
      country: z.string().describe('The country\'s two letters, such as US, GB or AU. Added to each area.'),
      steps: z.array(z.enum(STEPS)).optional()
        .describe('Columns set up on Businesses, not run (default contacts): contacts (email, Facebook, Instagram '
          + 'and LinkedIn from the website; needs a real website, not a social page), facebook, instagram, meta_ads '
          + '(live ads), reviews (the newest 10, into a Reviews sheet), maps_rank. facebook, instagram and meta_ads '
          + 'read a link to the page: the Website when it is that page, or the one Contacts finds.'),
      no_website: z.boolean().optional().describe('Matches: keep businesses with no website.'),
      min_rating: z.number().min(1).max(5).optional().describe('Matches: at least this many stars, such as 4.5.'),
      min_reviews: z.number().int().min(0).optional().describe('Matches: at least this many Google reviews.'),
    }),
    responses: { 201: 'The new table.' },
  }),
  op({
    method: 'get', path: '/local-businesses/{id}', operationId: 'getLocalBusinesses', tag: 'local', scope: 'read',
    summary: 'A local business table: its sheets, steps and filters.',
  }),
  op({
    method: 'post', path: '/local-businesses/{id}/find-businesses', operationId: 'findLocalBusinesses', tag: 'local',
    scope: 'run', summary: 'Search Google Maps for every row of Searches with an Area, adding only new businesses.',
    description: 'An estimate unless estimate_only is false; then max_cost_usd (the estimate\'s high_usd) is '
      + 'required, and a search that could now cost more is refused with the new estimate (409).',
    body: z.object({
      estimate_only: z.boolean().optional().describe('false searches for real. Default true: the cost.'),
      max_cost_usd: z.number().positive().optional().describe("With estimate_only false: the estimate's high_usd."),
      time_zone: z.string().optional().describe("The user's IANA time zone, for First seen's day. Default UTC."),
    }),
  }),
];
