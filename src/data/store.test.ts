import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PowerSyncDatabase } from '@powersync/node'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appSchema } from './schema'
import { createStore, type Store } from './store'

let directory: string
let database: InstanceType<typeof PowerSyncDatabase>
let store: Store

function openDatabase() {
  return new PowerSyncDatabase({
    schema: appSchema,
    database: { dbFilename: 'test.sqlite', dbLocation: directory },
  })
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'oriel-'))
  database = openDatabase()
  await database.init()
  store = createStore(database)
  await Promise.all([store.items.preload(), store.entries.preload()])
})

afterEach(async () => {
  await database.close()
  rmSync(directory, { recursive: true, force: true })
})

const countRows = async (table: 'items' | 'entries') =>
  (await database.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)).n

describe('items', () => {
  it('stores a new item with trimmed text', async () => {
    const id = await store.createItem({
      type: 'task',
      title: '  Call the vet ',
    })

    const row = await database.get('SELECT * FROM items WHERE id = ?', [id])
    expect(row).toMatchObject({
      type: 'task',
      title: 'Call the vet',
      body: '',
      completed_at: null,
    })
    expect(store.items.get(id)?.title).toBe('Call the vet')
  })

  it('reports a write as pending until SQLite has stored it', async () => {
    const id = await store.createItem({ type: 'task', title: 'Call the vet' })
    expect(store.hasPendingWrites()).toBe(false)

    const pinning = store.setItemPinned(id, true)
    expect(store.hasPendingWrites()).toBe(true)
    await pinning
    expect(store.hasPendingWrites()).toBe(false)
  })

  it('rejects an empty title or an unknown type without writing', async () => {
    await expect(
      store.createItem({ type: 'note', title: '   ' }),
    ).rejects.toThrow()
    await expect(
      // @ts-expect-error an invalid type is the point of this test
      store.createItem({ type: 'event', title: 'Party' }),
    ).rejects.toThrow()
    expect(await countRows('items')).toBe(0)
  })

  it('updates text and completion and bumps updated_at', async () => {
    const id = await store.createItem({ type: 'task', title: 'Draft' })
    const created = store.items.get(id)?.updated_at

    await new Promise((resolve) => setTimeout(resolve, 5))
    await store.updateItem(id, { title: 'Final', body: 'Details' })
    await store.setItemCompleted(id, true)

    const item = store.items.get(id)
    expect(item).toMatchObject({ title: 'Final', body: 'Details' })
    expect(item?.completed_at).not.toBeNull()
    expect(item?.updated_at).not.toBe(created)

    await store.setItemCompleted(id, false)
    expect(store.items.get(id)?.completed_at).toBeNull()
  })

  it('deletes an item together with its entries only', async () => {
    const list = await store.createItem({ type: 'list', title: 'Groceries' })
    const other = await store.createItem({ type: 'list', title: 'Hardware' })
    await store.addEntry(list, 'Milk')
    await store.addEntry(list, 'Bread')
    const kept = await store.addEntry(other, 'Screws')

    await store.deleteItem(list)

    expect(await countRows('items')).toBe(1)
    expect(store.entries.toArray.map((entry) => entry.id)).toEqual([kept])
    expect(await countRows('entries')).toBe(1)
  })
})

