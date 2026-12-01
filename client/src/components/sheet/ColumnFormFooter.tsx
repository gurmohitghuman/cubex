import { ModalStickyFooter, STICKY_FORM } from '@/components/Modal'

// The buttons under a form in the Add Column dialog: the dialog is a fixed box whose middle scrolls
// (NewColumnModal), so they stay pinned to its bottom edge while the form scrolls under them, and sit at the bottom
// of the box when the form is short. The form's error shows here too, so it's never scrolled away. They are Modal's
// sticky footer (components/Modal.tsx), which any dialog with a form owning its buttons uses.
export const ColumnFormFooter = ModalStickyFooter

// A form's own box in that scroll area: a column that fills it, so the footer above lands at the bottom.
export const COLUMN_FORM = STICKY_FORM
