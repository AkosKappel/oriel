import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { paraglideMiddleware } from '#/paraglide/server.js'

// Notifications, checked in this one app process: due times every minute, the morning reminder and
// changes by other members every five. Loaded on the first run, so settings are still checked on
// first use, not at start. The flag keeps Vite's module reloads in development from starting more
// timers.
const scheduled = globalThis as { notificationTimers?: NodeJS.Timeout[] }
const jobs = () => import('#/server/notifications')
scheduled.notificationTimers ??= [
  setInterval(
    () => void jobs().then(({ runTimedReminders }) => runTimedReminders()),
    60_000,
  ),
  setInterval(
    () => void jobs().then(({ runNotifications }) => runNotifications()),
    5 * 60_000,
  ),
]

// Every request runs in its language (cookie, then Accept-Language, then English), so pages
// rendered on the server and messages from server functions match the browser.
export default createServerEntry({
  fetch: (request, opts) =>
    paraglideMiddleware(request, () => handler.fetch(request, opts)),
})
