import { createServerFn } from '@tanstack/react-start'
import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { env } from '#/env'
import { m } from '#/paraglide/messages.js'
import { getLocale } from '#/paraglide/runtime.js'
import { db } from '#/server/db'
import { pushSubscription } from '#/server/db/schema'
import { isPushEndpoint, localClock } from '#/server/notification-rules'
import { keepLatestDevices } from '#/server/notifications'
import { signedIn } from '#/server/signed-in'

// Settings, Notifications. Offered only when the server has a VAPID key pair. A device is
// subscribed while it wants at least one kind; turning both off removes it.

export const getNotificationKey = createServerFn({ method: 'GET' }).handler(
  () => env.VAPID_PUBLIC_KEY ?? null,
)

const choices = z.object({ reminders: z.boolean(), changes: z.boolean() })

/** What this device asked for, or null when it is not subscribed (for this user). */
export const getDeviceNotifications = createServerFn({ method: 'POST' })
  .middleware([signedIn])
  .validator(z.object({ endpoint: z.string().max(2000) }))
  .handler(async ({ context, data }) => {
    const [found] = await db
      .select({
        reminders: pushSubscription.reminders,
        changes: pushSubscription.changes,
      })
      .from(pushSubscription)
      .where(
        and(
          eq(pushSubscription.userId, context.userId),
          eq(pushSubscription.endpoint, data.endpoint),
        ),
      )
    return found ?? null
  })

export const saveSubscription = createServerFn({ method: 'POST' })
  .middleware([signedIn])
  .validator(
    choices.extend({
      endpoint: z.string().max(2000).refine(isPushEndpoint),
      keys: z.object({
        p256dh: z.string().min(1).max(200),
        auth: z.string().min(1).max(100),
      }),
      timeZone: z
        .string()
        .max(64)
        .refine((zone) => localClock(new Date(), zone) !== null),
    }),
  )
  .handler(async ({ context, data }) => {
    if (!env.VAPID_PUBLIC_KEY) {
      throw new Error(m.err_push_off())
    }
    const values = {
      userId: context.userId,
      sessionId: context.sessionId,
      endpoint: data.endpoint,
      p256dh: data.keys.p256dh,
      auth: data.keys.auth,
      timeZone: data.timeZone,
      // The language this request runs in, which is the one the device shows.
      locale: getLocale(),
      reminders: data.reminders,
      changes: data.changes,
    }
    // Changes and due times count from when they are turned on, so what came before is not sent; changing
    // the other setting leaves pending changes alone. They count from now after the session ended too.
    await db
      .insert(pushSubscription)
      .values(values)
      .onConflictDoUpdate({
        target: pushSubscription.endpoint,
        set: {
          ...values,
          changesSince: sql`case when ${pushSubscription.changes} and ${pushSubscription.sessionId} is not null then ${pushSubscription.changesSince} else now() end`,
          timedSince: sql`case when ${pushSubscription.reminders} and ${pushSubscription.sessionId} is not null then ${pushSubscription.timedSince} else now() end`,
        },
      })
    await keepLatestDevices(context.userId)
  })

/**
 * Keeps notifications in step with the device: the morning reminder in the zone it is in now
 * (after travel), the language it shows now, and the session it is signed in with. After a pause
 * (its session had ended) it starts from now, not with everything missed meanwhile.
 */
export const updateDevice = createServerFn({ method: 'POST' })
  .middleware([signedIn])
  .validator(
    z.object({
      endpoint: z.string().max(2000),
      timeZone: z
        .string()
        .max(64)
        .refine((zone) => localClock(new Date(), zone) !== null),
    }),
  )
  .handler(async ({ context, data }) => {
    await db
      .update(pushSubscription)
      .set({
        timeZone: data.timeZone,
        locale: getLocale(),
        sessionId: context.sessionId,
        changesSince: sql`case when ${pushSubscription.sessionId} is null then now() else ${pushSubscription.changesSince} end`,
        timedSince: sql`case when ${pushSubscription.sessionId} is null then now() else ${pushSubscription.timedSince} end`,
      })
      .where(
        and(
          eq(pushSubscription.userId, context.userId),
          eq(pushSubscription.endpoint, data.endpoint),
        ),
      )
  })

export const removeSubscription = createServerFn({ method: 'POST' })
  .middleware([signedIn])
  .validator(z.object({ endpoint: z.string().max(2000) }))
  .handler(async ({ context, data }) => {
    await db
      .delete(pushSubscription)
      .where(
        and(
          eq(pushSubscription.userId, context.userId),
          eq(pushSubscription.endpoint, data.endpoint),
        ),
      )
  })
