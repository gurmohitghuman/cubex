// The copy a ready-made table's search wrote its day with before the copy was marked (`stamp`: lib/list-day-copy.ts),
// known by its shape (pure). Released setups wrote only two texts there: '' (Hiring signals' and Social research's
// creates) and a YYYY-MM-DD day (each hiring check, each Find posts). It is the one copy from no column holding one of
// those, whatever its column is called now; any other text, such as a Source = LinkedIn or a Platform = TikTok the
// asker added, is the asker's. Two such copies: neither is known for sure, so none is.
const OLD_DAY = /^\d{4}-\d{2}-\d{2}$/;

type CopyLike = { from: string; value?: string; day?: string | null; stamp?: true };
export function oldDayCopy<T extends CopyLike>(copy: T[]): T | null {
  const old = copy.filter(c => c.from === '' && c.day === undefined && !c.stamp && c.value !== undefined
    && (c.value === '' || OLD_DAY.test(c.value)));
  return old.length === 1 ? old[0] : null;
}
