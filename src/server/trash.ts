import { lt } from 'drizzle-orm'
import { trashDays } from '#/data/organize'
import { db } from '#/server/db'
import { items } from '#/server/db/schema'

/**
 * Deletes for good what has been in the trash for longer than it promises to keep it; entries and
 * history go with the item, and sync removes it from every device. Runs here and not on devices,
 * because only the server knows whether an item was restored in the meantime.
 */
export async function purgeOldTrash(now = new Date()) {
  const cutoff = new Date(now.getTime() - trashDays * 86_400_000)
  try {
    await db.delete(items).where(lt(items.deletedAt, cutoff))
  } catch (error) {
    // The next run catches up.
    console.error(
      JSON.stringify({
        level: 'error',
        msg: 'emptying old trash failed',
        error: String(error),
      }),
    )
  }
}
