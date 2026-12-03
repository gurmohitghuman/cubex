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
