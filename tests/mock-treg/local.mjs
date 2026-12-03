// Local business tools answered per request with made-up businesses (fixtures/catalog/endpoints/ hold their catalog
// entries), so specs can check a table's rows. Crawl4AI's Maps search answers up to `limit` businesses for an area:
// "<Area> <query> 1".."4", each area its own, plus "Citywide <query>" with the same place id in every area (added
// once). Business 1 has a website, 2 a Facebook page as its website, 3 none, 4 a domain Crawl4AI's company lookup
// doesn't know: that lookup answers its 404, relayed as treg relays a provider's answer (no X-Treg-Error), free.
// Reviews: three per place, their ids made from the place id. Answers keep Crawl4AI's shape: usage before rows.
const MAPS = 'crawl4ai.google.serp.maps'
const COMPANY = 'crawl4ai.companies.enrich'
const REVIEWS = 'crawl4ai.google.maps.reviews'
export const isLocalTool = id => id === MAPS || id === COMPANY || id === REVIEWS

const slug = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 40) || 'x'
// A Maps cid is a number of its own for each place: made from the whole place id, so no two places share one.
const cidOf = place => String([...place].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7))
const recipe = (name, rows) => ({
  meta: { blocked: [], elapsed_ms: 0, from_cache: false, llm_calls: 0, pages_fetched: 1, partial: false, warnings: [] },
  recipe: name,
  usage: { boxes: ['gate'], cache: 'miss', engine: 'recipe', units: 1,
    lines: [{ about: 'the call', boxes: ['gate'], cache: 'miss', call: 'recipes', engine: 'gate', units: 1 }] },
  version: 1, rows,
})

function business(area, query, n, place, website, rating, reviews) {
  const town = String(area).split(',')[0].trim()
  return {
    address: `${n} High St, ${town}`, categories: ['Plumber'], category: 'Plumber', cid: cidOf(place),
    latitude: -33.8 - n / 100, longitude: 151.2 + n / 100, name: n ? `${town} ${query} ${n}` : `Citywide ${query}`,
    phone: n === 3 ? null : `+1 555 0100 ${n}`, place_id: place, position: n || 5, rating, review_count: reviews,
    url: `https://www.google.com/maps/place/?q=place_id:${place}`, website,
  }
}

function mapsAnswer(body) {
  const area = body.location ?? 'Anywhere', query = body.query ?? 'business', key = `${slug(area)}${slug(query)}`
  const all = [
    business(area, query, 1, `ChIJmock${key}1`, `https://www.${key}1.example/`, 4.8, 120),
    business(area, query, 2, `ChIJmock${key}2`, `https://www.facebook.com/${key}2`, 4.2, 15),
    business(area, query, 3, `ChIJmock${key}3`, null, 3.9, 3),
    business(area, query, 4, `ChIJmock${key}4`, `https://unknown-${key}.example`, 4.6, 48),
    business(area, query, 0, `ChIJmockshared${slug(query)}`, `https://www.citywide${slug(query)}.example/`, 4.5, 60),
  ]
  return recipe('google-maps-places', all.slice(0, Math.max(1, Number(body.limit) || 20)))
}

function companyAnswer(query) {
  const domain = new URLSearchParams(query).get('domain') ?? ''
  if (domain.includes('unknown')) return { providerStatus: 404, body: { error: 'Lead has no record of this domain' } }
  const s = slug(domain)
  return {
    data: {
      domain, name: domain, description: 'Made up for tests.', emails: [`hello@${domain}`], phones: [],
      socials: { facebook: `https://www.facebook.com/${s}`, instagram: `https://www.instagram.com/${s}/`,
        linkedin: `https://www.linkedin.com/company/${s}/`, x: null, youtube: null },
    },
    meta: { took_ms: 5 },
  }
}

function reviewsAnswer(body) {
  const place = String(body.place ?? '')
  const rows = [1, 2, 3].map(n => ({
    author: `Reviewer ${n}`, date: `2026-11-2${n}T10:00:00Z`, likes: 0, owner_reply: n === 1 ? 'Thank you!' : null,
    place_id: place, rating: 6 - n, review_id: `${place}-review-${n}`, text: `Review ${n} of ${place}.`,
    url: `https://www.google.com/maps/reviews/${place}-review-${n}`,
  }))
  return recipe('google-maps-reviews', rows.slice(0, Math.max(1, Number(body.limit) || 5)))
}

export function localAnswer(toolId, body, query) {
  if (toolId === MAPS) return mapsAnswer(body)
  if (toolId === COMPANY) return companyAnswer(query)
  return reviewsAnswer(body)
}
