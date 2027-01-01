import {
  createFileRoute,
  Link,
  Outlet,
  useNavigate,
  useParams,
} from '@tanstack/react-router'
import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { AccountLink } from '#/components/account-link'
import { AppHeader } from '#/components/app-header'
import { CaptureBar } from '#/components/capture-bar'
import { ItemList } from '#/components/item-list'
import { SearchField } from '#/components/search-field'
import {
  LabelFilter,
  SpaceFilter,
  TaskFilter,
  TypeFilter,
} from '#/components/type-filter'
import { database, store } from '#/data/client'
import { itemTypes, taskStatuses } from '#/data/kinds'
import { labelLength, labelsInUse } from '#/data/labels'
import { announce, describeMemberChanges } from '#/data/member-changes'
import {
  type DueFilter,
  dueFilters,
  itemsInView,
  trashDays,
  type View,
  views,
} from '#/data/organize'
import type { Item, ItemType, TaskStatus } from '#/data/schema'
import { currentAccount, useAccount } from '#/lib/account'
import { formatDay, greeting } from '#/lib/dates'
import { refreshNotificationZone } from '#/lib/notification-zone'
import { useOnline } from '#/lib/online'
import { reportError } from '#/lib/report-error'
import { flag, oneOf, text, uuid } from '#/lib/search-params'
import { canEdit, type SpaceView, useSpaces } from '#/lib/spaces'
import { describeSync, useSyncStatus } from '#/lib/sync-status'
import { useRows } from '#/lib/use-rows'
import { cn } from '#/lib/utils'
import { m } from '#/paraglide/messages.js'

const statuses = taskStatuses.map(({ value }) => value)

type NotebookSearch = {
  type?: ItemType
  status?: TaskStatus
  due?: DueFilter
  mine?: boolean
  space?: string
  q?: string
  label?: string
  view?: View
}

export const Route = createFileRoute('/_notebook')({
  // Data lives in the browser's SQLite database, so there is nothing to render on the server.
  ssr: false,
  validateSearch: (search: Record<string, unknown>): NotebookSearch => ({
    type: oneOf(itemTypes, search.type),
    status: oneOf(statuses, search.status),
    due: oneOf(dueFilters, search.due),
    mine: flag(search.mine),
    space: uuid(search.space),
    q: text(search.q, 200),
    label: text(search.label, labelLength),
    view: oneOf(views, search.view),
  }),
  component: Notebook,
})

/**
 * Home and the item page share one frame. On a phone they are separate screens; on a wide screen
 * the list stays on the left and the open item reads beside it.
 */
