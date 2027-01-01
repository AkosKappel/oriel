// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('#/server/account', () => ({ getAccount: vi.fn() }))

const { currentAccount, subscribeAccount } = await import('./account')

afterEach(() => localStorage.clear())

it('follows a sign-in and a sign-out in another tab', () => {
  const changed = vi.fn()
  subscribeAccount(changed)
  const account = { userId: 'u', spaceId: 's', name: 'Anna', email: 'a@b.c' }

  localStorage.setItem('oriel.account', JSON.stringify(account))
  window.dispatchEvent(new StorageEvent('storage', { key: 'oriel.account' }))
  expect(currentAccount()).toEqual(account)

  localStorage.removeItem('oriel.account')
  window.dispatchEvent(new StorageEvent('storage', { key: 'oriel.account' }))
  expect(currentAccount()).toBeNull()

  window.dispatchEvent(new StorageEvent('storage', { key: 'theme' }))
  expect(changed).toHaveBeenCalledTimes(2)
})
