// What a sheet's tab shows next to its name (components/sheet/SheetTabActivityDot.tsx), from the counts the sheet
// list gives each sheet (server lib/sheet-tab-activity.ts): 'going' (a green blinking dot) while a run is going on
// the sheet or rows are being added to it, 'paused' (a gray dot) while its runs are only paused, nothing otherwise.
// The label is the dot's hover text, in the words the home's Runs column uses for runs.

export interface TabActivityCounts {
  runs_going?: number
  runs_paused?: number
  adding_rows?: number
}

export interface TabActivity {
  state: 'going' | 'paused'
  label: string
}

const runs = (n: number) => `${n} ${n === 1 ? 'run' : 'runs'}`

export function tabActivity(sheet: TabActivityCounts): TabActivity | null {
  const going = sheet.runs_going ?? 0
  const paused = sheet.runs_paused ?? 0
  const adding = !!sheet.adding_rows
  if (!going && !paused && !adding) return null
  const parts: string[] = []
  if (going && paused) parts.push(`${runs(going)} going, ${paused} paused`)
  else if (going) parts.push(`${runs(going)} going`)
  else if (paused) parts.push(`${runs(paused)} paused`)
  if (adding) parts.push('Rows are being added')
  return { state: going || adding ? 'going' : 'paused', label: parts.join('. ') }
}
