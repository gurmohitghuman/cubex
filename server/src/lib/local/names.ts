// A local business table's names and words (pure): its sheets, their columns,
// the research steps, and what each one holds, for the sheet and column
// descriptions agents and people read (services/local-create.ts).
export const LOCAL_SHEETS = { searches: 'Searches', businesses: 'Businesses', reviews: 'Reviews' } as const;

export const SEARCH_COLUMNS = { search: 'Search', area: 'Area', found: 'Businesses found' } as const;

// What the Maps search fills on Businesses, then the columns worked out or copied.
export const BUSINESS_COLUMNS = {
  name: 'Name', category: 'Categories', address: 'Address', phone: 'Phone', website: 'Website', domain: 'Domain',
  rating: 'Rating', reviews: 'Review count', maps: 'Maps link', placeId: 'Place id', lat: 'Latitude',
  lng: 'Longitude', search: 'Search', firstSeen: 'First seen',
} as const;

// The research steps (set up, never run, by the template): a status column each, and what it fills.
export const STEP_COLUMNS = {
  contacts: 'Contacts', email: 'Email', facebook: 'Facebook', instagram: 'Instagram', linkedin: 'LinkedIn',
  facebookLink: 'Facebook link', instagramLink: 'Instagram link',
  facebookPage: 'Facebook page', facebookFollowers: 'Facebook followers', facebookEmail: 'Facebook email',
  instagramAccount: 'Instagram account', instagramFollowers: 'Instagram followers', instagramPosts: 'Instagram posts',
  metaAds: 'Meta ads', metaAd: 'Meta ad', metaAdLink: 'Meta ad link',
  reviews: 'Google reviews', rankCheck: 'Rank check', mapsRank: 'Maps rank',
} as const;

export const REVIEW_COLUMNS = {
  business: 'Business', placeId: 'Place id', stars: 'Stars', text: 'Review', date: 'Date', reviewer: 'Reviewer',
  reply: 'Owner reply',
} as const;

export const STEPS = ['contacts', 'facebook', 'instagram', 'meta_ads', 'reviews', 'maps_rank'] as const;
export type LocalStep = typeof STEPS[number];
// Steps that read a social link (Contacts finds it on the website, or the Website is that page): picking one sets
// Contacts up too.
export const NEEDS_CONTACTS: readonly LocalStep[] = ['facebook', 'instagram', 'meta_ads'];

export const SHEET_WORDS = {
  searches: 'What to search Google Maps for: one row per area, each finding up to 100 businesses. "Businesses '
    + 'found" adds them to Businesses, keeping the ones found before; running it again adds only new businesses. '
    + 'A row needs only its Area: before it searches, "Businesses found" fills in the kind of business and the '
    + 'country.',
  businesses: 'The businesses the searches found on Google Maps, one row per business. The research steps are set '
    + 'up and not run: run them with Run columns, on the Matches view\'s rows when it has filters.',
  reviews: 'The newest Google reviews of each business, one row per review, added by Businesses\' "Google reviews" '
    + 'column.',
};

export const SEARCH_COLUMN_WORDS: Record<string, string> = {
  [SEARCH_COLUMNS.search]: 'What kind of business, as you would type it in Google Maps. Left empty, the search '
    + 'fills in the table\'s.',
  [SEARCH_COLUMNS.area]: 'Where: a town, suburb or neighbourhood. The search adds the table\'s country when it is '
    + 'missing.',
};

// Businesses' columns.
export const COLUMN_WORDS: Record<string, string> = {
  [BUSINESS_COLUMNS.domain]: 'The website\'s domain, worked out from Website. Empty when there is no website, or '
    + 'when it is a social page (Facebook, Instagram, Linktree and the like).',
  [BUSINESS_COLUMNS.rating]: 'Google Maps stars, 1 to 5, when the search answered.',
  [BUSINESS_COLUMNS.reviews]: 'How many Google reviews it has, when the search answered.',
  [BUSINESS_COLUMNS.maps]: 'The business on Google Maps.',
  [BUSINESS_COLUMNS.placeId]: 'Google\'s id for the place. The reviews and rank steps read it.',
  [BUSINESS_COLUMNS.search]: 'The search that found it.',
  [BUSINESS_COLUMNS.firstSeen]: 'The day a search first found it.',
  [STEP_COLUMNS.email]: 'An email address from the business\'s website.',
  [STEP_COLUMNS.facebook]: 'The Facebook page its website links to.',
  [STEP_COLUMNS.instagram]: 'The Instagram account its website links to.',
  [STEP_COLUMNS.linkedin]: 'The LinkedIn page its website links to.',
  [STEP_COLUMNS.facebookLink]: 'Its Facebook page: the one its website links to, else its Website when that is a '
    + 'Facebook page. Worked out, free. The Facebook page and Meta ads steps read it.',
  [STEP_COLUMNS.instagramLink]: 'Its Instagram account: the one its website links to, else its Website when that '
    + 'is an Instagram page. Worked out, free. The Instagram account step reads it.',
  [STEP_COLUMNS.facebookFollowers]: 'How many people follow its Facebook page.',
  [STEP_COLUMNS.facebookEmail]: 'The email address on its Facebook page.',
  [STEP_COLUMNS.instagramFollowers]: 'How many people follow its Instagram account.',
  [STEP_COLUMNS.instagramPosts]: 'How many posts its Instagram account has.',
  [STEP_COLUMNS.metaAds]: 'Whether its Facebook page runs ads now. Not found: no live ads.',
  [STEP_COLUMNS.metaAd]: 'The words of one of its live ads.',
  [STEP_COLUMNS.metaAdLink]: 'That ad in Meta\'s Ad Library.',
  [STEP_COLUMNS.mapsRank]: 'Where it shows in a Google Maps search for its Search words, from its own spot: 1 is '
    + 'the top. false: not in the first 20.',
};

// Reviews' columns (its Place id is the business reviewed, not a step's input).
export const REVIEW_COLUMN_WORDS: Record<string, string> = {
  [REVIEW_COLUMNS.business]: 'The business reviewed (its Name on Businesses).',
  [REVIEW_COLUMNS.placeId]: 'Google\'s id for the business reviewed (its Place id on Businesses).',
  [REVIEW_COLUMNS.stars]: 'The reviewer\'s stars, 1 to 5.',
  [REVIEW_COLUMNS.reply]: 'The business\'s reply, if it wrote one.',
};

// "Local: plumbers in Sydney" (and "and 2 more areas"), cut to fit; a number after it when the name is taken.
export function localTableBase(business: string, areas: string[], max: number): string {
  const first = areas[0]?.split(',')[0]?.trim() ?? '';
  const more = areas.length > 1 ? ` and ${areas.length - 1} more ${areas.length === 2 ? 'area' : 'areas'}` : '';
  const base = `Local: ${business} in ${first}${more}`.replace(/\s+/g, ' ').trim();
  return base.length <= max ? base : `${base.slice(0, max - 1).trimEnd()}…`;
}
