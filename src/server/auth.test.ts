import { eq } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'

// Needs the database (`docker compose up -d db` and `pnpm db:migrate`).
describe.skipIf(!process.env.DATABASE_URL)('password reset', async () => {
  const { db } = await import('#/server/db')
  const { passkey, pushSubscription, session, user } = await import(
    '#/server/db/schema'
  )
  const { auth } = await import('#/server/auth')

  const created: string[] = []

  afterAll(async () => {
    // Passkeys go with the users (on delete cascade).
    for (const id of created) await db.delete(user).where(eq(user.id, id))
  })

  it("removes the user's passkeys and ends their notifications, and only theirs", async () => {
    const users = await Promise.all(
      ['reset', 'other'].map(async (name) => {
        const { user: account } = await auth.api.signUpEmail({
          body: {
            name,
            email: `test-${crypto.randomUUID()}@example.com`,
            password: 'a long enough password',
          },
        })
        created.push(account.id)
        const [{ id: sessionId }] = await db
          .select({ id: session.id })
          .from(session)
          .where(eq(session.userId, account.id))
        await db.insert(pushSubscription).values({
          userId: account.id,
          sessionId,
          endpoint: `https://push.example.com/${crypto.randomUUID()}`,
          p256dh: 'key',
          auth: 'auth',
          timeZone: 'UTC',
        })
        await db.insert(passkey).values({
          id: crypto.randomUUID(),
          userId: account.id,
          publicKey: 'key',
          credentialID: crypto.randomUUID(),
          counter: 0,
          deviceType: 'singleDevice',
          backedUp: false,
        })
        return account.id
      }),
    )
    // The token the reset email would carry, stored the way Better Auth stores it.
    const token = crypto.randomUUID()
    const context = await auth.$context
    await context.internalAdapter.createVerificationValue({
      identifier: `reset-password:${token}`,
      value: users[0],
      expiresAt: new Date(Date.now() + 60_000),
    })

    await auth.api.resetPassword({
      body: { token, newPassword: 'another long password' },
    })

    const left = await db.select().from(passkey)
    expect(left.filter((row) => row.userId === users[0])).toEqual([])
    expect(left.filter((row) => row.userId === users[1])).toHaveLength(1)

    const sessionOf = async (userId: string) =>
      (
        await db
          .select({ id: pushSubscription.sessionId })
          .from(pushSubscription)
          .where(eq(pushSubscription.userId, userId))
      )[0].id
    expect(await sessionOf(users[0])).toBeNull()
    expect(await sessionOf(users[1])).not.toBeNull()
  })
})

describe.skipIf(!process.env.DATABASE_URL)('account names', async () => {
  const { db } = await import('#/server/db')
  const { user } = await import('#/server/db/schema')
  const { auth } = await import('#/server/auth')

  it('refuses a name that is too long, at sign-up and when renaming', async () => {
    const email = `test-${crypto.randomUUID()}@example.com`
    const password = 'a long enough password'
    const tooLong = 'x'.repeat(101)
    await expect(
      auth.api.signUpEmail({ body: { name: tooLong, email, password } }),
    ).rejects.toThrow('100')

    const { headers, response } = await auth.api.signUpEmail({
      returnHeaders: true,
      body: { name: 'x'.repeat(100), email, password },
    })
    try {
      const cookie = headers
        .getSetCookie()
        .map((value) => value.split(';')[0])
        .join('; ')
      await expect(
        auth.api.updateUser({
          body: { name: tooLong },
          headers: new Headers({ cookie }),
        }),
      ).rejects.toThrow('100')
    } finally {
      await db.delete(user).where(eq(user.id, response.user.id))
    }
  })
})
