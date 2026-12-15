// The dot that marks runs, on a sheet's tab (components/sheet/SheetTabActivityDot.tsx) and in the home's Runs column
// (components/dashboard/TablesTable.tsx): green and blinking while a run is going, gray while runs are only paused.
export const runDotClass = (going: boolean): string => (going ? 'bg-green-500 animate-pulse' : 'bg-gray-400')
