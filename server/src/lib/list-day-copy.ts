// The day a ready-made table's search writes on each row it adds (First seen in Hiring signals, Social research and
// Local businesses), as list copies (pure). Each start sets its copy again, from the copies as their maker lays them
// out now (listCopiesNow: an old Social research search's fixed day becomes a day copy first). Its copy is marked
// (`stamp`: set by those tables' creates and their upgrades, kept by a rename, which rewrites only `to`). A setup made
// before the mark: its day copy, else its one copy from no column shaped as released setups wrote it ('' or a
// YYYY-MM-DD day: lib/old-day-copy.ts), else its copy from no column into the default column (`to`); whichever it is
// gets the mark and keeps its column. Any other copy from no column is the asker's (a Source, a Platform, a Team),
// kept as it is. Only when none fits (First seen deleted) is a marked copy into `to` added.
import { openRolesCopies } from './hiring/open-roles-input';
import { socialSearchCopies } from './social/search-copies';
import { oldDayCopy } from './old-day-copy';
import type { ListCopyInput } from './enrich-list-input';

// job: the search's tool and whether it keeps the rows it found before (what listCopiesNow reads).
export function stampDay(copy: ListCopyInput[], to: string, put: { value: string } | { day: string | null },
  job: { toolId: string; keep: boolean }): ListCopyInput[] {
  const now = listCopiesNow(job.toolId, job.keep, copy);
  const fixed = now.filter(c => c.from === '');
  const at = fixed.find(c => c.stamp === true) ?? fixed.find(c => c.day !== undefined) ?? oldDayCopy(fixed)
    ?? fixed.find(c => c.to.toLowerCase() === to.toLowerCase());
  return [...now.filter(c => c !== at), { from: '', to: at?.to ?? to, ...put, stamp: true }];
}

// A Cubex-made list job's copies as its maker lays them out now, whatever setup a run recalled (a rerun, auto-run, a
// schedule, a setup, an edit in the app) or resumed: Open roles (lib/hiring/open-roles-input.ts) and Social research's
// searches (lib/social/search-copies.ts). Any other list job's copies as they were.
type CopyLike = { from: string; to: string; value?: string; clean?: 'domain'; day?: string | null; stamp?: true };
export function listCopiesNow<T extends CopyLike>(toolId: string, keep: boolean | undefined, copy: T[]): T[] {
  return socialSearchCopies(toolId, keep, openRolesCopies(toolId, keep, copy));
}
