// A Social research search's First seen copy as it is made now (pure): the day each post is added, worked out as it
// is added (lib/enrich-list.ts copyValues), so every run stamps its own day, whoever starts it. One set up before
// v0.8.55 wrote a fixed text: '' from create, or the day of the last Find posts, which a rerun, a schedule or auto-run
// then wrote again. Known by its shape: a platform's search tool, posts kept, no copy marked or holding a day yet, and
// its one copy from no column holding one of those texts (lib/old-day-copy.ts; a Platform the asker added is theirs,
// and stays beside it). That copy becomes the day in UTC (the setup kept no time zone), marked as the table's stamp
// (lib/list-day-copy.ts), its column kept. Any other list job's copies as they were.
import { PLATFORM_SPECS } from './platforms';
import { oldDayCopy } from '../old-day-copy';

const SEARCH_TOOLS = new Set(Object.values(PLATFORM_SPECS).map(p => p.search.toolId));

type CopyLike = { from: string; value?: string; day?: string | null; stamp?: true };
export function socialSearchCopies<T extends CopyLike>(toolId: string, keep: boolean | undefined, copy: T[]): T[] {
  if (!keep || !SEARCH_TOOLS.has(toolId)) return copy;
  if (copy.some(c => c.from === '' && (c.stamp || c.day !== undefined))) return copy;
  const old = oldDayCopy(copy);
  if (!old) return copy;
  return copy.map(c => {
    if (c !== old) return c;
    const { value: _fixed, ...rest } = c;
    return { ...rest, day: null, stamp: true } as unknown as T;
  });
}
