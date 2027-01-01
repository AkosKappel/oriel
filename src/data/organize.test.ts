import { describe, expect, it } from 'vitest'
import {
  countEntries,
  itemsInView,
  matchRanges,
  organizeItems,
  positionForMove,
  previewLine,
  searchItems,
  sortEntries,
  suggestEntries,
  withDue,
  withStatus,
} from './organize'
import type { Entry, Item } from './schema'

function item(overrides: Partial<Item> & Pick<Item, 'id'>): Item {
  return {
    space_id: null,
    created_by: null,
    type: 'task',
    title: overrides.id,
    body: '',
    completed_at: null,
    completed_by: null,
    pinned_at: null,
    priority: 0,
    status: null,
    due_on: null,
    due_time: null,
    repeat: null,
    snoozed_until: null,
    assigned_to: null,
    labels: null,
    archived_at: null,
    deleted_at: null,
    deleted_by: null,
    created_at: '2026-10-01T00:00:00Z',
    updated_at: '2026-10-01T00:00:00Z',
    ...overrides,
  }
}

function entry(overrides: Partial<Entry> & Pick<Entry, 'id'>): Entry {
  return {
    item_id: 'list',
    space_id: null,
    text: overrides.id,
    completed_at: null,
    completed_by: null,
    position: 0,
    created_at: '2026-10-01T00:00:00Z',
    updated_at: '2026-10-01T00:00:00Z',
    ...overrides,
  }
}

const ids = (items: { id: string }[]) => items.map(({ id }) => id)

describe('organizeItems', () => {
  const items = [
    item({ id: 'old', created_at: '2026-10-01T00:00:00Z' }),
    item({ id: 'new', created_at: '2026-10-03T00:00:00Z' }),
    item({ id: 'urgent', priority: 3, created_at: '2026-09-01T00:00:00Z' }),
    item({ id: 'low', priority: 1, created_at: '2026-10-05T00:00:00Z' }),
    item({
      id: 'pinned-early',
      type: 'note',
      pinned_at: '2026-10-02T00:00:00Z',
    }),
    item({
      id: 'pinned-late',
      type: 'list',
      pinned_at: '2026-10-04T00:00:00Z',
    }),
    item({ id: 'done-early', completed_at: '2026-10-02T00:00:00Z' }),
    item({
      id: 'done-late',
      completed_at: '2026-10-04T00:00:00Z',
      pinned_at: '2026-10-04T00:00:00Z',
    }),
  ]

  it('puts pinned items first, newest pin on top', () => {
    expect(ids(organizeItems(items).pinned)).toEqual([
      'pinned-late',
      'pinned-early',
    ])
  })

  it('sorts open items by priority, then newest first', () => {
    expect(ids(organizeItems(items).open)).toEqual([
      'urgent',
      'low',
      'new',
      'old',
    ])
  })

  it('moves completed tasks to their own section, latest first, even when pinned', () => {
    expect(ids(organizeItems(items).completed)).toEqual([
      'done-late',
      'done-early',
    ])
  })

  it('keeps open tasks in one status, or everything without one', () => {
    const tasks = [
      item({ id: 'doing', status: 'in_progress' }),
      item({ id: 'waiting', status: 'waiting' }),
      item({ id: 'to-do' }),
      item({
        id: 'done',
        status: 'in_progress',
        completed_at: '2026-10-02T00:00:00Z',
      }),
      item({ id: 'note', type: 'note', status: 'in_progress' }),
    ]
    expect(ids(withStatus(tasks, 'in_progress'))).toEqual(['doing'])
    expect(ids(withStatus(tasks, 'waiting'))).toEqual(['waiting'])
    expect(withStatus(tasks)).toBe(tasks)
  })

  it('filters by type', () => {
    const { pinned, open, completed } = organizeItems(items, 'note')
    expect(ids(pinned)).toEqual(['pinned-early'])
    expect(open).toEqual([])
    expect(completed).toEqual([])
  })
})

describe('previewLine', () => {
  it('shows the first line with text, without Markdown', () => {
    expect(previewLine('\n# Trip to *Rome*\nmore')).toBe('Trip to Rome')
    expect(previewLine('- [ ] **Book** the [hotel](https://example.com)')).toBe(
      'Book the hotel',
    )
    expect(previewLine('> `npm` and __more__ ~~less~~')).toBe(
      'npm and more less',
    )
    expect(previewLine('2.5 kg flour, 3 * 4 eggs')).toBe(
      '2.5 kg flour, 3 * 4 eggs',
    )
  })
})

