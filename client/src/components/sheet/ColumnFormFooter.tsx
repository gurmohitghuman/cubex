import React, { ReactNode } from 'react'

// The buttons under a form in the Add Column dialog. The dialog is a fixed box
// whose middle scrolls (NewColumnModal), so they stay pinned to its bottom edge
// while the form scrolls under them, and sit at the bottom of the box when the
// form is short. The form's error shows here too, so it's never scrolled away.
// The -mx-6 spans the scroll area's px-6, and mt-auto needs the form to be a
// flex column that fills the area (COLUMN_FORM). On a phone the buttons wrap
// rather than push Cancel off the box's left edge ("Save and look up every row").
export const ColumnFormFooter: React.FC<{ error?: string | null; children: ReactNode }> = ({ error, children }) => (
  <div className="sticky bottom-0 -mx-6 mt-auto border-t border-gray-200 bg-white px-6 py-4">
    {error && <p className="mb-2 text-right text-xs text-red-600" role="alert">{error}</p>}
    <div className="flex flex-wrap items-center justify-end gap-3">{children}</div>
  </div>
)

// A form's own box in that scroll area: a column that fills it, so the footer
// above lands at the bottom.
export const COLUMN_FORM = 'flex flex-1 flex-col gap-4'