describe('organizing items', () => {
  it('pins and unpins an item', async () => {
    const id = await store.createItem({ type: 'note', title: 'Gate code' })
    expect(store.items.get(id)?.pinned_at).toBeNull()

    await store.setItemPinned(id, true)
    expect(store.items.get(id)?.pinned_at).not.toBeNull()

    await store.setItemPinned(id, false)
    expect(store.items.get(id)?.pinned_at).toBeNull()
  })

  it('sets a priority and rejects values outside the scale', async () => {
    const id = await store.createItem({ type: 'task', title: 'Pay rent' })
    expect(store.items.get(id)?.priority).toBe(0)

    await store.setItemPriority(id, 3)
    expect(await database.get('SELECT priority FROM items')).toEqual({
      priority: 3,
    })

    // @ts-expect-error an out-of-range priority is the point of this test
    await expect(store.setItemPriority(id, 5)).rejects.toThrow()
  })

  it('stores labels cleaned and without duplicates, and none as null', async () => {
    const id = await store.createItem({ type: 'note', title: 'Garden' })
    expect(store.items.get(id)?.labels).toBeNull()

    await store.setItemLabels(id, ['#Home ', 'home', 'Spring  plans'])
    expect(await database.get('SELECT labels FROM items')).toEqual({
      labels: '["Home","Spring plans"]',
    })

    await store.setItemLabels(id, [])
    expect(await database.get('SELECT labels FROM items')).toEqual({
      labels: null,
    })
  })

  it('duplicates a list with its entries in order, all unchecked', async () => {
    const id = await store.createItem({
      type: 'list',
      title: 'Packing',
      entries: ['Passport', 'Charger', 'Socks'],
    })
    const [passport] = store.entries.toArray.filter(
      (entry) => entry.text === 'Passport',
    )
    await store.setEntryCompleted(passport.id, true)

    const copyId = await store.duplicateItem(id, (title) => `${title} (copy)`)

    expect(store.items.get(copyId)).toMatchObject({
      type: 'list',
      title: 'Packing (copy)',
    })
    const copied = store.entries.toArray
      .filter((entry) => entry.item_id === copyId)
      .sort((a, b) => a.position - b.position)
    expect(copied.map((entry) => [entry.text, entry.completed_at])).toEqual([
      ['Passport', null],
      ['Charger', null],
      ['Socks', null],
    ])
  })

  it('duplicates a list longer than a new list may start with', async () => {
    const id = await store.createItem({ type: 'list', title: 'Long' })
    const texts = Array.from({ length: 501 }, (_, i) => `Entry ${i}`)
    await store.addEntries(id, texts)

    const copyId = await store.duplicateItem(id, (title) => title)

    const copied = await database.getAll<{ text: string }>(
      'SELECT text FROM entries WHERE item_id = ? ORDER BY position',
      [copyId],
    )
    expect(copied.map((entry) => entry.text)).toEqual(texts)
  })

  it('sets and clears a due day, rejecting anything but a calendar day', async () => {
    const id = await store.createItem({ type: 'task', title: 'Pay rent' })
    expect(store.items.get(id)?.due_on).toBeNull()

    await store.setItemDue(id, '2026-11-01')
    expect(await database.get('SELECT due_on FROM items')).toEqual({
      due_on: '2026-11-01',
    })
    await store.setItemDue(id, null)
    expect(store.items.get(id)?.due_on).toBeNull()

    await expect(store.setItemDue(id, '2026-11-01T10:00:00Z')).rejects.toThrow()
  })

  it('keeps a due time with its day and clears both together', async () => {
    const id = await store.createItem(
      { type: 'task', title: 'Call the dentist' },
      { dueOn: '2026-11-01', dueTime: '18:00' },
    )
    const due = () =>
      database.get('SELECT due_on, due_time FROM items WHERE id = ?', [id])
    expect(await due()).toEqual({ due_on: '2026-11-01', due_time: '18:00' })

    await store.setItemDueTime(id, '09:30')
    await store.setItemDue(id, '2026-11-02')
    expect(await due()).toEqual({ due_on: '2026-11-02', due_time: '09:30' })

    await store.setItemDue(id, null)
    expect(await due()).toEqual({ due_on: null, due_time: null })
    for (const time of ['24:00', '9:30', '18:00:00'])
      await expect(store.setItemDueTime(id, time)).rejects.toThrow()
  })

  it('moves a repeating task on instead of finishing it', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-30T10:00:00') })
    try {
      const id = await store.createItem({ type: 'task', title: 'Water plants' })
      await store.setItemDue(id, '2026-10-30')
      await store.setItemRepeat(id, 'weekly')

      expect(await store.setItemCompleted(id, true)).toBe('2026-11-06')
      expect(
        await database.get('SELECT due_on, repeat, completed_at FROM items'),
      ).toEqual({ due_on: '2026-11-06', repeat: 'weekly', completed_at: null })

      await store.setItemRepeat(id, null)
      expect(await store.setItemCompleted(id, true)).toBeUndefined()
      expect(store.items.get(id)?.completed_at).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('sets a task status and back to to do, rejecting unknown states', async () => {
    const id = await store.createItem({ type: 'task', title: 'Renew passport' })
    expect(store.items.get(id)?.status).toBeNull()

    await store.setItemStatus(id, 'waiting')
    expect(await database.get('SELECT status FROM items')).toEqual({
      status: 'waiting',
    })
    await store.setItemStatus(id, null)
    expect(store.items.get(id)?.status).toBeNull()

    // @ts-expect-error an unknown status is the point of this test
    await expect(store.setItemStatus(id, 'done')).rejects.toThrow()
  })

  it('reads rows without a priority as no priority', async () => {
    await database.execute(
      `INSERT INTO items (id, type, title, body, created_at, updated_at)
       VALUES ('legacy', 'task', 'Old', '', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
    )
    await vi.waitFor(() => expect(store.items.get('legacy')?.priority).toBe(0))
  })
})

// A newer version of the app may sync values this one does not know yet (A-08). Rows stay
// visible with a safe reading of those values; edits write only the changed columns, so the
// newer values survive on the server until someone changes that field.
describe('rows from a newer version', () => {
  it('shows unknown types, statuses, priorities and due days safely, without losing other rows', async () => {
    await database.execute(
      `INSERT INTO items (id, type, title, body, status, priority, due_on, created_at, updated_at)
       VALUES ('blocked', 'task', 'Blocked', '', 'blocked', 9, 'next week', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'),
              ('board', 'board', 'A board', '', NULL, 0, NULL, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z'),
              ('fine', 'note', 'Fine', '', NULL, 0, NULL, '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z')`,
    )

    await vi.waitFor(() => expect(store.items.has('fine')).toBe(true))
    expect(store.items.get('blocked')).toMatchObject({
      status: null,
      priority: 0,
      due_on: null,
    })
    // One refused row used to fail the whole batch, hiding "Fine" as well.
    expect(store.items.get('board')?.type).toBe('note')

    await store.updateItem('blocked', { title: 'Still blocked' })
    expect(
      await database.get('SELECT status, priority FROM items WHERE id = ?', [
        'blocked',
      ]),
    ).toEqual({ status: 'blocked', priority: 9 })
  })

  it('keeps a membership with an unknown role, as a viewer', async () => {
    await database.execute(
      `INSERT INTO space_member (id, space_id, user_id, role, member_name)
       VALUES ('m', 'shared', 'user-1', 'commenter', 'Me')`,
    )
    await vi.waitFor(() => expect(store.members.get('m')?.role).toBe('viewer'))
  })
})

describe('undo', () => {
  it('restores a deleted list with its entries and ids', async () => {
    const id = await store.createItem({
      type: 'list',
      title: 'Groceries',
      entries: ['Milk', 'Eggs'],
    })
    const entryIds = store.entries.toArray.map((entry) => entry.id).sort()

    const snapshot = await store.deleteItem(id)
    expect(await countRows('items')).toBe(0)

    await store.restore(snapshot)
    expect(store.items.get(id)?.title).toBe('Groceries')
    expect(store.entries.toArray.map((entry) => entry.id).sort()).toEqual(
      entryIds,
    )
    expect(await countRows('entries')).toBe(2)
  })

  it('clears only the checked entries of one list and can bring them back', async () => {
    const list = await store.createItem({
      type: 'list',
      title: 'Groceries',
      entries: ['Milk', 'Eggs'],
    })
    const other = await store.createItem({
      type: 'list',
      title: 'Hardware',
      entries: ['Screws'],
    })
    const [milk] = store.entries.toArray.filter(
      (entry) => entry.text === 'Milk',
    )
    const [screws] = store.entries.toArray.filter(
      (entry) => entry.item_id === other,
    )
    await store.setEntryCompleted(milk.id, true)
    await store.setEntryCompleted(screws.id, true)

    const snapshot = await store.clearCompletedEntries(list)
    expect(snapshot.entries.map((entry) => entry.text)).toEqual(['Milk'])
    expect(await countRows('entries')).toBe(2)

    await store.restore(snapshot)
    expect(store.entries.get(milk.id)?.completed_at).not.toBeNull()
  })

  it('unchecks every entry of one list and can check them again', async () => {
    const list = await store.createItem({
      type: 'list',
      title: 'Groceries',
      entries: ['Milk', 'Eggs'],
    })
    const other = await store.createItem({
      type: 'list',
      title: 'Hardware',
      entries: ['Screws'],
    })
    for (const entry of store.entries.toArray) {
      await store.setEntryCompleted(entry.id, true)
    }
    const checkedAt = (id: string) => store.entries.get(id)?.completed_at

    const previous = await store.uncheckAllEntries(list)
    expect(previous).toHaveLength(2)
    const rows = await database.getAll<{ item_id: string; done: number }>(
      'SELECT item_id, completed_at IS NOT NULL AS done FROM entries',
    )
    expect(rows.filter((row) => row.done).map((row) => row.item_id)).toEqual([
      other,
    ])

    await store.restoreChecks(previous)
    for (const entry of previous) {
      expect(checkedAt(entry.id)).toBe(entry.completed_at)
    }
  })
})

describe('ownership', () => {
  const owner = { userId: 'user-1', spaceId: 'space-1' }

  it('keeps items on the device only, with no space, until there is an owner', async () => {
    const id = await store.createItem({
      type: 'list',
      title: 'Groceries',
      entries: ['Milk'],
    })
    expect(store.items.get(id)).toMatchObject({
      space_id: null,
      created_by: null,
    })
    expect(store.entries.toArray[0].space_id).toBeNull()
  })

  it("puts new items and their entries in the owner's space", async () => {
    store.setOwner(owner)
    const id = await store.createItem({
      type: 'list',
      title: 'Groceries',
      entries: ['Milk'],
    })
    await store.addEntry(id, 'Eggs')

    expect(store.items.get(id)).toMatchObject({
      space_id: 'space-1',
      created_by: 'user-1',
    })
    expect(store.entries.toArray.map((entry) => entry.space_id)).toEqual([
      'space-1',
      'space-1',
    ])
  })

  it('claims everything made without an account, entries included', async () => {
    const list = await store.createItem({
      type: 'list',
      title: 'Groceries',
      entries: ['Milk', 'Eggs'],
    })
    const note = await store.createItem({ type: 'note', title: 'Gate code' })

    expect(await store.claimLocalData(owner)).toBe(2)

    const rows = await database.getAll<{ id: string; space_id: string }>(
      'SELECT id, space_id, created_by FROM items ORDER BY title',
    )
    expect(rows).toEqual([
      { id: note, space_id: 'space-1', created_by: 'user-1' },
      { id: list, space_id: 'space-1', created_by: 'user-1' },
    ])
    expect(
      await database.getAll('SELECT DISTINCT space_id FROM entries'),
    ).toEqual([{ space_id: 'space-1' }])
  })

  it('leaves rows that already belong to a space alone, so claiming twice is harmless', async () => {
    store.setOwner({ userId: 'user-2', spaceId: 'shared' })
    const shared = await store.createItem({ type: 'note', title: 'Shared' })
    store.setOwner(null)
    await store.createItem({ type: 'note', title: 'Local' })

    expect(await store.claimLocalData(owner)).toBe(1)
    expect(await store.claimLocalData(owner)).toBe(0)
    expect(store.items.get(shared)?.space_id).toBe('shared')
  })

  it('queues the claim as full rows, so the server can create them', async () => {
    const id = await store.createItem({ type: 'note', title: 'Idea' })
    await store.claimLocalData(owner)

    const batch = await database.getCrudBatch(10)
    const claimOps = batch?.crud.slice(-2)
    expect(claimOps?.map((entry) => [entry.op, entry.id])).toEqual([
      ['DELETE', id],
      ['PUT', id],
    ])
    expect(claimOps?.[1].opData).toMatchObject({
      space_id: 'space-1',
      created_by: 'user-1',
      title: 'Idea',
      type: 'note',
    })
  })
})

describe('spaces', () => {
  const owner = { userId: 'user-1', spaceId: 'personal' }

  it('captures into a chosen space instead of the personal one', async () => {
    store.setOwner(owner)
    const id = await store.createItem(
      { type: 'list', title: 'Party', entries: ['Cake'] },
      { spaceId: 'family' },
    )
    expect(store.items.get(id)?.space_id).toBe('family')
    expect(store.entries.toArray[0].space_id).toBe('family')
  })

  it('uploads what was made without an account into the space of the one signed in since', async () => {
    const { SyncConnector } = await import('./connector')
    const id = await store.createItem({
      type: 'list',
      title: 'Made in a tab that missed the sign-in',
      entries: ['Milk'],
    })
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ rejected: [] }),
    )
    vi.stubGlobal('fetch', fetch)
    const connector = new SyncConnector(
      {
        onUnclaimed: () => store.claimLocalData(owner),
        onRejected: () => {},
        onSignedOut: () => {},
      },
      () => 'user-1',
    )
    try {
      await connector.uploadData(database)
      // Still queued, so sync does not replace the local rows yet.
      expect(await database.getCrudBatch()).not.toBeNull()
      await connector.uploadData(database)
    } finally {
      vi.unstubAllGlobals()
    }

    const { operations } = JSON.parse(String(fetch.mock.calls[1][1].body))
    const sent = operations.filter(({ op }: { op: string }) => op === 'PUT')
    expect(sent).toMatchObject([
      { table: 'items', id, data: { space_id: 'personal' } },
      { table: 'entries', data: { space_id: 'personal', text: 'Milk' } },
    ])
    expect(await database.getCrudBatch()).toBeNull()
  })

  it('uploads a whole move in one batch, however many entries the list has', async () => {
    const { SyncConnector } = await import('./connector')
    store.setOwner(owner)
    const entries = Array.from({ length: 150 }, (_, index) => `Entry ${index}`)
    const id = await store.createItem({ type: 'list', title: 'Big', entries })
    await store.moveItem(id, 'family')

    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ rejected: [] }),
    )
    vi.stubGlobal('fetch', fetch)
    const connector = new SyncConnector(
      {
        onUnclaimed: async () => {},
        onRejected: () => {},
        onSignedOut: () => {},
      },
      () => 'user-1',
    )
    try {
      await connector.uploadData(database)
    } finally {
      vi.unstubAllGlobals()
    }

    const { operations } = JSON.parse(String(fetch.mock.calls[0][1].body))
    // The create, then the move's DELETE and PUT of the list and of every entry.
    expect(operations).toHaveLength(1 + entries.length + 2 + 2 * entries.length)
    expect(await database.getCrudBatch()).toBeNull()
  })

  it('moves an item with its entries, uploaded as a delete and a full create', async () => {
    store.setOwner(owner)
    const id = await store.createItem({
      type: 'list',
      title: 'Groceries',
      entries: ['Milk', 'Eggs'],
    })
    const queuedBefore = (await database.getCrudBatch(100))?.crud.length ?? 0

    await store.moveItem(id, 'family')

    expect(
      await database.getAll('SELECT DISTINCT space_id FROM items'),
    ).toEqual([{ space_id: 'family' }])
    expect(
      await database.getAll('SELECT DISTINCT space_id FROM entries'),
    ).toEqual([{ space_id: 'family' }])
    const moveOps = (await database.getCrudBatch(100))?.crud.slice(queuedBefore)
    expect(moveOps?.map((entry) => `${entry.table} ${entry.op}`)).toEqual([
      'items DELETE',
      'items PUT',
      'entries DELETE',
      'entries PUT',
      'entries DELETE',
      'entries PUT',
    ])
  })
})

describe('assigning tasks', () => {
  it('keeps an assignee through a move only if they are in the new space', async () => {
    await database.execute(
      `INSERT INTO space_member (id, space_id, user_id, role, member_name)
       VALUES ('a', 'family', 'anna', 'editor', 'Anna'), ('b', 'work', 'ben', 'editor', 'Ben'),
              ('c', 'work', 'anna', 'editor', 'Anna')`,
    )
    const id = await store.createItem(
      { type: 'task', title: 'Book the hall' },
      { spaceId: 'family' },
    )
    await store.setItemAssignee(id, 'anna')
    expect(await database.get('SELECT assigned_to FROM items')).toEqual({
      assigned_to: 'anna',
    })

    const stored = () => database.get('SELECT space_id, assigned_to FROM items')
    await store.moveItem(id, 'work')
    expect(await stored()).toEqual({ space_id: 'work', assigned_to: 'anna' })

    await vi.waitFor(() => expect(store.items.get(id)?.space_id).toBe('work'))
    await store.setItemAssignee(id, 'ben')
    await store.moveItem(id, 'family')
    expect(await stored()).toEqual({ space_id: 'family', assigned_to: null })
  })
})

describe('converting between notes and lists', () => {
  it('turns note lines into entries, checked where marked, and back', async () => {
    const id = await store.createItem({
      type: 'note',
      title: 'Packing',
      body: '- [x] tent\n\n- [ ] stove\n* torch',
    })

    const asNote = await store.convertItem(id, 'list')
    expect(store.items.get(id)).toMatchObject({ type: 'list', body: '' })
    const rows = await database.getAll<{ text: string; done: number }>(
      'SELECT text, completed_at IS NOT NULL AS done FROM entries ORDER BY position',
    )
    expect(rows).toEqual([
      { text: 'tent', done: 1 },
      { text: 'stove', done: 0 },
      { text: 'torch', done: 0 },
    ])

    await store.undoConversion(asNote)
    expect(store.items.get(id)).toMatchObject({
      type: 'note',
      body: '- [x] tent\n\n- [ ] stove\n* torch',
    })
    expect(await countRows('entries')).toBe(0)
  })

  it('writes a list into a note as checkbox lines, and Undo brings the entries back', async () => {
    const id = await store.createItem({
      type: 'list',
      title: 'Groceries',
      entries: ['milk', 'eggs'],
    })
    const [milk] = store.entries.toArray.filter((e) => e.text === 'milk')
    await store.setEntryCompleted(milk.id, true)
    const ids = store.entries.toArray.map((entry) => entry.id).sort()

    const asList = await store.convertItem(id, 'note')
    expect(store.items.get(id)).toMatchObject({
      type: 'note',
      body: '- [ ] eggs\n- [x] milk',
    })
    expect(await countRows('entries')).toBe(0)

    await store.undoConversion(asList)
    expect(store.items.get(id)).toMatchObject({ type: 'list', body: '' })
    expect(store.entries.toArray.map((entry) => entry.id).sort()).toEqual(ids)
    expect(store.entries.get(milk.id)?.completed_at).not.toBeNull()
  })

  it('keeps all of a line too long for one entry', async () => {
    const words = Array.from({ length: 300 }, (_, n) => `word${n}`).join(' ')
    const unbroken = '😀'.repeat(600)
    const id = await store.createItem({
      type: 'note',
      title: 'Long',
      body: `- [x] ${words}\n${unbroken}`,
    })
    await store.convertItem(id, 'list')
    const rows = await database.getAll<{ text: string; done: number }>(
      'SELECT text, completed_at IS NOT NULL AS done FROM entries ORDER BY position',
    )
    const join = (done: number, by: string) =>
      rows
        .filter((row) => row.done === done)
        .map((row) => row.text)
        .join(by)
    expect(join(1, ' ')).toBe(words)
    expect(join(0, '')).toBe(unbroken)
    // Throws on half an emoji.
    expect(() => rows.map(({ text }) => encodeURIComponent(text))).not.toThrow()
  })

  it('leaves tasks and items of the same type alone', async () => {
    const task = await store.createItem({ type: 'task', title: 'Call' })
    const note = await store.createItem({ type: 'note', title: 'Idea' })
    expect((await store.convertItem(task, 'list')).items).toEqual([])
    expect((await store.convertItem(note, 'note')).items).toEqual([])
    expect(store.items.get(task)?.type).toBe('task')
  })
})

describe('creating a list with entries', () => {
  it('stores the list and its entries together', async () => {
    const id = await store.createItem({
      type: 'list',
      title: 'Groceries',
      entries: ['Milk', ' Eggs '],
    })

    const rows = await database.getAll<{ text: string }>(
      'SELECT text FROM entries WHERE item_id = ? ORDER BY text',
      [id],
    )
    expect(rows.map((row) => row.text)).toEqual(['Eggs', 'Milk'])
  })

  it('keeps entries in the order they were written', async () => {
    const id = await store.createItem({
      type: 'list',
      title: 'Groceries',
      entries: ['milk', 'eggs', 'bread', 'coffee'],
    })
    await store.addEntries(id, ['butter', 'jam'])

    const rows = await database.getAll<{ text: string }>(
      'SELECT text FROM entries WHERE item_id = ? ORDER BY position',
      [id],
    )
    expect(rows.map((row) => row.text)).toEqual([
      'milk',
      'eggs',
      'bread',
      'coffee',
      'butter',
      'jam',
    ])
  })

  it('writes nothing when one entry is invalid', async () => {
    await expect(
      store.createItem({
        type: 'list',
        title: 'Groceries',
        entries: ['Milk', ''],
      }),
    ).rejects.toThrow()
    expect(await countRows('items')).toBe(0)
    expect(await countRows('entries')).toBe(0)
  })

  it('rejects entries on anything but a list', async () => {
    await expect(
      store.createItem({ type: 'note', title: 'Idea', entries: ['One'] }),
    ).rejects.toThrow('Only lists have entries')
  })
})

describe('entries', () => {
  it('adds, edits, completes and deletes entries', async () => {
    const list = await store.createItem({ type: 'list', title: 'Groceries' })
    const id = await store.addEntry(list, ' Milk ')

    await store.updateEntryText(id, 'Oat milk')
    await store.setEntryCompleted(id, true)
    expect(store.entries.get(id)).toMatchObject({
      item_id: list,
      text: 'Oat milk',
    })
    expect(store.entries.get(id)?.completed_at).not.toBeNull()

    await store.deleteEntry(id)
    expect(await countRows('entries')).toBe(0)
  })

  it('rejects empty entry text', async () => {
    const list = await store.createItem({ type: 'list', title: 'Groceries' })
    await expect(store.addEntry(list, '  ')).rejects.toThrow()
  })
})

describe('persistence', () => {
  it('keeps data after the database is closed and opened again', async () => {
    const id = await store.createItem({
      type: 'note',
      title: 'Gate code',
      body: '4821',
    })
    await database.close()

    database = openDatabase()
    await database.init()
    store = createStore(database)
    await store.items.preload()

    expect(store.items.get(id)).toMatchObject({
      title: 'Gate code',
      body: '4821',
    })
  })

  it('queues every write for upload to the server', async () => {
    await store.createItem({ type: 'note', title: 'Idea' })
    const batch = await database.getCrudBatch()
    expect(batch?.crud.map((entry) => entry.table)).toEqual(['items'])
  })
})

describe('archive and trash', () => {
  it('archives, trashes and restores an item without touching its entries', async () => {
    const id = await store.createItem({
      type: 'list',
      title: 'Groceries',
      entries: ['Milk'],
    })

    await store.setItemArchived(id, true)
    expect(store.items.get(id)?.archived_at).not.toBeNull()

    await store.trashItem(id)
    expect(store.items.get(id)?.deleted_at).not.toBeNull()
    expect(await countRows('entries')).toBe(1)

    await store.restoreItem(id)
    await store.setItemArchived(id, false)
    expect(store.items.get(id)).toMatchObject({
      archived_at: null,
      deleted_at: null,
      deleted_by: null,
    })
  })

  it('deletes for good only what was trashed before the cutoff, with its entries', async () => {
    const old = await store.createItem({
      type: 'list',
      title: 'Old list',
      entries: ['Milk', 'Eggs'],
    })
    const recent = await store.createItem({ type: 'note', title: 'Recent' })
    const kept = await store.createItem({ type: 'note', title: 'Kept' })
    await store.trashItem(old)
    const cutoff = new Date().toISOString()
    await new Promise((resolve) => setTimeout(resolve, 5))
    await store.trashItem(recent)

    const snapshot = await store.deleteTrashedBefore(cutoff)
    expect(snapshot.items.map((item) => item.id)).toEqual([old])
    expect(store.items.has(old)).toBe(false)
    expect(store.items.has(recent)).toBe(true)
    expect(store.items.has(kept)).toBe(true)
    expect(await countRows('entries')).toBe(0)

    await store.restore(snapshot)
    expect(store.items.get(old)?.deleted_at).not.toBeNull()
    expect(await countRows('entries')).toBe(2)
  })

  it('tells the server which deletions came from the trash', async () => {
    const { SyncConnector } = await import('./connector')
    store.setOwner({ userId: 'user-1', spaceId: 'space-1' })
    await database.execute(
      `INSERT INTO space_member (id, space_id, user_id, role, member_name)
       VALUES ('a', 'space-1', 'user-1', 'owner', 'Me')`,
    )
    const trashed = await store.createItem({
      type: 'list',
      title: 'Old list',
      entries: ['Milk'],
    })
    await store.trashItem(trashed)
    const undone = await store.createItem({
      type: 'list',
      title: 'Undone at once',
      entries: ['Eggs'],
    })
    await store.deleteItem(undone)
    await store.deleteTrashedBefore(new Date().toISOString())

    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ rejected: [] }),
    )
    vi.stubGlobal('fetch', fetch)
    try {
      await new SyncConnector(
        {
          onUnclaimed: async () => {},
          onRejected: () => {},
          onSignedOut: () => {},
        },
        () => 'user-1',
      ).uploadData(database)
    } finally {
      vi.unstubAllGlobals()
    }

    const { operations } = JSON.parse(String(fetch.mock.calls[0][1].body))
    const deletes = operations.filter(
      ({ op }: { op: string }) => op === 'DELETE',
    )
    expect(
      deletes.map(({ table, data }: { table: string; data: unknown }) => [
        table,
        data,
      ]),
    ).toEqual([
      ['entries', null],
      ['items', null],
      ['entries', { from_trash: true }],
      ['items', { from_trash: true }],
    ])
  })

  it("leaves the trash of spaces the owner can only view to the space's editors", async () => {
    const owner = { userId: 'user-1', spaceId: 'space-1' }
    store.setOwner(owner)
    // Memberships arrive by sync; written directly here as sync would.
    await database.execute(
      `INSERT INTO space_member (id, space_id, user_id, role, member_name)
       VALUES ('a', 'space-1', 'user-1', 'owner', 'Me'), ('b', 'shared', 'user-1', 'viewer', 'Me')`,
    )
    const mine = await store.createItem({ type: 'note', title: 'Mine' })
    const shared = await store.createItem(
      { type: 'note', title: 'Shared' },
      { spaceId: 'shared' },
    )
    await store.trashItem(mine)
    await store.trashItem(shared)

    const { items } = await store.deleteTrashedBefore(new Date().toISOString())
    expect(items.map((item) => item.id)).toEqual([mine])
    expect(store.items.has(mine)).toBe(false)
    expect(store.items.has(shared)).toBe(true)
  })
})

describe('import', () => {
  it('adds exported items with new ids into the owner space, once', async () => {
    const { parseExport, toJson } = await import('./export')
    const list = await store.createItem({
      type: 'list',
      title: 'Packing',
      entries: ['Tent', 'Stove'],
    })
    const gone = await store.createItem({ type: 'note', title: 'Gone' })
    await store.trashItem(gone)
    const file = toJson(store.items.toArray, store.entries.toArray, new Date())

    // Into an empty device with an account, like moving to a new one.
    await store.deleteItem(list)
    await store.deleteItem(gone)
    store.setOwner({ userId: 'user-1', spaceId: 'space-1' })
    const { items, invalid } = parseExport(file)
    expect(invalid).toBe(0)

    expect(await store.importItems(items)).toEqual({ added: 1, skipped: 1 })
    const [imported] = store.items.toArray
    expect(imported).toMatchObject({
      title: 'Packing',
      space_id: 'space-1',
      created_by: 'user-1',
    })
    expect(imported.id).not.toBe(list)
    const { sortEntries } = await import('./organize')
    expect(
      sortEntries(store.entries.toArray).map((entry) => [
        entry.text,
        entry.space_id,
      ]),
    ).toEqual([
      ['Tent', 'space-1'],
      ['Stove', 'space-1'],
    ])

    expect(await store.importItems(items)).toEqual({ added: 0, skipped: 2 })
    expect(await countRows('items')).toBe(1)
  })

  it('refuses a file that is not an Oriel export and skips damaged items', async () => {
    const { parseExport } = await import('./export')
    expect(() => parseExport('{"hello": 1}')).toThrow()
    expect(() => parseExport('not json')).toThrow()
    const { items, invalid } = parseExport(
      JSON.stringify({ app: 'oriel', version: 1, items: [{ title: 1 }] }),
    )
    expect(items).toEqual([])
    expect(invalid).toBe(1)
  })
})
