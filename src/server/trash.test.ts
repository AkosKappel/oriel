import { eq } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'

// Needs the database (`docker compose up -d db` and `pnpm db:migrate`).
describe.skipIf(!process.env.DATABASE_URL)('purgeOldTrash', async () => {
  const { db } = await import('#/server/db')
  const { entries, items, user } = await import('#/server/db/schema')
  const { releaseSpaces } = await import('#/server/sharing')
  const { ensurePersonalSpace } = await import('#/server/spaces')
  const { purgeOldTrash } = await import('#/server/trash')

  const userId = `test-${crypto.randomUUID()}`

  afterAll(async () => {
    await releaseSpaces(userId)
    await db.delete(user).where(eq(user.id, userId))
  })

  it('deletes only what has been in the trash for over 30 days, with its entries', async () => {
    await db
      .insert(user)
      .values({ id: userId, name: 'Test', email: `${userId}@example.com` })
    const spaceId = await ensurePersonalSpace(userId)
    // Long ago, so the run leaves every other row in the development database alone.
    const now = new Date('2001-03-01T12:00:00Z')
    const list = (title: string, deletedAt: string | null) => ({
      id: crypto.randomUUID(),
      spaceId,
      type: 'list',
      title,
      deletedAt: deletedAt ? new Date(deletedAt) : null,
    })
    const old = list('Old', '2001-01-29T12:00:00Z')
    const recent = list('Recent', '2001-02-01T12:00:00Z')
    const restored = list('Restored', null)
    await db.insert(items).values([old, recent, restored])
    await db.insert(entries).values(
      [old, recent].map(({ id }) => ({
        id: crypto.randomUUID(),
        itemId: id,
        spaceId,
        text: 'Milk',
      })),
    )

    await purgeOldTrash(now)

    const left = await db.select().from(items).where(eq(items.spaceId, spaceId))
    expect(left.map(({ title }) => title).sort()).toEqual([
      'Recent',
      'Restored',
    ])
    const leftEntries = await db
      .select()
      .from(entries)
      .where(eq(entries.spaceId, spaceId))
    expect(leftEntries.map(({ itemId }) => itemId)).toEqual([recent.id])
  })
})
