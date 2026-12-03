// What a local business table runs (pure): the Google Maps search that adds
// its businesses (Crawl4AI's own tool: one provider, one shape, 100 a search
// at one price), the research steps' tools (each a provider's own tool, so
// each answers in one shape), the Domain formula, and the Matches view's
// conditions. Checked against treg's live catalog at create (services/local-steps.ts).
// Shapes and prices from treg's catalog of 2026-12-02 (plans/local-businesses.md).
import type { WhereItem } from '../row-filter/where';
import type { ListSpec, StepTool } from '../social/platforms';
import type { InputBinding } from '../enrich-run-input';
import {
  BUSINESS_COLUMNS as B, REVIEW_COLUMNS as R, SEARCH_COLUMNS, STEP_COLUMNS as S, type LocalMode, type LocalStep,
} from './names';
import { CITY_BUSINESS_HEAD } from './city';

const field = (path: string, columnName: string) => ({ path, columnName });
const out = (path: string, columnName: string) => ({ key: path.slice(2), path, columnName });

// Its answer's first list is Crawl4AI's usage lines: the businesses are at $.rows (named, as tool.arrays allows).
export const ROWS_PATH = '$.rows';

export const SEARCH_SPEC: ListSpec & { query: string; location: string } = {
  toolId: 'crawl4ai.google.serp.maps', provider: null, query: 'query', location: 'location', inputs: {},
  fields: [field('$.name', B.name), field('$.category', B.category), field('$.address', B.address),
    field('$.phone', B.phone), field('$.website', B.website), field('$.rating', B.rating),
    field('$.review_count', B.reviews), field('$.url', B.maps), field('$.place_id', B.placeId),
    field('$.latitude', B.lat), field('$.longitude', B.lng)],
  dedupe: { path: '$.place_id', also: ['$.cid'] },
};

// The Searches columns the search reads its words and its area from: its input bindings (a rename rewrites them),
// each only while Searches has it (services/local-searches.ts).
export interface SearchColumns { search: string | null; area: string | null }
export function searchColumnsOf(inputs: Record<string, InputBinding>, columns: string[]): SearchColumns {
  const of = (b: InputBinding | undefined): string | null => {
    const want = b && 'column' in b ? b.column.toLowerCase() : null;
    return want === null ? null : columns.find(c => c.toLowerCase() === want) ?? null;
  };
  return { search: of(inputs[SEARCH_SPEC.query]), area: of(inputs[SEARCH_SPEC.location]) };
}

// Each one-answer step: its status column, the column its rows need filled, and its tool.
export interface LocalStepSpec { column: string; needs: string; tool: StepTool }
export const STEP_SPECS: Record<Exclude<LocalStep, 'reviews'>, LocalStepSpec> = {
  contacts: {
    column: S.contacts, needs: B.domain,
    tool: { toolId: 'crawl4ai.companies.enrich', inputs: { domain: B.domain },
      outputs: [out('$.data.emails[0]', S.email), out('$.data.socials.facebook', S.facebook),
        out('$.data.socials.instagram', S.instagram), out('$.data.socials.linkedin', S.linkedin)] },
  },
  facebook: {
    column: S.facebookPage, needs: S.facebookLink,
    tool: { toolId: 'crawl4ai.facebook.user.profile', inputs: { profile: S.facebookLink },
      outputs: [out('$.rows[0].followers', S.facebookFollowers), out('$.rows[0].email', S.facebookEmail)] },
  },
  instagram: {
    column: S.instagramAccount, needs: S.instagramLink,
    tool: { toolId: 'crawl4ai.instagram.user.profile', inputs: { username: S.instagramLink },
      outputs: [out('$.rows[0].followers', S.instagramFollowers), out('$.rows[0].posts', S.instagramPosts)] },
  },
  meta_ads: {
    column: S.metaAds, needs: S.facebookLink,
    tool: { toolId: 'crawl4ai.meta-ads.library.advertiser', inputs: { page: S.facebookLink },
      values: { active_status: 'active' },
      outputs: [out('$.rows[0].body', S.metaAd), out('$.rows[0].ad_url', S.metaAdLink)] },
  },
  maps_rank: {
    column: S.rankCheck, needs: B.placeId,
    tool: { toolId: 'localfalcon.google.maps.rank',
      inputs: { lat: B.lat, lng: B.lng, keyword: B.search, place_id: B.placeId },
      outputs: [out('$.data.rank', S.mapsRank)] },
  },
};

// A step as a table of that mode sets it up: in a city table Contacts fills the socials only, as the city search
// already looked for an email on the website and Email holds it (a Contacts answer without one would clear it).
export function stepSpecFor(step: Exclude<LocalStep, 'reviews'>, mode: LocalMode): LocalStepSpec {
  const spec = STEP_SPECS[step];
  if (mode !== 'cities' || step !== 'contacts') return spec;
  return { ...spec, tool: { ...spec.tool, outputs: spec.tool.outputs.filter(o => o.columnName !== S.email) } };
}