describe('positionForMove', () => {
  const list = [10, 20, 30].map((position) =>
    entry({ id: String(position), position }),
  )
  const place = (from: number, to: number) => {
    const moved = { ...list[from], position: positionForMove(list, from, to) }
    return sortEntries(list.map((e) => (e.id === moved.id ? moved : e))).map(
      ({ id }) => id,
    )
  }

  it('moves an entry up, down, to the top and to the end', () => {
    expect(place(2, 1)).toEqual(['10', '30', '20'])
    expect(place(0, 1)).toEqual(['20', '10', '30'])
    expect(place(2, 0)).toEqual(['30', '10', '20'])
    expect(place(0, 2)).toEqual(['20', '30', '10'])
  })

  it('keeps the position when the entry stays where it is', () => {
    expect(positionForMove(list, 1, 1)).toBe(20)
    expect(positionForMove(list.slice(0, 1), 0, 0)).toBe(10)
  })
})

describe('sortEntries', () => {
  it('lists open entries by position, checked ones last in the order checked', () => {
    const entries = [
      entry({ id: 'b', position: 2, created_at: '2026-10-01T00:00:00Z' }),
      entry({ id: 'checked-late', completed_at: '2026-10-09T00:00:00Z' }),
      entry({ id: 'a', position: 1, created_at: '2026-10-02T00:00:00Z' }),
      entry({ id: 'checked-early', completed_at: '2026-10-08T00:00:00Z' }),
    ]
    expect(ids(sortEntries(entries))).toEqual([
      'a',
      'b',
      'checked-early',
      'checked-late',
    ])
  })
})

describe('countEntries', () => {
  it('counts all and open entries per item and previews the next open ones', () => {
    const counts = countEntries([
      entry({ id: '1', item_id: 'groceries', text: 'eggs', position: 2 }),
      entry({
        id: '2',
        item_id: 'groceries',
        text: 'milk',
        completed_at: '2026-10-02T00:00:00Z',
      }),
      entry({ id: '3', item_id: 'groceries', text: 'bread', position: 1 }),
      entry({ id: '4', item_id: 'groceries', text: 'tea', position: 3 }),
      entry({ id: '5', item_id: 'groceries', text: 'jam', position: 4 }),
      entry({ id: '6', item_id: 'packing' }),
    ])
    expect(counts.get('groceries')).toEqual({
      total: 5,
      open: 4,
      upNext: ['bread', 'eggs', 'tea'],
    })
    expect(counts.get('packing')).toMatchObject({ total: 1, open: 1 })
    expect(counts.get('missing')).toBeUndefined()
  })
})

describe('searchItems', () => {
  const items = [
    item({ id: 'vet', title: 'Call the vet', body: 'About Bodri' }),
    item({ id: 'list', type: 'list', title: 'Groceries' }),
    item({ id: 'cafe', type: 'note', title: 'Café on Main Street' }),
  ]
  // As the search index reports it for "oat milk" in Groceries.
  const entryMatches = new Map([['milk', new Set(['list'])]])

  it('keeps everything for an empty query', () => {
    expect(ids(searchItems(items, '  ', entryMatches))).toEqual([
      'vet',
      'list',
      'cafe',
    ])
  })

  it('matches titles, text and list entries, ignoring case and accents', () => {
    expect(ids(searchItems(items, 'bodri', entryMatches))).toEqual(['vet'])
    expect(ids(searchItems(items, 'MILK', entryMatches))).toEqual(['list'])
    expect(ids(searchItems(items, 'cafe', entryMatches))).toEqual(['cafe'])
  })

  it('needs every word, in any order, across the title and the entries', () => {
    expect(ids(searchItems(items, 'street main', entryMatches))).toEqual([
      'cafe',
    ])
    expect(ids(searchItems(items, 'main vet', entryMatches))).toEqual([])
    expect(ids(searchItems(items, 'milk groceries', entryMatches))).toEqual([
      'list',
    ])
  })
})

