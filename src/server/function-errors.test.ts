import { DrizzleQueryError } from 'drizzle-orm/errors'
import { describe, expect, it } from 'vitest'
import { inputMessage, isDatabaseError } from './function-errors'

describe('isDatabaseError', () => {
  it('covers failed queries and connections, not our own messages', () => {
    const refused = Object.assign(new Error('x'), { code: 'ECONNREFUSED' })
    expect(isDatabaseError(new DrizzleQueryError('select 1', ['x']))).toBe(true)
    expect(isDatabaseError(refused)).toBe(true)
    expect(isDatabaseError(new Error('Sign in first.'))).toBe(false)
  })
})

describe('inputMessage', () => {
  it('reads the first issue of refused input and leaves other errors alone', () => {
    const issues = [{ path: ['email'], message: 'Check the email address' }]
    expect(inputMessage(new Error(JSON.stringify(issues, undefined, 2)))).toBe(
      'Check the email address',
    )
    expect(inputMessage(new Error('Sign in first.'))).toBeUndefined()
    expect(inputMessage(new Error('[broken'))).toBeUndefined()
  })
})
