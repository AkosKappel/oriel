import type { ReactNode } from 'react'
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components'

/**
 * A titled dialog that rises from the bottom on phones and sits centered from `sm`. Put it inside a
 * `DialogTrigger` after the button that opens it; `children` gets `close`.
 */
export function Sheet({
  title,
  role,
  wide = false,
  children,
}: {
  title: string
  role?: 'dialog' | 'alertdialog'
  /** Wider and scrolling, for longer content such as note history. */
  wide?: boolean
  children: (close: () => void) => ReactNode
}) {
  return (
    <ModalOverlay
      isDismissable
      className="fixed inset-0 z-50 grid place-items-end bg-foreground/20 p-4 sm:place-items-center"
    >
      <Modal
        className={
          wide
            ? 'max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-md bg-background p-6 shadow-lg'
            : 'w-full max-w-sm rounded-md bg-background p-6 shadow-lg'
        }
      >
        <Dialog
          role={role}
          className={`flex flex-col outline-none ${wide ? 'gap-4' : 'gap-3'}`}
        >
          {({ close }) => (
            <>
              <Heading slot="title" className="font-serif text-2xl">
                {title}
              </Heading>
              {children(close)}
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  )
}
