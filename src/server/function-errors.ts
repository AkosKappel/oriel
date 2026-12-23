import { DrizzleQueryError } from 'drizzle-orm/errors'

// The browser gets the message of whatever a server function throws, and pages show it.

/** A failed query (its message holds the SQL and its values) or a failure of the driver itself. */
export const isDatabaseError = (error: unknown) =>
  error instanceof DrizzleQueryError ||
  (error instanceof Error && 'code' in error && typeof error.code === 'string')

/** Start throws refused input as a JSON list of issues; this is the first one's own message. */
export function inputMessage(error: unknown): string | undefined {
  if (!(error instanceof Error) || !error.message.startsWith('[')) return
  try {
    const message = JSON.parse(error.message)[0]?.message
    return typeof message === 'string' ? message : undefined
  } catch {
    return undefined
  }
}
