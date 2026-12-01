import React, { Fragment, ReactNode } from 'react'
import { Dialog, Transition } from '@headlessui/react'
import { useCloseAfterOpen } from '@/hooks/useCloseAfterOpen'

interface ModalProps {
  isOpen: boolean
  onClose: () => void
  children: ReactNode
  panelClassName?: string
  // z-index class for the Dialog. Defaults to z-[20000] (the app's standard overlay
  // layer). Override when a modal must stack ABOVE another z-[20000] overlay — e.g.
  // the HTTP template browser opens on top of the HTTP API drawer, so it passes
  // z-[20010]. Without this both share z-[20000] and the nested one can render behind.
  zClassName?: string
  // The element that takes focus when it opens (Headless UI's own pick otherwise).
  initialFocus?: React.MutableRefObject<HTMLElement | null>
}

// A dialog never grows past the window (Gurmohit, 2026-12-01, after Add Column filled the screen): the panel is
// capped at the window's height less the overlay's p-4, and scrolls inside itself if its content is taller. A dialog
// whose content can be long puts it in ModalBody, between its title and a ModalFooter: then the title and the buttons
// stay in view and only the middle scrolls. A dialog whose content switches (tabs, choices) can also give the panel a
// fixed height, as NewColumnModal does, so it doesn't jump. tests/e2e/dialogs-fit-window.spec.ts checks the dialogs.
// Its opening fades and scales it (Tailwind's `transition`: opacity, transform); not `transition-all`, which would
// also animate the cap when the window is resized.
const PANEL_CAP = 'max-h-[calc(100dvh_-_2rem)]'

// The part of a dialog that scrolls when the window is short. Padding as most dialogs' bodies have (p-6), unless
// `className` says otherwise.
export const ModalBody: React.FC<{ className?: string; children: ReactNode; testId?: string }> = ({
  className, children, testId,
}) => (
  <div className={`min-h-0 flex-1 overflow-y-auto ${className ?? 'p-6'}`} data-testid={testId}>{children}</div>
)

// A dialog's buttons, kept in view under its ModalBody. Buttons on the right unless `className` lays them out
// otherwise; they wrap on a phone rather than run off the box. What the buttons cost, and an error from pressing
// them, go here too, above the buttons, never at the bottom of the body where they can be scrolled out of view.
export const ModalFooter: React.FC<{ className?: string; children: ReactNode }> = ({ className, children }) => (
  <div className={`shrink-0 border-t border-gray-200 px-6 py-4 ${
    className ?? 'flex flex-wrap items-center justify-end gap-3'}`}>{children}</div>
)

// The same buttons for a form that renders its own, inside a ModalBody with px-6 and no bottom padding: sticky to
// the body's bottom edge while the form scrolls under it, and at the bottom of the box when the form is short (its
// root must then be a flex column that fills the body: STICKY_FORM). The form's error shows above the buttons. Give
// that ModalBody `scroll-pb-24`, so a field reached with Tab scrolls clear of the buttons.
export const ModalStickyFooter: React.FC<{ error?: string | null; children: ReactNode }> = ({ error, children }) => (
  <div className="sticky bottom-0 -mx-6 mt-auto border-t border-gray-200 bg-white px-6 py-4">
    {error && <p className="mb-2 text-right text-xs text-red-600" role="alert">{error}</p>}
    <div className="flex flex-wrap items-center justify-end gap-3">{children}</div>
  </div>
)
export const STICKY_FORM = 'flex flex-1 flex-col gap-4'

// Holds a dialog's title, ModalBody and ModalFooter together when one element must wrap them all (a test id).
export const ModalFrame: React.FC<{ testId?: string; children: ReactNode }> = ({ testId, children }) => (
  <div className="flex min-h-0 flex-1 flex-col" data-testid={testId}>{children}</div>
)

export const Modal: React.FC<ModalProps> = ({
  isOpen, onClose, children, panelClassName, zClassName, initialFocus,
}) => {
  // A close asked for while it opens waits for the open to end (hooks/useCloseAfterOpen.ts).
  const { show, beforeEnter, afterEnter } = useCloseAfterOpen(isOpen)
  return (
    <Transition.Root show={show} as={Fragment}>
      <Dialog as="div" className={`relative ${zClassName || 'z-[20000]'}`} onClose={onClose}
        initialFocus={initialFocus}>
        {/* Overlay */}
        <Transition.Child
          as={Fragment}
          beforeEnter={beforeEnter}
          afterEnter={afterEnter}
          enter="ease-out duration-150"
          enterFrom="opacity-0"
          enterTo="opacity-100"
          leave="ease-in duration-150"
          leaveFrom="opacity-100"
          leaveTo="opacity-0"
        >
          <div className="fixed inset-0 bg-black/40 backdrop-blur-[1px]" />
        </Transition.Child>

        {/* Panel */}
        <div className="fixed inset-0 overflow-y-auto">
          <div className="flex min-h-full items-center justify-center p-4">
            <Transition.Child
              as={Fragment}
              beforeEnter={beforeEnter}
              afterEnter={afterEnter}
              enter="ease-out duration-150"
              enterFrom="opacity-0 translate-y-1 scale-95"
              enterTo="opacity-100 translate-y-0 scale-100"
              leave="ease-in duration-150"
              leaveFrom="opacity-100 translate-y-0 scale-100"
              leaveTo="opacity-0 translate-y-1 scale-95"
            >
              <Dialog.Panel className={
                `w-full ${PANEL_CAP} transform overflow-x-hidden overflow-y-auto bg-white text-left align-middle `
                + `transition flex flex-col ${panelClassName || 'max-w-lg'}`
              }>
                {children}
              </Dialog.Panel>
            </Transition.Child>
          </div>
        </div>
      </Dialog>
    </Transition.Root>
  )
}

export default Modal
