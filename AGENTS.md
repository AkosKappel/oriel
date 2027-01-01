# Oriel

A mobile-first, offline-first app for notes, lists and tasks, with live sync and sharing. The workspace rules in `~/projects/AGENTS.md` apply; this file adds what is specific to Oriel.

## Commands

pnpm only (`pnpm-lock.yaml`).

| Command            | What it does                                        |
| ------------------ | --------------------------------------------------- |
| `pnpm dev`         | Dev server on port 3000                             |
| `pnpm check:fix`   | Biome format, lint and import sort                  |
| `pnpm typecheck`   | Regenerates the route tree, then `tsc`              |
| `pnpm test`        | Vitest, `src/**/*.test.{ts,tsx}`                    |
| `pnpm test:e2e`    | Playwright against the built app and the services   |
| `pnpm build`       | Production build into `.output/`                    |
| `pnpm db:generate` | Migration from changes in `src/server/db/schema.ts` |
| `pnpm db:migrate`  | Apply migrations (`docker compose up -d db` first)  |
| `pnpm samples`     | Sample data to import (`src/data/samples.ts`)       |

Run `check`, `typecheck`, `test` and `build` before committing; CI runs the same.

## Architecture

- **Data flow:** UI reads and writes TanStack DB collections. PowerSync keeps the local SQLite database in sync with PostgreSQL. TanStack DB is the reactive client layer, not the sync engine.
- **Local first:** every read comes from the local database and every write lands there first. Never block the UI on the network.
- **Server is authoritative** for shared data and permissions. Never trust local data for access control; enforce it in the server's sync rules and upload handler.
- **Mutations are idempotent:** client-generated UUIDs as primary keys, so a retried upload cannot create duplicates.
- **Generic content model:** content items have a type (note, list, task); list entries are separate rows. Do not design tables around one use case such as shopping.
- **Layers:** route components compose UI; domain logic and persistence live outside components so they can be tested without React.
- **Build in order:** foundation, local data, quick capture, core organization, offline, backend and auth, sync, sharing, polish. Do not add sync or auth code before the phase that needs it.

## Data layer

- `src/data/schema.ts`: the PowerSync table schema plus Zod schemas for rows and inputs. PowerSync views are schemaless, so adding a column needs no client migration. Row schemas read leniently (`.catch` on enums, numbers and dates): one row a collection's schema refuses fails the whole batch it loads, and a newer version of the app may sync values an older one does not know. Strictness belongs in the input schemas and the server.
- `src/data/store.ts`: `createStore(database)` builds the TanStack DB collections and every write operation. Writes validate input, apply optimistically and resolve once stored in SQLite. Writes that span tables use one `createTransaction` with `PowerSyncTransactor`.
- `src/data/client.ts`: the browser database and store. Routes that read it set `ssr: false`; during server rendering PowerSync only opens a placeholder.
- `src/data/capture.ts` and `src/data/organize.ts` hold the pure parsing and sorting rules; keep that logic out of components and cover it with unit tests.
- Deleting an item moves it to the trash (`deleted_at`, Undo with `restoreItem`); archived and trashed items are kept off home by `itemsInView`. After 30 days the server deletes trashed items (`src/server/trash.ts`, hourly from `src/server.ts`); a device does it only without an account, since its copy may be out of date. Permanent deletes return a `Snapshot`, and `restore(snapshot)` undoes them.
- The entries collection is created on first use (`store.entries` is a getter): a PowerSync collection loads its whole table as soon as it exists. Home and search never touch it; they read entries through SQL (`src/data/search.ts`, `src/lib/use-entry-search.ts`): an FTS5 trigram index over entry texts, kept current by triggers on `ps_data__entries` (a BEFORE INSERT trigger too, because synced rows arrive by REPLACE), and one query for counts and previews. Code that runs on every start of home must not call `store.entries` or a store method that loads it.
- Read whole tables with `useRows(store.items)` (`src/lib/use-rows.ts`), not `useLiveQuery` over a bare `from`: a query compiles a second collection per hook. Use `useLiveQuery` with `where` for subsets.
- Tests run the same store against real SQLite through `@powersync/node` (`src/data/store.test.ts`).
- End-to-end tests (`e2e/`, Playwright, desktop and mobile Chrome, axe) run against `pnpm build` with the database and PowerSync up; one worker locally, two in CI. Each test signs up its own `e2e-…@example.com` accounts, sending its own `X-Forwarded-For` to the auth routes only; the teardown deletes them. CI builds the stack from `compose.yaml` with throwaway keys.
- Component tests (`src/components/*.test.tsx`) use Testing Library in jsdom (`// @vitest-environment jsdom` per file). They mock `#/data/client` with `#/test/client` (that store on Node SQLite) and render through `renderPage` from `#/test/dom` (router, toaster, empty tables after each test). Click Undo with `findUndo(message)`; query by role and label, as a user would.
- `@tanstack/react-db` and `@tanstack/powersync-db-collection` are pinned together; both must depend on the same `@tanstack/db` version.

