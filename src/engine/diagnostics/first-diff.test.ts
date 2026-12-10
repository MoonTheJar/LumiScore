import { describe, expect, it } from 'vitest'
import { findFirstMismatch } from './first-diff'

describe('findFirstMismatch', () => {
  it('finds the first mismatch under the monotonicity premise', () => {
    const result = findFirstMismatch(100, (frame) => frame >= 37 ? { frame, path: '$.balls[0]' } : null)
    expect(result).toEqual({ frame: 37, path: '$.balls[0]' })
  })

  it('returns null when all frames match', () => {
    expect(findFirstMismatch(10, () => null)).toBeNull()
  })
})
