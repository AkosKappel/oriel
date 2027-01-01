import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import * as webpush from 'web-push'
import { env } from '#/env'
import { describeActivity } from '#/lib/activity'
import { isLocale } from '#/lib/locale'
import type { Locale } from '#/paraglide/runtime.js'
import { db } from '#/server/db'
import {
  activity,
  entries,
  items,
  pushSubscription,
  spaceMember,
} from '#/server/db/schema'
import {
  changesMessage,
  localClock,
  noticedActions,
  reminderMessage,
  timedMessage,
} from '#/server/notification-rules'

// Notifications (Web Push), each kind only where the device asked for it:
//   morning reminder  once a day from 08:00 in the device's time zone, the open tasks due by then
//   changes           what other members added or checked off, gathered into one notification
//   at a task's time  each open task with a due time, when the device's clock reaches it
// Run from the server entry (src/server.ts): due times every minute, the rest every five.
// A device whose session ended (`sessionId` is null) gets nothing until it is signed in again.
// `remindedOn`, `changesSince` and `timedSince` record what went out, so restarts never send twice.
const morning = 8
// Changes wait until they are this old, so someone adding a few things is one notification.
const settleMs = 2 * 60_000

const actor = alias(spaceMember, 'actor')
const reader = alias(spaceMember, 'reader')

/** The user's memberships, for a join that leaves only items in their spaces. */
const inSpacesOf = (userId: string) =>
  and(eq(spaceMember.spaceId, items.spaceId), eq(spaceMember.userId, userId))

/** Open tasks for the user or for anyone, without what is archived, trashed or snoozed past `day`. */
const openTasksFor = (userId: string, day: string) =>
  and(
    eq(items.type, 'task'),
    isNull(items.completedAt),
    isNull(items.archivedAt),
    isNull(items.deletedAt),
    or(isNull(items.snoozedUntil), lte(items.snoozedUntil, day)),
    or(isNull(items.assignedTo), eq(items.assignedTo, userId)),
  )

/** The user's open tasks due by `day`, overdue ones too. */
export async function dueTasks(userId: string, day: string) {
  const rows = await db
    .select({ title: items.title })
    .from(items)
    .innerJoin(spaceMember, inSpacesOf(userId))
    .where(and(openTasksFor(userId, day), lte(items.dueOn, day)))
    .orderBy(asc(items.dueOn), desc(items.priority), asc(items.createdAt))
  return rows.map((row) => row.title)
}

type Clock = { day: string; time: string }

/** The user's open tasks whose due time comes after `since` and by `until`, soonest first. */
export async function timedTasks(userId: string, since: Clock, until: Clock) {
  const due = sql`(${items.dueOn}, ${items.dueTime})`
  return db
    .select({
      id: items.id,
      title: items.title,
      time: sql<string>`${items.dueTime}`,
    })
    .from(items)
    .innerJoin(spaceMember, inSpacesOf(userId))
    .where(
      and(
        openTasksFor(userId, until.day),
        isNotNull(items.dueTime),
        sql`${due} > (${since.day}::date, ${since.time}::text)`,
        sql`${due} <= (${until.day}::date, ${until.time}::text)`,
      ),
    )
    .orderBy(asc(items.dueOn), asc(items.dueTime), desc(items.priority))
}

/** What other members added or checked off in the user's spaces, newest first. */
export async function changesFor(userId: string, after: Date, until: Date) {
  const rows = await db
    .select({
      id: activity.id,
      action: activity.action,
      at: activity.at,
      userId: activity.userId,
      memberName: actor.memberName,
      itemId: items.id,
      itemTitle: items.title,
      entryText: entries.text,
    })
    .from(activity)
    .innerJoin(
      reader,
      and(eq(reader.spaceId, activity.spaceId), eq(reader.userId, userId)),
    )
    .innerJoin(items, eq(items.id, activity.itemId))
    .leftJoin(entries, eq(entries.id, activity.entryId))
    .leftJoin(
      actor,
      and(
        eq(actor.spaceId, activity.spaceId),
        eq(actor.userId, activity.userId),
      ),
    )
    .where(
      and(
        ne(activity.userId, userId),
        inArray(activity.action, [...noticedActions]),
        gt(activity.at, after),
        lte(activity.at, until),
      ),
    )
    .orderBy(desc(activity.at))
  return rows.map(({ at, ...row }) => ({ ...row, at: at.toISOString() }))
}

// Each device is a request from the shared job, so a user keeps only the ones added last.
const maxDevices = 20

