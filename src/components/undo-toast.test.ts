import { toast } from 'sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toastWithUndo } from '#/components/undo-toast'

vi.mock('sonner', () => ({ toast: vi.fn() }))

type Options = { action: { label: string; onClick: () => void } }

function clickUndo() {
  const [, options] = vi.mocked(toast).mock.calls[0] as [string, Options]
  options.action.onClick()
}

describe('toastWithUndo', () => {
  afterEach(() => vi.clearAllMocks())

  it('runs the undo when Undo is clicked', () => {
    const undo = vi.fn(() => Promise.resolve())
    toastWithUndo('Moved to the trash.', undo)
    expect(toast).toHaveBeenCalledWith(
      'Moved to the trash.',
      expect.objectContaining({ action: expect.anything() }),
    )
    clickUndo()
    expect(undo).toHaveBeenCalledOnce()
  })

  it('says so when the undo fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    toastWithUndo('Moved to the trash.', () => Promise.reject(new Error('no')))
    clickUndo()
    await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(2))
    expect(vi.mocked(toast).mock.calls[1][0]).toBe('That did not work.')
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })
})
