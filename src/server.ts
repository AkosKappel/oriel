import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { paraglideMiddleware } from '#/paraglide/server.js'

// Checked in this one app process: due times every minute, the morning reminder and changes by other
// members every five, old trash every hour. Loaded on the first run, so settings are still checked on
// first use, not at start. The flag keeps Vite's module reloads in development from starting more
// timers.
const scheduled = globalThis as { timers?: NodeJS.Timeout[] }
const jobs = () => import('#/server/notifications')
scheduled.timers ??= [
  setInterval(
    () => void jobs().then(({ runTimedReminders }) => runTimedReminders()),
    60_000,
  ),
  setInterval(
    () => void jobs().then(({ runNotifications }) => runNotifications()),
    5 * 60_000,
  ),
  setInterval(
    () =>
      void import('#/server/trash').then(({ purgeOldTrash }) =>
        purgeOldTrash(),
      ),
    60 * 60_000,
  ),
]

// Every request runs in its language (cookie, then Accept-Language, then English), so pages
// rendered on the server and messages from server functions match the browser.
export default createServerEntry({
  fetch: (request, opts) =>
    paraglideMiddleware(request, () => handler.fetch(request, opts)),
})
