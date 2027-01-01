import { accountHeader } from '#/data/connector'
import { auth } from '#/server/auth'

/**
 * The session for a sync request, or null without one or when it belongs to another account than
 * the data on the device: opening another account's confirmation link signs the browser in as that
 * account. Older versions of the app do not say whose data they hold, so they are not checked.
 */
export async function deviceSession(request: Request) {
  const session = await auth.api.getSession({ headers: request.headers })
  const userId = request.headers.get(accountHeader)
  return userId !== null && userId !== session?.user.id ? null : session
}