function Notebook() {
  const storageFailed = useStorageFailed()
  const {
    type,
    status,
    due,
    mine,
    space: spaceId,
    q,
    label,
    view,
  } = Route.useSearch()
  const openItemId = useParams({ strict: false }).itemId
  const itemOpen = openItemId !== undefined
  useEscapeToClose(openItemId)
  useNextAndPreviousKeys()
  usePurgeOldTrash()
  useRememberDevice()
  useEffect(() => void refreshNotificationZone(), [])
  const { spaces, byId } = useSpaces()
  const sync = describeSync(useSyncStatus(), useOnline())
  const space = spaceId ? byId.get(spaceId) : undefined
  const now = new Date()
  // One main landmark: the list on its own, the item when one is open. Roles switch instead of
  // tags, so opening an item does not remount the list and drop focus from the clicked row.
  const listRole = itemOpen ? 'region' : 'main'
  const itemRole = itemOpen ? 'main' : undefined

  if (storageFailed) return <StorageProblem />

  return (
    <div className="flex min-h-dvh flex-col print:block">
      <AppHeader search sync={sync} />
      {/* On a wide screen the list and the item each scroll on their own below the header. */}
      <div className="mx-auto w-full max-w-xl flex-1 px-4 lg:grid lg:h-[calc(100dvh-3.5rem)] lg:min-h-0 lg:max-w-screen-2xl lg:flex-none lg:grid-cols-[minmax(20rem,28rem)_minmax(0,1fr)] lg:px-8 print:block print:h-auto">
        <AppBadge />
        <MemberAnnouncer spaces={byId} />
        <CommandPaletteOnShortcut />
        <div
          className={cn(
            'min-h-dvh flex-col pt-[max(1rem,env(safe-area-inset-top))] lg:h-full lg:min-h-0 lg:overflow-y-auto lg:border-r lg:border-rule lg:pt-0 lg:pr-6',
            // A printed item leaves the list off the page.
            itemOpen ? 'hidden lg:flex print:hidden' : 'flex',
          )}
        >
          {/* The left margin holds task checkboxes, so every title starts on the same line. Not a
            `header`: the app header is the page's one banner. */}
          <div className="flex flex-col gap-1 pt-6 pb-4 pl-10">
            <div className="flex items-center justify-between">
              <p className="text-sm text-muted-foreground">{formatDay(now)}</p>
              {/* On a wide screen these are in the app header. */}
              <div className="flex gap-4 lg:hidden">
                <Link
                  to="/settings"
                  className="rounded-sm py-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2"
                >
                  {m.nav_settings()}
                </Link>
                <AccountLink sync={sync} />
              </div>
            </div>
            <h1 className="font-serif text-4xl tracking-tight">
              {greeting(now)}
            </h1>
            {spaces.length > 1 && (
              <SpaceFilter spaces={spaces} active={spaceId} />
            )}
            <TypeFilter active={type} />
            {type === 'task' && (
              <TaskFilter
                status={status}
                due={due}
                mine={mine}
                showMine={spaces.some((space) => !space.personal)}
              />
            )}
            <Labels active={label} />
            <SearchField query={q} />
          </div>
          {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is always region or main, both take a label */}
          <div
            role={listRole}
            aria-label={itemOpen ? m.nav_everything() : undefined}
            className="flex flex-1 flex-col pb-6 pl-10"
          >
            <ItemList
              store={store}
              type={type}
              status={status}
              due={due}
              mine={mine}
              spaceId={spaceId}
              query={q}
              label={label}
              view={view}
              spaces={byId}
            />
            {!view && (
              <nav
                aria-label={m.view_put_away()}
                className="mt-auto flex gap-x-4 pt-10 text-sm"
              >
                <Link
                  to="/app"
                  search={(previous) => ({ ...previous, view: 'snoozed' })}
                  className="rounded-sm py-2 text-muted-foreground hover:text-foreground focus-visible:outline-2"
                >
                  {m.view_snoozed()}
                </Link>
                <Link
                  to="/app"
                  search={(previous) => ({ ...previous, view: 'archive' })}
                  className="rounded-sm py-2 text-muted-foreground hover:text-foreground focus-visible:outline-2"
                >
                  {m.view_archive()}
                </Link>
                <Link
                  to="/app"
                  search={(previous) => ({ ...previous, view: 'trash' })}
                  className="rounded-sm py-2 text-muted-foreground hover:text-foreground focus-visible:outline-2"
                >
                  {m.view_trash()}
                </Link>
              </nav>
            )}
          </div>
          {view ? null : spaceId && !space ? (
            // A space created or joined a moment ago reaches the device through sync. Capturing
            // before then would file the item in the personal space instead.
            <p
              role="status"
              className="pb-[max(1rem,env(safe-area-inset-bottom))] pl-10 text-sm text-muted-foreground"
            >
              {m.space_not_here_yet()}
            </p>
          ) : space && !canEdit(space.role) ? (
            <p className="pb-[max(1rem,env(safe-area-inset-bottom))] pl-10 text-sm text-muted-foreground">
              {m.space_view_only({ space: space.name })}
            </p>
          ) : (
            <CaptureBar
              store={store}
              preferredType={type}
              spaceId={space?.id}
            />
          )}
        </div>
        <div
          role={itemRole}
          className={cn(
            'min-h-dvh flex-col pt-[max(0.5rem,env(safe-area-inset-top))] lg:h-full lg:min-h-0 lg:overflow-y-auto lg:pt-6 lg:pl-12 print:h-auto print:overflow-visible print:pl-0',
            itemOpen ? 'flex' : 'hidden lg:flex',
          )}
        >
          {/* A comfortable reading width, however wide the screen. */}
          <div className="flex w-full max-w-3xl flex-1 flex-col">
            <Outlet />
          </div>
        </div>
      </div>
    </div>
  )
}

// Loaded on the first Ctrl+K, so home does not carry it (the menu and autocomplete code).
const CommandPalette = lazy(() =>
  import('#/components/command-palette').then((module) => ({
    default: module.CommandPalette,
  })),
)

/** Ctrl+K (⌘K), or the header's search button, opens the command palette, also from a text field. */
function CommandPaletteOnShortcut() {
  const [isOpen, setOpen] = useState(false)
  const [wanted, setWanted] = useState(false)
  useEffect(() => {
    function open() {
      setWanted(true)
      setOpen(true)
    }
    function openOnShortcut(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== 'k') return
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey)
        return
      event.preventDefault()
      open()
    }
    // The header's search button sends this (`openCommandPalette`).
    window.addEventListener('oriel:command-palette', open)
    window.addEventListener('keydown', openOnShortcut)
    return () => {
      window.removeEventListener('oriel:command-palette', open)
      window.removeEventListener('keydown', openOnShortcut)
    }
  }, [])
  if (!wanted) return null
  return (
    <Suspense fallback={null}>
      <CommandPalette store={store} isOpen={isOpen} onOpenChange={setOpen} />
    </Suspense>
  )
}

/**
 * j and k open the next and previous item in the list, like in mail apps, and move the focus
 * there. Only rows on screen count: not the folded completed tasks, and nothing on a phone
 * while an item covers the list. Text fields and dialogs keep the letters.
 */
