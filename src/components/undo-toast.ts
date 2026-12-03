import { toast } from 'sonner'
import { m } from '#/paraglide/messages.js'

/** A toast with Undo. A failed undo is logged and said, instead of failing silently. */
export function toastWithUndo(message: string, undo: () => Promise<unknown>) {
  toast(message, {
    action: {
      label: m.undo(),
      onClick: () => {
        undo().catch((error: unknown) => {
          console.error('Could not undo', error)
          toast(m.failed_generic())
        })
      },
    },
  })
}
