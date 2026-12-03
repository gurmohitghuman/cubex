// Local business tables (lib/local/, services/local-*.ts). Guards, not quotas.
import { envMs } from './env-int';

// Areas a new table starts with (one Maps search each; more rows can come later), and an area's or a kind of
// business's length.
export const LOCAL_MAX_AREAS = 25;
export const LOCAL_MAX_TEXT_CHARS = 100;
// Businesses one Maps search asks for: Google Maps' own most, and the price is the same for 1 or 100.
export const LOCAL_PER_SEARCH = 100;
// The newest Google reviews kept per business by the reviews step (one call: the price is the same for 1 or 100).
export const LOCAL_REVIEWS_PER_BUSINESS = 10;
// Find businesses waits this long for a start before it that still holds the Searches sheet (milliseconds).
export const LOCAL_START_WAIT_MS = envMs('LOCAL_START_WAIT_MS', 15_000);
// A city table's most businesses with an email a city search buys (its hold: this many leads), at most.
export const LOCAL_CITY_MAX_MOST = 10_000;
// The free checks of a category or a table's cities (treg's own free tools): how long one may take (milliseconds),
// and the cities Find businesses' estimate checks at most (one dry run of the city search takes up to 50).
export const LOCAL_FREE_CHECK_MS = envMs('LOCAL_FREE_CHECK_MS', 10_000);
export const LOCAL_CITY_CHECK_MAX = 50;
// Google Maps categories a city search takes at most (comma-separated in its Search).
export const LOCAL_MAX_CATEGORIES = 3;
// Searches rows Find businesses' estimate reads at most to find the cities it checks.
export const LOCAL_CITY_SCAN_ROWS = 5_000;
