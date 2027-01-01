// @vitest-environment jsdom
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { localDay, nextDue } from '#/lib/dates'
import { store } from '#/test/client'
import { findUndo, renderPage } from '#/test/dom'
import { CaptureBar } from './capture-bar'

vi.mock('#/data/client', () => import('#/test/client'))
// Without an account: no spaces, every list takes new entries.
vi.mock('#/lib/account', () => ({ useAccount: () => null }))

const titles = () => store.items.toArray.map((item) => item.title)

describe('CaptureBar', () => {
  it('saves on Enter, clears the field and keeps the focus for the next item', async () => {
    const user = userEvent.setup()
    renderPage(<CaptureBar store={store} preferredType="note" />)
    const field = await screen.findByRole('textbox', { name: 'New note' })

    await user.type(field, 'Call the vet{Enter}')

    await waitFor(() => expect(titles()).toEqual(['Call the vet']))
    expect(field).toHaveProperty('value', '')
    expect(document.activeElement).toBe(field)
  })

  it('starts a new line on Shift+Enter instead of saving', async () => {
    const user = userEvent.setup()
    renderPage(<CaptureBar store={store} preferredType="note" />)
    const field = await screen.findByRole('textbox', { name: 'New note' })

    await user.type(field, 'Idea{Shift>}{Enter}{/Shift}Paint the door')

    expect(field).toHaveProperty('value', 'Idea\nPaint the door')
    expect(titles()).toEqual([])
  })

  it('previews and saves a list written on one line', async () => {
    const user = userEvent.setup()
    renderPage(<CaptureBar store={store} preferredType="list" />)
    const field = await screen.findByRole('textbox', { name: 'New list' })

    await user.type(field, 'Groceries: milk, eggs')
    expect(screen.getByText('Groceries · 2 items')).toBeTruthy()
    await user.keyboard('{Enter}')

    await waitFor(() => expect(store.entries.toArray).toHaveLength(2))
    expect(store.items.toArray[0]).toMatchObject({
      type: 'list',
      title: 'Groceries',
    })
  })

  it('sets a due day from the end of a task, unless it is kept as typed', async () => {
    const user = userEvent.setup()
    renderPage(<CaptureBar store={store} preferredType="task" />)
    const field = await screen.findByRole('textbox', { name: 'New task' })
    const today = localDay(new Date())
    const tomorrow = nextDue(today, 'daily', today)

    await user.type(field, 'Call the dentist tomorrow')
    expect(screen.getByText(/^Due \w+day, /)).toBeTruthy()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(store.items.size).toBe(1))
    expect(store.items.toArray[0]).toMatchObject({
      title: 'Call the dentist',
      due_on: tomorrow,
    })

    await user.type(field, 'Book the venue in 3 days')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(store.items.size).toBe(2))
    expect(
      store.items.toArray.find((item) => item.title === 'Book the venue'),
    ).toMatchObject({
      due_on: nextDue(nextDue(tomorrow, 'daily', today), 'daily', today),
    })

    await user.type(field, 'Read Tomorrow')
    await user.click(screen.getByRole('button', { name: 'Keep as typed' }))
    expect(document.activeElement).toBe(field)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(store.items.size).toBe(3))
    expect(
      store.items.toArray.find((item) => item.title === 'Read Tomorrow'),
    ).toMatchObject({ due_on: null })
  })

  it('sets a due time from the end of a task', async () => {
    const user = userEvent.setup()
    renderPage(<CaptureBar store={store} preferredType="task" />)
    const field = await screen.findByRole('textbox', { name: 'New task' })
    const today = localDay(new Date())

    await user.type(field, 'Call the dentist tomorrow at 18:00')
    expect(screen.getByText(/^Due \w+day.*, 18:00$/)).toBeTruthy()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(store.items.size).toBe(1))
    expect(store.items.toArray[0]).toMatchObject({
      title: 'Call the dentist',
      due_on: nextDue(today, 'daily', today),
      due_time: '18:00',
    })
  })

  it('ignores Enter on an empty field', async () => {
    const user = userEvent.setup()
    renderPage(<CaptureBar store={store} preferredType="task" />)
    const field = await screen.findByRole('textbox', { name: 'New task' })

    await user.type(field, '   {Enter}')

    expect(titles()).toEqual([])
  })

  it('takes a saved item back with Undo', async () => {
    const user = userEvent.setup()
    renderPage(<CaptureBar store={store} preferredType="task" />)
    const field = await screen.findByRole('textbox', { name: 'New task' })

    await user.type(field, 'Water the plants{Enter}')
    await user.click(await findUndo('Task saved'))

    await waitFor(() => expect(titles()).toEqual([]))
  })

  it('adds to an existing list with "+name", with Undo', async () => {
    const user = userEvent.setup()
    const listId = await store.createItem({
      type: 'list',
      title: 'Groceries',
      entries: ['bread'],
    })
    renderPage(<CaptureBar store={store} preferredType="note" />)
    const field = await screen.findByRole('textbox', { name: 'New note' })
    const texts = () =>
      store.entries.toArray
        .filter((entry) => entry.item_id === listId)
        .map((entry) => entry.text)
        .sort()

    await user.type(field, '+Shop eggs')
    expect(screen.getByText('No list starts with that name yet')).toBeTruthy()
    await user.clear(field)

    await user.type(field, '+groceries eggs, milk')
    expect(screen.getByText('Add 2 to Groceries')).toBeTruthy()
    await user.keyboard('{Enter}')

    await waitFor(() => expect(texts()).toEqual(['bread', 'eggs', 'milk']))
    expect(titles()).toEqual(['Groceries'])
    expect(field).toHaveProperty('value', '')

    await user.click(await findUndo('Added 2 to Groceries'))
    await waitFor(() => expect(texts()).toEqual(['bread']))
  })

  it('focuses the field when / is pressed anywhere else', async () => {
    const user = userEvent.setup()
    renderPage(<CaptureBar store={store} preferredType="note" />)
    const field = await screen.findByRole('textbox', { name: 'New note' })
    field.blur()

    await user.keyboard('/')

    expect(document.activeElement).toBe(field)
    expect(field).toHaveProperty('value', '')
  })
})
