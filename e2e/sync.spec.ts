import { expect, test } from '@playwright/test'
import { capture, newEmail, password, rows, signIn, signUp } from './helpers'

test('keeps two devices of one account in sync, also after one was offline', async ({
  browser,
}) => {
  const phone = await (await browser.newContext()).newPage()
  const laptop = await (await browser.newContext()).newPage()

  const email = await signUp(phone, 'Ada')
  await capture(phone, 'List', 'Groceries: milk, eggs')
  await signIn(laptop, email)
  await expect(rows(laptop).filter({ hasText: 'Groceries' })).toContainText(
    '2 left',
  )

  // A change on one device arrives live on the other.
  await rows(laptop).filter({ hasText: 'Groceries' }).click()
  await laptop
    .getByRole('checkbox', { name: 'Check milk' })
    .check({ force: true })
  await expect(rows(phone).filter({ hasText: 'Groceries' })).toContainText(
    '1 left',
  )

  // Written offline, sent after reconnecting.
  await phone.context().setOffline(true)
  await capture(phone, 'Task', 'Written on the train')
  await phone.context().setOffline(false)
  await laptop.goto('/app')
  await expect(
    rows(laptop).filter({ hasText: 'Written on the train' }),
  ).toBeVisible()

  // A deletion reaches the other device too (through the trash).
  await rows(laptop).filter({ hasText: 'Written on the train' }).click()
  await laptop.getByRole('button', { name: 'Move task to the trash' }).click()
  await expect(
    rows(phone).filter({ hasText: 'Written on the train' }),
  ).toHaveCount(0)

  await phone.context().close()
  await laptop.context().close()
})

test('brings back a list that was restored elsewhere before this device emptied its trash', async ({
  browser,
}) => {
  const phone = await (await browser.newContext()).newPage()
  const laptop = await (await browser.newContext()).newPage()
  const email = await signUp(phone, 'Ada')
  await capture(phone, 'List', 'Groceries: milk, eggs')
  await rows(phone).filter({ hasText: 'Groceries' }).click()
  await phone.getByRole('button', { name: 'Move list to the trash' }).click()
  await signIn(laptop, email)
  await laptop.goto('/app?view=trash')
  await expect(rows(laptop).filter({ hasText: 'Groceries' })).toBeVisible()

  await laptop.context().setOffline(true)
  await phone.goto('/app?view=trash')
  await rows(phone).filter({ hasText: 'Groceries' }).click()
  // The restored list must be on the server before the laptop is back.
  const restored = phone.waitForResponse('**/api/sync/upload')
  await phone.getByRole('button', { name: 'Restore' }).click()
  await restored
  await laptop.getByRole('button', { name: 'Empty trash' }).click()
  await expect(rows(laptop)).toHaveCount(0)
  await laptop.context().setOffline(false)

  await laptop.goto('/app')
  await expect(rows(laptop).filter({ hasText: 'Groceries' })).toContainText(
    '2 left',
  )

  await phone.context().close()
  await laptop.context().close()
})

test('keeps unsent changes while the browser is signed in to another account', async ({
  page,
  browser,
}) => {
  const email = await signUp(page, 'Ada')
  await page.route('**/api/sync/upload', (route) => route.abort())
  await capture(page, 'Note', 'Not sent yet')

  // What opening another account's confirmation link does: the session changes, the data does not.
  const other = await page.context().request.post('/api/auth/sign-up/email', {
    headers: {
      origin: new URL(page.url()).origin,
      'x-forwarded-for': '198.51.100.255',
    },
    data: { name: 'Ben', email: newEmail(), password },
  })
  expect(other.ok()).toBe(true)
  await page.unroute('**/api/sync/upload')
  await page.goto('/app')
  await expect(
    page.getByRole('link', { name: 'Sign in to sync' }),
  ).toBeVisible()
  await expect(rows(page).filter({ hasText: 'Not sent yet' })).toBeVisible()

  await signIn(page, email)
  const laptop = await (await browser.newContext()).newPage()
  await signIn(laptop, email)
  await expect(rows(laptop).filter({ hasText: 'Not sent yet' })).toBeVisible()
  await laptop.context().close()
})