## Server and accounts

- PostgreSQL 19 (`compose.yaml`, port 5437, `wal_level=logical` for PowerSync) with Drizzle; schema in `src/server/db/schema.ts`, migrations in `drizzle/` (generated, committed).
- `src/env.ts` validates server settings on first use; `.env.example` lists them. Server code lives in `src/server` and is only imported by server routes and server functions.
- Better Auth (`src/server/auth.ts`, email and password, passkeys with `@better-auth/passkey`) behind `/api/auth/$`. A passkey's relying party is the host of `BETTER_AUTH_URL`, so passkeys made in development never work in production; adding one needs a session from the last day, and a password reset deletes the user's passkeys (`onPasswordReset`, tested in `src/server/auth.test.ts`). The sign-in page offers passkeys in the email field's autofill and asks again only after a picked passkey failed. `e2e/passkey.spec.ts` uses Chrome's virtual authenticator. Every user has one personal space (`ensurePersonalSpace`, idempotent through the unique `personal_owner_id`).
- Accounts are optional. The client remembers the account in localStorage (`src/lib/account.ts`) so new items get `space_id` and `created_by` offline. At sign-in, `claimLocalData` moves rows without a space into the personal space (also before an upload that still holds such rows, for other open tabs); signing out clears the device (`disconnectAndClear`).
- Server tests (`src/server/*.test.ts`) need the database and are skipped without `DATABASE_URL`; they clean up the users they create.

## Sync

- The PowerSync Service runs in `compose.yaml` (port 8086, config in `powersync/`). It replicates `items`, `entries` and `space_member` through the `powersync` publication (migration `0001`); auth tables are never replicated. Roles and the separate `powersync_storage` database come from `scripts/setup-powersync-db.sh` (idempotent).
- Downloads: `powersync/sync-config.yaml`, edition 3 sync streams, scoped by `space_member`. Timestamps arrive in the same ISO format the client writes (`timestamp_max_precision: milliseconds`).
- Uploads: `src/data/connector.ts` sends the queue to `/api/sync/upload`; `src/server/upload.ts` validates and checks membership per operation in a savepoint. The connector sends batches of about 200 operations made of whole transactions, so a move's DELETE and PUT always arrive together; the server then keeps the rows instead of deleting them. A PUT of an item the server already has changes only its space, never its content (the device's copy may be outdated), and an entry always goes to the space its list is in now. Rejected operations are reported and dropped; 401 and 5xx keep the batch for a retry. A DELETE from the trash carries `from_trash`, so the server can keep an item that was restored elsewhere. Keep the server rules in step with the client's Zod schemas (both import `src/data/schema.ts`).
- Tokens: `/api/sync/token` signs an Ed25519 JWT (`src/server/sync-token.ts`, `sub` = user id, `aud` = `oriel`, 15 minutes). Token and upload requests name the device's account (`x-oriel-user`); a session of another account gets 401 (`deviceSession`), so its data never mixes with the device's. Keys from `scripts/generate-sync-keys.mjs`; PowerSync gets the public key via `PS_` variables. Without the keys, sync is off and the app stays local.
- Claiming re-inserts rows (DELETE plus full PUT) so the server can create them; a PATCH of a row it never received would be skipped.
- Server upload tests (`src/server/upload.test.ts`) cover the permission rules; extend them with every new rule.

## Sharing

