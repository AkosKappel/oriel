import { eq } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import { accountHeader } from '#/data/connector'

// Needs the database (`docker compose up -d db` and `pnpm db:migrate`).
describe.skipIf(!process.env.DATABASE_URL)('deviceSession', async () => {
  const { db } = await import('#/server/db')
  const { user } = await import('#/server/db/schema')
  const { auth } = await import('#/server/auth')
  const { deviceSession } = await import('./device-session')

  let userId = ''
  afterAll(async () => {
    await db.delete(user).where(eq(user.id, userId))
  })

  it('accepts only the account whose data the device holds', async () => {
    const { headers, response } = await auth.api.signUpEmail({
      returnHeaders: true,
      body: {
        name: 'Anna',
        email: `test-${crypto.randomUUID()}@example.com`,
        password: 'a long enough password',
      },
    })
    userId = response.user.id
    const cookie = headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    const ask = async (extra: Record<string, string>) =>
      (
        await deviceSession(
          new Request('http://localhost:3000/api/sync/token', {
            headers: { cookie, ...extra },
          }),
        )
      )?.user.id

    expect(await ask({ [accountHeader]: userId })).toBe(userId)
    expect(await ask({ [accountHeader]: 'another-account' })).toBeUndefined()
    // An older version of the app.
    expect(await ask({})).toBe(userId)
    expect(await ask({ cookie: '', [accountHeader]: userId })).toBeUndefined()
  })
})