// The newest reviews of each business, as rows of Reviews (sort: newest, a fixed value).
export const REVIEWS_SPEC: ListSpec & { values: Record<string, string> } = {
  toolId: 'crawl4ai.google.maps.reviews', provider: null, inputs: { place: B.placeId }, values: { sort: 'newest' },
  fields: [field('$.rating', R.stars), field('$.text', R.text), field('$.date', R.date),
    field('$.author', R.reviewer), field('$.owner_reply', R.reply)],
  dedupe: { path: '$.review_id', also: ['$.url'] },
};

export const SEARCHES_SHEET_COLUMNS = [SEARCH_COLUMNS.search, SEARCH_COLUMNS.area, SEARCH_COLUMNS.found];
export const REVIEW_SHEET_COLUMNS = [R.business, R.placeId, R.stars, R.text, R.date, R.reviewer, R.reply];

// Hosts whose link is a social or link page, not the business's own website: Domain reads empty for them.
export const NOT_A_WEBSITE = ['facebook.com', 'fb.com', 'fb.me', 'instagram.com', 'linktr.ee', 'linkin.bio',
  'beacons.ai', 'tiktok.com', 'x.com', 'twitter.com', 'youtube.com', 'linkedin.com', 'wa.me', 'whatsapp.com',
  'yelp.com', 'google.com', 'g.page', 'goo.gl'];

// Domain: the website's host without www, in QuickJS (no URL class there), or empty.
export const DOMAIN_FORMULA = `(() => {
  const w = String({{${B.website}}} || '').trim().toLowerCase();
  const m = /^(?:[a-z][a-z0-9+.-]*:\\/\\/)?(?:[^@\\/?#]*@)?([^\\/?#:\\s]+)/.exec(w);
  const host = m ? m[1].replace(/^www\\./, '').replace(/\\.$/, '') : '';
  if (!host.includes('.')) return '';
  const social = ${JSON.stringify(NOT_A_WEBSITE)};
  return social.some(s => host === s || host.endsWith('.' + s)) ? '' : host;
})()`;

// Facebook link / Instagram link: the page Contacts found on the website, else the Website itself when it is that
// kind of page, so a business whose only "website" is its Facebook page gets the Facebook steps without Contacts.
const socialLink = (found: string, hosts: string[]) => `(() => {
  const found = String({{${found}}} || '').trim();
  if (found) return found;
  const w = String({{${B.website}}} || '').trim();
  const m = /^(?:[a-z][a-z0-9+.-]*:\\/\\/)?(?:[^@\\/?#]*@)?([^\\/?#:\\s]+)/.exec(w.toLowerCase());
  const host = m ? m[1].replace(/\\.$/, '') : '';
  const hosts = ${JSON.stringify(hosts)};
  return hosts.some(h => host === h || host.endsWith('.' + h)) ? w : '';
})()`;
export const FACEBOOK_LINK_FORMULA = socialLink(S.facebook, ['facebook.com', 'fb.com', 'fb.me']);
export const INSTAGRAM_LINK_FORMULA = socialLink(S.instagram, ['instagram.com']);

// The link formulas the picked steps read (Contacts is always picked with them: NEEDS_CONTACTS).
export function linkFormulasOf(steps: readonly LocalStep[]): Array<{ column: string; formula: string }> {
  return [
    ...(steps.includes('facebook') || steps.includes('meta_ads')
      ? [{ column: S.facebookLink, formula: FACEBOOK_LINK_FORMULA }] : []),
    ...(steps.includes('instagram') ? [{ column: S.instagramLink, formula: INSTAGRAM_LINK_FORMULA }] : []),
  ];
}

export const MATCHES_VIEW = 'Matches';
export function matchesWhere(f: { noWebsite: boolean; minRating: number | null; minReviews: number | null }):
  WhereItem[] {
  const where: WhereItem[] = [];
  if (f.noWebsite) where.push({ column: B.domain, operator: 'empty' });
  if (f.minRating !== null) where.push({ column: B.rating, operator: 'gte', value: String(f.minRating) });
  if (f.minReviews !== null) where.push({ column: B.reviews, operator: 'gte', value: String(f.minReviews) });
  return where;
}

// Businesses' columns: the search's, Domain, the copies, then each step picked (a city table: the city search's,
// lib/local/city.ts).
export function businessColumnsOf(steps: readonly LocalStep[], mode: LocalMode = 'areas'): string[] {
  const has = (s: LocalStep) => steps.includes(s);
  const stepCols = (s: Exclude<LocalStep, 'reviews'>) => {
    const spec = stepSpecFor(s, mode);
    return has(s) ? [spec.column, ...spec.tool.outputs.map(o => o.columnName)] : [];
  };
  const head = mode === 'cities' ? CITY_BUSINESS_HEAD : [B.name, B.category, B.address, B.phone, B.website, B.domain,
    B.rating, B.reviews, B.maps, B.placeId, B.lat, B.lng, B.search, B.firstSeen];
  return [...new Set([
    ...head,
    ...stepCols('contacts'), ...linkFormulasOf(steps).map(f => f.column),
    ...stepCols('facebook'), ...stepCols('instagram'), ...stepCols('meta_ads'),
    ...(has('reviews') ? [S.reviews] : []), ...stepCols('maps_rank'),
  ])];
}