- Rules live in `src/server/sharing.ts` (owners invite, rename, change roles, remove; a personal space is never shared; a space always keeps an owner; invites are single use, 7 days, stored as a SHA-256 hash). `src/server/sharing-functions.ts` wraps them as authenticated server functions; errors carry user-facing messages.
- Invites can be emailed (`src/server/email.ts`, Resend over `fetch`; printed to the console without `RESEND_API_KEY`). Signing in does not need a confirmed email (Better Auth sends the confirmation link on sign-up), but emailing an invite does, and emailed invites are capped per user per day.
- `completed_by` on items and entries is set by the upload endpoint to the uploader, never taken from the client.
- The upload endpoint also keeps earlier texts of notes and tasks in `note_version` (server only): one per editing session (the same member within 10 minutes replaces their last one), removed with the item and when it moves to another space, older than 90 days dropped by `listVersions` (`src/server/history.ts`, members only). Server functions that need an account use `signedIn` from `src/server/signed-in.ts`.
- `assigned_to` on tasks must be a member of the item's space (checked on upload); `moveItem` keeps it only when the assignee is a member of the target space too.
- The upload endpoint logs changes in shared spaces to `activity` (server only, never replicated): no content copies (titles and entry text are joined at read time), rows cascade with their item or entry, the same change by the same member within 10 minutes is folded into one row, and `listActivity` drops rows older than 90 days. `describeActivity` (`src/lib/activity.ts`) turns them into the sentences on the space page.
- Spaces and memberships sync to devices (`space`, `space_member` with `member_name` copied at join, so the `user` table never replicates). The client never writes these tables; it calls the server functions and waits for sync.
- `useSpaces()` (`src/lib/spaces.ts`) gives the user's spaces and role offline; `canEdit` drives read-only screens for viewers.
- Moving an item between spaces re-inserts it and its entries (`moveItem`), so the server checks edit rights in both spaces.
- Shared spaces have no owner column: deleting a user does not delete them. Better Auth's `deleteUser.beforeDelete` calls `releaseSpaces`, which deletes spaces where the user is the only member and refuses while the user is the only owner of a space others use.

## Presence

- `/api/presence?item=` is a server-sent event stream of the other members who have a shared item open (`src/server/presence.ts`, in memory, one app process; members only, at most 20 streams per user, a heartbeat every 25 s, `X-Accel-Buffering: no` for nginx). `usePresence` (`src/lib/presence.ts`) shows "Anna is here too" on the item page. The service worker leaves `/api/` alone.

## Notifications

- Notifications are Web Push (`web-push`): a device opts in from Settings (`src/components/notification-settings.tsx`) to reminders of tasks, changes by others, or both, stored with its time zone (`push_subscription`). `src/server.ts` runs two jobs from `src/server/notifications.ts`. `runTimedReminders`, every minute: each open task with a `due_time` when the device's clock reaches it (times after `timed_since`, so a late run sends late and never twice). `runNotifications`, every 5 minutes: from 08:00 in the device's zone it sends that day's open tasks once (`reminded_on`), and what other members added or checked off (from `activity`, at least 2 minutes old, since `changes_since`) as one notification. The pure rules are in `src/server/notification-rules.ts`. A subscription belongs to the device's session (`session_id`, set to null when that session is deleted, wherever it is ended) and gets nothing without one; the device names its new session after signing in, and once a day (`refreshNotificationZone`). Off without `VAPID_*` keys, and the service worker that shows them runs only in production builds.

## Security

- Production pages get a CSP with a per-request nonce (`getRouter` in `src/router.tsx`, header from the root route's `headers`, policy in `src/lib/security-headers.ts`); Nitro route rules add the other headers to every response. Inline scripts must carry the router's nonce: use `ScriptOnce`, never `dangerouslySetInnerHTML`. New external origins need a `connect-src` entry.
- Zod runs jitless in the browser, because the CSP forbids eval.
- Rate limits: Better Auth's (always on, per IP from `X-Forwarded-For`, which nginx sets to the visitor's address alone; IPv6 per /64 network) for auth routes, and the same address (`getIP`) for error reports; `createRateLimit` (`src/server/rate-limit.ts`, in memory, per user) for sync endpoints. Both reset on restart.

## Image

- `Dockerfile`: build stage runs `pnpm install --frozen-lockfile` and `pnpm build`; the runtime stage holds `.output`, `drizzle/`, `scripts/migrate.ts` and its two packages, runs as `node`, and has no npm, pnpm or corepack. Migrations in production: `node scripts/migrate.ts` from the image (drizzle-kit is not in it). CI builds, scans (Trivy) and pushes `main` to GHCR; never build images on the home server except a single check, and never scan there.