function useNextAndPreviousKeys() {
  useEffect(() => {
    function move(event: KeyboardEvent) {
      if (event.key !== 'j' && event.key !== 'k') return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target as HTMLElement
      // Dialogs keep them too: the command palette's search re-sends keys to its list.
      if (
        target.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"]',
        )
      )
        return
      const links = [
        ...document.querySelectorAll<HTMLAnchorElement>('[data-item-link]'),
      ].filter((link) => link.checkVisibility())
      if (links.length === 0) return
      const focused = links.indexOf(document.activeElement as HTMLAnchorElement)
      const current =
        focused !== -1
          ? focused
          : links.findIndex((link) => link.dataset.status === 'active')
      const step = event.key === 'j' ? 1 : -1
      const next =
        current === -1
          ? 0
          : Math.min(links.length - 1, Math.max(0, current + step))
      event.preventDefault()
      links[next].focus()
      links[next].click()
    }
    document.addEventListener('keydown', move)
    return () => document.removeEventListener('keydown', move)
  }, [])
}

/**
 * Escape closes the open item and puts focus back on its row in the list. Text fields keep Escape
 * for themselves (it reverts an edit), and so do dialogs, which stop the event first.
 */
function useEscapeToClose(itemId: string | undefined) {
  const navigate = useNavigate()
  useEffect(() => {
    if (!itemId) return
    async function close(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      const target = event.target as HTMLElement
      if (target.closest('input, textarea, [contenteditable="true"]')) return
      await navigate({ to: '/app', search: true })
      requestAnimationFrame(() =>
        document
          .querySelector<HTMLElement>(`a[href^="/items/${itemId}"]`)
          ?.focus(),
      )
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [itemId, navigate])
}

/**
 * Tells screen reader users what other members of shared spaces just added or finished, which
 * sighted users notice as the list changes. Nothing is said on load or about the user's own changes.
 */
function MemberAnnouncer({ spaces }: { spaces: Map<string, SpaceView> }) {
  const account = useAccount()
  const { data: items, isLoading } = useRows(store.items)
  const previous = useRef<Map<string, Item> | null>(null)
  const latestSpaces = useRef(spaces)
  latestSpaces.current = spaces
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (isLoading) return
    const before = previous.current
    previous.current = new Map(items.map((item) => [item.id, item]))
    if (!before || !account) return
    const messages = describeMemberChanges(
      before,
      items,
      account.userId,
      (item, userId) =>
        latestSpaces.current
          .get(item.space_id ?? '')
          ?.members.find((member) => member.user_id === userId)?.member_name,
    )
    if (messages.length > 0) setMessage(announce(messages))
  }, [items, isLoading, account])

  return (
    <p role="status" className="sr-only">
      {message}
    </p>
  )
}

function Labels({ active }: { active?: string }) {
  const { data: items } = useRows(store.items)
  const labels = labelsInUse(itemsInView(items).map((item) => item.labels))
  // A link to a label nobody uses any more still shows what it filters by.
  if (labels.length === 0 && !active) return null
  return <LabelFilter labels={labels} active={active} />
}

/** Open tasks as a number on the installed app's icon (Badging API, where supported). */
function AppBadge() {
  const { data: items } = useRows(store.items)
  const open = itemsInView(items).filter(
    (item) => item.type === 'task' && !item.completed_at,
  ).length
  useEffect(() => {
    if (!('setAppBadge' in navigator)) return
    const update =
      open > 0 ? navigator.setAppBadge(open) : navigator.clearAppBadge()
    update.catch(() => {
      // Not an installed app, or the user turned badges off: nothing to show.
    })
  }, [open])
  return null
}

/** The home page sends a device that has opened the notebook straight back to it. */
function useRememberDevice() {
  useEffect(() => {
    try {
      localStorage.setItem('oriel.used', '1')
    } catch {
      // Without storage the home page simply shows itself.
    }
  }, [])
}

/**
 * Deletes what has been in the trash for longer than it promises to keep it, once per visit.
 * With an account the server does it (`purgeOldTrash`): this device may not know yet that
 * something was restored on another one.
 */
function usePurgeOldTrash() {
  useEffect(() => {
    if (currentAccount()) return
    const cutoff = new Date(Date.now() - trashDays * 86_400_000).toISOString()
    store.deleteTrashedBefore(cutoff).catch((error: unknown) => {
      reportError('Could not empty old trash', error)
    })
  }, [])
}

/** True when the browser refuses the local database, which otherwise shows as an empty page. */
function useStorageFailed() {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    database.init().catch((error: unknown) => {
      reportError('Could not open the local database', error)
      setFailed(true)
    })
  }, [])
  return failed
}

function StorageProblem() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-3 px-4 pb-24 pl-14">
      <h1 className="font-serif text-3xl italic">{m.storage_title()}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">
        {m.storage_text()}{' '}
        <a href="/app" className="text-foreground underline underline-offset-4">
          {m.storage_reload()}
        </a>
        .
      </p>
    </main>
  )
}
