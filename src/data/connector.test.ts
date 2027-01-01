import type { AbstractPowerSyncDatabase } from '@powersync/web'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { accountHeader, SyncConnector, splitOperations } from './connector'

const put = (id: string, text = '') => ({
  op: 'PUT',
  table: 'entries',
  id,
  data: { text },
})

describe('splitOperations', () => {
  it('keeps requests small without losing or reordering anything', () => {
    const operations = Array.from({ length: 2500 }, (_, i) => put(`${i}`))
    const requests = splitOperations(operations)
    expect(requests.map((request) => request.length)).toEqual([1000, 1000, 500])
    expect(requests.flat()).toEqual(operations)
  })

  it('splits by size too', () => {
    const operations = Array.from({ length: 150 }, (_, i) =>
      put(`${i}`, 'x'.repeat(20_000)),
    )
    expect(splitOperations(operations)).toHaveLength(2)
  })

  it('keeps the DELETE and PUT of a moved row together', () => {
    const operations = Array.from({ length: 999 }, (_, i) => put(`${i}`))
    const moved = [
      { op: 'DELETE', table: 'entries', id: 'moved', data: null },
      put('moved'),
    ]
    const [first] = splitOperations([...operations, ...moved])
    expect(first.slice(-2)).toEqual(moved)
  })
})

describe('uploadData', () => {
  afterEach(() => vi.unstubAllGlobals())

  function queue(size: number) {
    const complete = vi.fn()
    const crud = Array.from({ length: size }, (_, i) => ({
      op: 'PUT',
      table: 'entries',
      id: `${i}`,
      opData: { space_id: 'space-1' } as Record<string, unknown>,
    }))
    const database = {
      async *getCrudTransactions() {
        yield { crud, complete }
      },
    } as unknown as AbstractPowerSyncDatabase
    return { database, complete, crud }
  }

  const connect = (
    events: Partial<ConstructorParameters<typeof SyncConnector>[0]> = {},
  ) =>
    new SyncConnector(
      {
        onUnclaimed: async () => {},
        onRejected() {},
        onSignedOut() {},
        ...events,
      },
      () => 'user-1',
    )

  it('sends one large transaction in several requests, then completes it', async () => {
    const { database, complete } = queue(6000)
    const fetched = vi.fn(async () =>
      Response.json({ rejected: [{ id: 'refused' }] }),
    )
    vi.stubGlobal('fetch', fetched)
    const onRejected = vi.fn()
    await connect({ onRejected }).uploadData(database)
    expect(fetched).toHaveBeenCalledTimes(6)
    expect(onRejected).toHaveBeenCalledExactlyOnceWith(6)
    expect(complete).toHaveBeenCalledOnce()
  })

  it('keeps the whole transaction when a later request fails', async () => {
    const { database, complete } = queue(1500)
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ rejected: [] }))
        .mockResolvedValueOnce(new Response(null, { status: 503 })),
    )
    const connector = connect()
    await expect(connector.uploadData(database)).rejects.toThrow('503')
    expect(complete).not.toHaveBeenCalled()
  })

  it('keeps its changes while the browser is signed in as someone else', async () => {
    const { database, complete } = queue(1)
    const onSignedOut = vi.fn()
    const fetched = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ error: 'Not signed in' }, { status: 401 }),
    )
    vi.stubGlobal('fetch', fetched)
    const connector = connect({ onSignedOut })

    expect(await connector.fetchCredentials()).toBeNull()
    expect(onSignedOut).toHaveBeenCalledOnce()
    await expect(connector.uploadData(database)).rejects.toThrow('401')
    expect(complete).not.toHaveBeenCalled()
    for (const [, init] of fetched.mock.calls) {
      expect(init.headers).toMatchObject({ [accountHeader]: 'user-1' })
    }
  })

  it('has rows made without an account claimed before it lets go of them', async () => {
    const { database, complete, crud } = queue(2)
    const onUnclaimed = vi.fn(async () => {
      expect(complete).not.toHaveBeenCalled()
    })
    vi.stubGlobal('fetch', async () => Response.json({ rejected: [] }))

    await connect({ onUnclaimed }).uploadData(database)
    expect(onUnclaimed).not.toHaveBeenCalled()

    complete.mockClear()
    crud[1].opData = { text: 'Made signed out' }
    await connect({ onUnclaimed }).uploadData(database)
    expect(onUnclaimed).toHaveBeenCalledOnce()
    expect(complete).toHaveBeenCalledOnce()
  })
})
