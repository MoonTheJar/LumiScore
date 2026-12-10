import { describe, expect, it } from 'vitest'
import { ResourceTable } from './resource-table'

describe('ResourceTable', () => {
  it('reuses a stable handle for the same live resource', () => {
    const table = new ResourceTable()
    const value = {}
    expect(table.register('bloom', value, 'composer')).toBe(table.register('bloom', value, 'composer'))
  })

  it('rejects stale generations and released handles', () => {
    const table = new ResourceTable()
    const old = table.register('bloom', {}, 'composer')
    expect(table.invalidate(old)).toBe(true)
    expect(table.resolve(old)).toBeNull()
    const next = table.register('bloom', {}, 'composer')
    expect(next.id).not.toBe(old.id)
    expect(table.resolve(next)).not.toBeNull()
    expect(table.release(next)).toBe(true)
    expect(table.resolve(next)).toBeNull()
  })

  it('drops every handle without disposing values on world invalidation', () => {
    const table = new ResourceTable()
    const handle = table.register('water', {}, 'mesh')
    table.invalidateWorld()
    expect(table.size).toBe(0)
    expect(table.resolve(handle)).toBeNull()
  })
})
