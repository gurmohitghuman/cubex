import React from 'react'
import { tabActivity, TabActivityCounts } from '@/lib/sheet-tab-activity'

// The dot next to a sheet tab's name (lib/sheet-tab-activity.ts): green and blinking while a run is going on the
// sheet or rows are being added to it, gray while its runs are only paused. Hover says how many. The tab list follows
// runs as they start, pause and end (the sheet change-poll's tab list key), so it shows on every tab of the table,
// not only the open one.
export const SheetTabActivityDot: React.FC<{ sheet: TabActivityCounts }> = ({ sheet }) => {
  const activity = tabActivity(sheet)
  if (!activity) return null
  const going = activity.state === 'going'
  return (
    <span
      className={`h-2 w-2 shrink-0 rounded-full ${going ? 'bg-green-500 animate-pulse' : 'bg-gray-400'}`}
      title={activity.label}
      data-testid="sheet-tab-activity"
      data-state={activity.state}
    >
      <span className="sr-only">({activity.label})</span>
    </span>
  )
}