describe('itemsInView', () => {
  const items = [
    item({ id: 'open' }),
    item({ id: 'archived', archived_at: '2026-10-02T00:00:00Z' }),
    item({ id: 'trashed', deleted_at: '2026-10-02T00:00:00Z' }),
    item({
      id: 'archived-then-trashed',
      archived_at: '2026-10-01T00:00:00Z',
      deleted_at: '2026-10-03T00:00:00Z',
    }),
  ]

  it('keeps archived and trashed items off home', () => {
    expect(ids(itemsInView(items))).toEqual(['open'])
  })

  it('shows the archive without what went to the trash', () => {
    expect(ids(itemsInView(items, 'archive'))).toEqual(['archived'])
  })

  it('shows everything trashed, most recent first', () => {
    expect(ids(itemsInView(items, 'trash'))).toEqual([
      'archived-then-trashed',
      'trashed',
    ])
  })
  it('puts snoozed items away until their day, then back near the top', () => {
    const today = '2026-10-30'
    const snoozed = [
      item({ id: 'next-week', snoozed_until: '2026-11-06' }),
      item({ id: 'tomorrow', snoozed_until: '2026-10-31' }),
      item({ id: 'back', snoozed_until: today }),
      item({ id: 'newer', created_at: '2026-10-29T00:00:00Z' }),
    ]

    expect(ids(itemsInView(snoozed, 'snoozed', today))).toEqual([
      'tomorrow',
      'next-week',
    ])
    const home = itemsInView(snoozed, undefined, today)
    expect(ids(organizeItems(home).open)).toEqual(['back', 'newer'])
  })
})

describe('suggestEntries', () => {
  const at = (day: number) =>
    `2026-10-${String(day).padStart(2, '0')}T00:00:00Z`
  const entries = [
    entry({ id: 'a', item_id: 'week1', text: 'oat milk', created_at: at(1) }),
    entry({ id: 'b', item_id: 'week2', text: 'Oat milk', created_at: at(8) }),
    entry({ id: 'c', item_id: 'week2', text: 'Eggs', created_at: at(8) }),
    entry({ id: 'd', item_id: 'week3', text: 'Bread', created_at: at(15) }),
    entry({ id: 'e', item_id: 'now', text: 'Eggs', created_at: at(20) }),
    entry({
      id: 'f',
      item_id: 'now',
      text: 'Butter',
      created_at: at(20),
      completed_at: at(21),
    }),
  ]

  it('offers what was used before, most used first, in its latest spelling', () => {
    expect(suggestEntries(entries, 'other')).toEqual([
      'Eggs',
      'Oat milk',
      'Butter',
      'Bread',
    ])
  })

  it('leaves out what the list already has open, but not what is checked', () => {
    expect(suggestEntries(entries, 'now')).toEqual([
      'Oat milk',
      'Butter',
      'Bread',
    ])
  })
})

describe('due dates', () => {
  const today = '2026-10-28'
  const items = [
    item({ id: 'no-date', priority: 3 }),
    item({ id: 'next-week', due_on: '2026-11-04' }),
    item({ id: 'overdue', due_on: '2026-10-20' }),
    item({ id: 'today', due_on: today }),
    item({ id: 'done', due_on: today, completed_at: '2026-10-28T09:00:00Z' }),
  ]

  it('sorts open items by the soonest day first, before priority', () => {
    expect(ids(organizeItems(items).open)).toEqual([
      'overdue',
      'today',
      'next-week',
      'no-date',
    ])
  })

  it('filters open tasks due by today, overdue ones included', () => {
    expect(ids(withDue(items, 'today', today))).toEqual(['overdue', 'today'])
  })

  it('filters open tasks due after today', () => {
    expect(ids(withDue(items, 'upcoming', today))).toEqual(['next-week'])
  })

  it('keeps everything without a filter', () => {
    expect(withDue(items, undefined, today)).toBe(items)
  })
})

describe('matchRanges', () => {
  const marked = (text: string, query: string) =>
    matchRanges(text, query).map(([start, end]) => text.slice(start, end))

  it('finds every word of the query, ignoring case and accents', () => {
    expect(marked('Árvíztűrő tükörfúrógép', 'arvizturo TUKOR')).toEqual([
      'Árvíztűrő',
      'tükör',
    ])
    // Inside words too, like search: "then" contains "the".
    expect(marked('Call the dentist, then the vet', 'the')).toEqual([
      'the',
      'the',
      'the',
    ])
  })

  it('counts emoji and other characters outside the basic plane correctly', () => {
    expect(marked('📝 Groceries', 'groc')).toEqual(['Groc'])
    expect(marked('👩‍👩‍👧 family 🇸🇰 trip', 'trip')).toEqual(['trip'])
  })

  it('keeps a combining accent inside the match', () => {
    expect(marked('cafe\u0301 au lait', 'cafe')).toEqual(['cafe\u0301'])
  })

  it('merges overlapping words and ignores an empty query', () => {
    expect(matchRanges('bookshelf', 'book shelf ks')).toEqual([[0, 9]])
    expect(matchRanges('anything', '  ')).toEqual([])
  })
})