## Offline

- `scripts/service-worker.js` is a template; `scripts/service-worker-plugin.ts` fills in the precache list and the public pages and emits `sw.js` with the client build. Offline, a public page comes from the cache as it is and every other page gets the `/app` shell. It must be emitted during the build: Nitro only serves files it knows when it bundles.
- The worker only runs in production builds; test offline with `pnpm build` and `pnpm start`.
- Long text fields save when the page is hidden, not only on unmount.

## Languages

- English, Hungarian and Slovak with Paraglide (`project.inlang`, messages in `messages/{locale}/{app,account,site,server}.json`), as in BudgetMaster. The language comes from the `PARAGLIDE_LOCALE` cookie (set by the choice in Settings), then the browser's languages, then English; URLs carry none. `src/server.ts` runs every request in its language, so server-rendered pages, server function errors and emails match the browser.
- Every user-facing string is a message, called where it is shown (`m.key()`), never kept in a module-level constant: the server renders pages in each request's language. Labels for item types, priorities, statuses and repeats are functions in `src/components/item-labels.ts`.
- Write whole phrases per language: a phrase that depends on the item type selects on it (`type=note`, `type=list`, `type=*`) instead of gluing translated words together, and counts use plural forms (Slovak has one, few and other). Address the reader informally (tegeződés, tykanie), like BudgetMaster.
- Dates and name lists follow the language through `formatLocale()` (`src/lib/locale.ts`: en-IE, hu-HU, sk-SK). Notifications are sent outside any request, so their messages get the device's `locale` explicitly (`push_subscription.locale`).
- `src/paraglide` is generated and not committed: `pnpm i18n` (run by `typecheck` and `test`) or the Vite plugin compiles it.

## Conventions

- Imports from `src` use the `#/` alias (`#/lib/utils`).
- Routes are files in `src/routes`; `src/routeTree.gen.ts` is generated by the dev server and `pnpm build`, never edit it. Commit it as they write it, including the `Register` block that types Start's router and config; run one of them after a route change. The notebook (`/app`) and the item page (`/items/$itemId`) share the `_notebook` layout (filters in its search params, `AppHeader` and list and reading pane side by side from `lg`); settings, account and spaces use `SubPage`. The public pages (`/`, about, FAQ, privacy, terms, accessibility) are server-rendered under the `_site` layout (`SiteShell`); they must not import the local database (`#/data/client`), and neither may anything in the root route or the headers, or every page loads PowerSync. The home page sends a device that has used the notebook (`oriel.used` or a remembered account) straight to `/app` when it opens `/` itself.
- Pages need one `main` landmark and an `h1` (an `sr-only` one where the title is an editable input). Text uses `text-muted-foreground` or stronger; `text-faint` is for placeholders and decoration only.
- Interactive primitives are React Aria Components, wrapped in `src/components/ui` (`Checkbox`, `ChoiceGroup`). Use React Aria (`Button`, `ToggleButton`, `RadioGroup`, ...) for new controls; style their states with Tailwind data variants (`data-selected:`, `data-focus-visible:`, `data-pressed:`).
- Visual direction is "Paper": serif (Newsreader) for content, small sans (Instrument Sans) for controls and metadata, whitespace instead of borders and boxes, the selected option underlined. Titles share one column; checkboxes sit in the left margin (`pl-10` on the content, `-left-[2.375rem]` on the checkbox).
- `cn` is plain clsx, without tailwind-merge (its setup cost start-up time): it adds classes and never overrides them, so pick conflicting classes with a condition (`open ? 'flex' : 'hidden'`).
- Styling is Tailwind v4 with the tokens in `src/styles.css`. The palette is paper and ink (ivory, blue-black, one fountain-pen blue as `primary`); keep every color in the tokens, and the few hex copies (theme-color in `__root.tsx` and `lib/theme.ts`, the manifest, the email templates) in step with them. Dark mode follows the system unless Settings picks a theme.
- The logo is `src/components/logo.tsx` (`currentColor`) and `public/favicon.svg`, the same paths. The PNG icons are rendered from SVG with Inkscape at 192, 512, 180 (full-bleed square for iOS) and a maskable 512 with the mark at 62% inside the safe zone.
- Check the official docs for the installed version of TanStack Start, TanStack DB and PowerSync before using an API; they change quickly.
