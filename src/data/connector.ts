import type {
  AbstractPowerSyncDatabase,
  CrudEntry,
  CrudTransaction,
  PowerSyncBackendConnector,
  PowerSyncCredentials,
} from '@powersync/web'

type UploadResult = { rejected: unknown[] }

/**
 * Names the account whose data this device holds. The server refuses a session of another one, so
 * its data never replaces this account's and unsent changes stay in the queue.
 */
export const accountHeader = 'x-oriel-user'

const batchSize = 200

type Operation = {
  op: string
  table: string
  id: string
  data: Record<string, unknown> | null
}

// The server takes up to 5,000 operations and nginx 8 MB per request, and one transaction can hold
// more than either: an import, or a device's items claimed at the first sign-in.
const maxOperations = 1000
const maxCharacters = 2_000_000

/** Splits operations into requests, keeping a row's DELETE and PUT (a move) in the same one. */
export function splitOperations(operations: Operation[]) {
  const requests: Operation[][] = [[]]
  let characters = 0
  for (const operation of operations) {
    const length = JSON.stringify(operation).length
    const last = requests[requests.length - 1]
    const full =
      last.length >= maxOperations || characters + length > maxCharacters
    if (full && last.length > 0 && last.at(-1)?.id !== operation.id) {
      requests.push([operation])
      characters = length
    } else {
      last.push(operation)
      characters += length
    }
  }
  return requests
}

/**
 * The ids of what one transaction deleted for good from the trash: items and their entries. The
 * server keeps those whose item was restored on another device meanwhile. Undo right after creating
 * an item deletes it too, without the trash, and is not among them.
 */
function fromTrash(crud: CrudEntry[]) {
  const deletes = crud.filter(({ op }) => op === 'DELETE')
  const items = new Set(
    deletes
      .filter((entry) => entry.table === 'items')
      .filter((entry) => entry.previousValues?.deleted_at)
      .map((entry) => entry.id),
  )
  return new Set(
    deletes
      .filter((entry) =>
        items.has(
          entry.table === 'items' ? entry.id : entry.previousValues?.item_id,
        ),
      )
      .map((entry) => entry.clientId),
  )
}

/**
 * Connects PowerSync to Oriel's server: credentials come from `/api/sync/token`, local changes go
 * to `/api/sync/upload`. Throwing keeps a batch in the queue for PowerSync to retry; completing
 * it removes it.
 */
export class SyncConnector implements PowerSyncBackendConnector {
  constructor(
    private readonly events: {
      /**
       * The queue holds rows made without an account. The server skips those, and the next sync
       * would remove them from the device, so they must join the account's space first.
       */
      onUnclaimed: () => Promise<unknown>
      /** The server refused some changes; the next sync replaces them with its own rows. */
      onRejected: (count: number) => void
      /** The session is gone or another account's: sync stops until the user signs in again. */
      onSignedOut: () => void
    },
    /** The remembered account on this device. */
    private readonly userId: () => string | undefined,
  ) {}

  private accountHeaders() {
    return { [accountHeader]: this.userId() ?? 'none' }
  }

  async fetchCredentials(): Promise<PowerSyncCredentials | null> {
    const response = await fetch('/api/sync/token', {
      credentials: 'same-origin',
      headers: this.accountHeaders(),
    })
    if (response.status === 401) {
      this.events.onSignedOut()
      return null
    }
    // Sync is not set up on this server; the app keeps working on the device.
    if (response.status === 503) return null
    if (!response.ok) {
      throw new Error(`Could not get sync credentials (${response.status})`)
    }
    return response.json()
  }

  async uploadData(database: AbstractPowerSyncDatabase) {
    // Whole transactions only: a move is a DELETE and a PUT in one transaction, and the server
    // keeps the row only when it sees both in one batch.
    const crud: CrudEntry[] = []
    const trashed = new Set<number>()
    let batch: CrudTransaction | null = null
    for await (const transaction of database.getCrudTransactions()) {
      crud.push(...transaction.crud)
      for (const clientId of fromTrash(transaction.crud)) trashed.add(clientId)
      batch = transaction
      if (crud.length >= batchSize) break
    }
    if (!batch) return
    if (crud.some(({ op, opData }) => op === 'PUT' && !opData?.space_id)) {
      // Queues the rows again, with their space, behind this batch.
      await this.events.onUnclaimed()
    }

    const operations = crud.map(({ clientId, op, table, id, opData }) => ({
      op,
      table,
      id,
      data: trashed.has(clientId) ? { from_trash: true } : (opData ?? null),
    }))
    // When a later request fails, all of them are sent again; the server applies them just the same.
    let rejected = 0
    for (const request of splitOperations(operations)) {
      rejected += await this.send(request)
    }
    if (rejected > 0) this.events.onRejected(rejected)
    await batch.complete()
  }

  /** Sends one request; returns how many of its changes the server refused. */
  private async send(operations: Operation[]) {
    const response = await fetch('/api/sync/upload', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...this.accountHeaders() },
      body: JSON.stringify({ operations }),
    })
    if (response.status === 400) {
      // A malformed batch never succeeds; retrying would block every later change.
      console.error('The server refused a malformed upload batch')
      return operations.length
    }
    if (!response.ok) {
      throw new Error(`Upload failed (${response.status}); it will be retried`)
    }
    const { rejected } = (await response.json()) as UploadResult
    return rejected.length
  }
}