export async function keepLatestDevices(userId: string) {
  const latest = db
    .select({ id: pushSubscription.id })
    .from(pushSubscription)
    .where(eq(pushSubscription.userId, userId))
    .orderBy(desc(pushSubscription.createdAt))
    .limit(maxDevices)
  await db
    .delete(pushSubscription)
    .where(
      and(
        eq(pushSubscription.userId, userId),
        notInArray(pushSubscription.id, latest),
      ),
    )
}

const localeOf = (value: string): Locale => (isLocale(value) ? value : 'en')

/** A job that does nothing without keys, never overlaps itself, and logs what goes wrong. */
function notificationJob(work: (now: Date) => Promise<void>) {
  let running = false
  return async (now = new Date()) => {
    if (running || !env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return
    running = true
    try {
      webpush.setVapidDetails(
        env.VAPID_SUBJECT,
        env.VAPID_PUBLIC_KEY,
        env.VAPID_PRIVATE_KEY,
      )
      await work(now)
    } catch (error) {
      console.error(
        JSON.stringify({
          level: 'error',
          msg: 'notifications failed',
          error: String(error),
        }),
      )
    } finally {
      running = false
    }
  }
}

export const runNotifications = notificationJob(async (now) => {
  const subscriptions = await db
    .select()
    .from(pushSubscription)
    .where(isNotNull(pushSubscription.sessionId))
  for (const subscription of subscriptions) {
    if (subscription.changes) await noticeChanges(subscription, now)
    if (!subscription.reminders) continue
    const clock = localClock(now, subscription.timeZone)
    if (!clock || clock.hour < morning) continue
    if (subscription.remindedOn && subscription.remindedOn >= clock.day)
      continue
    const message = reminderMessage(
      await dueTasks(subscription.userId, clock.day),
      localeOf(subscription.locale),
    )
    if (message)
      await send(subscription, { ...message, tag: `due-${clock.day}` })
    await db
      .update(pushSubscription)
      .set({ remindedOn: clock.day })
      .where(eq(pushSubscription.id, subscription.id))
  }
})

/**
 * Sends each task at its time in the device's zone. Times in the hour that repeats when summer
 * time ends are sent twice; comparing moments instead of clock times would fix that.
 */
export const runTimedReminders = notificationJob(async (now) => {
  const subscriptions = await db
    .select()
    .from(pushSubscription)
    .where(
      and(
        eq(pushSubscription.reminders, true),
        isNotNull(pushSubscription.sessionId),
      ),
    )
  for (const subscription of subscriptions) {
    const since = localClock(subscription.timedSince, subscription.timeZone)
    const until = localClock(now, subscription.timeZone)
    if (!since || !until || now <= subscription.timedSince) continue
    const tasks = await timedTasks(subscription.userId, since, until)
    for (const task of tasks) {
      await send(subscription, {
        ...timedMessage(task, localeOf(subscription.locale)),
        tag: `task-${task.id}`,
      })
    }
    await db
      .update(pushSubscription)
      .set({ timedSince: now })
      .where(eq(pushSubscription.id, subscription.id))
  }
})

async function noticeChanges(
  subscription: typeof pushSubscription.$inferSelect,
  now: Date,
) {
  const until = new Date(now.getTime() - settleMs)
  if (until <= subscription.changesSince) return
  const locale = localeOf(subscription.locale)
  const message = changesMessage(
    describeActivity(
      await changesFor(subscription.userId, subscription.changesSince, until),
      locale,
    ),
    locale,
  )
  // One tag: a newer summary replaces an unread one instead of piling up.
  if (message) await send(subscription, { ...message, tag: 'changes' })
  await db
    .update(pushSubscription)
    .set({ changesSince: until })
    .where(eq(pushSubscription.id, subscription.id))
}

async function send(
  subscription: typeof pushSubscription.$inferSelect,
  message: { title: string; body: string; url: string; tag: string },
) {
  try {
    await webpush.sendNotification(
      {
        endpoint: subscription.endpoint,
        keys: { p256dh: subscription.p256dh, auth: subscription.auth },
      },
      JSON.stringify(message),
      // One stalled push service must not hold up the job (and everyone after it) for good.
      { TTL: 12 * 3600, timeout: 10_000 },
    )
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode
    // Gone or unknown: the browser dropped the subscription.
    if (status === 404 || status === 410) {
      await db
        .delete(pushSubscription)
        .where(eq(pushSubscription.id, subscription.id))
    } else {
      console.error(
        JSON.stringify({
          level: 'warn',
          msg: 'push not sent',
          status,
          error: status ? undefined : String(error),
        }),
      )
    }
  }
}
