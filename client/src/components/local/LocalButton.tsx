import React, { useState } from 'react'
import { MapPin } from 'lucide-react'
import { LocalDialog } from './LocalDialog'

// The way in: a button that opens the dialog (the dashboard, the New Table dialog).
export const LocalButton: React.FC<{ className?: string }> = ({ className = '' }) => {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} data-testid="local-open"
        className={`btn-secondary flex items-center justify-center gap-2 text-sm px-4 py-2 ${className}`}>
        <MapPin className="h-4 w-4" /><span>Find local businesses</span>
      </button>
      {open && <LocalDialog isOpen={open} onClose={() => setOpen(false)} />}
    </>
  )
}
