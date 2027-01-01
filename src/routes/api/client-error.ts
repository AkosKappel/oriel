import { createFileRoute } from '@tanstack/react-router'
import { getIP } from 'better-auth/api'
import { z } from 'zod'
import { auth } from '#/server/auth'
import { createRateLimit } from '#/server/rate-limit'
import { maskTokens } from '#/server/request-log'

const reportSchema = z.object({
  where: z.string().max(100),
  message: z.string().max(1000),
  stack: z.string().max(4000).optional(),
  // A page's address can hold a token (an invite link).
  path: z.string().max(500).transform(maskTokens),
})

// Anyone can call this, signed in or not, so it is limited per address (an IPv6 visitor
// per /64 network, as `getIP` returns it) and only ever logs.
const reportLimit = createRateLimit({ windowMs: 60_000, max: 10 })

/**
 * Errors from browsers (`reportError` in src/lib/report-error.ts), written to the server log.
 * Always answers 204: a device has nothing to do with the result.
 */
export const Route = createFileRoute('/api/client-error')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const address = getIP(request, auth.options) ?? 'unknown'
        if (!reportLimit(address).allowed) {
          return new Response(null, { status: 204 })
        }
        // A beacon sends its body as text/plain.
        const report = reportSchema.safeParse(
          await request
            .text()
            .then((text) => JSON.parse(text))
            .catch(() => null),
        )
        if (report.success) {
          // One JSON line, like the request log.
          console.error(
            JSON.stringify({
              clientError: report.data,
              userAgent: request.headers.get('user-agent')?.slice(0, 300),
            }),
          )
        }
        return new Response(null, { status: 204 })
      },
    },
  },
})
