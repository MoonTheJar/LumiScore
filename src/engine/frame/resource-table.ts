export type ResourceKind = 'mesh' | 'material' | 'texture' | 'rt' | 'composer'

export interface ResourceHandle {
  id: number
  gen: number
  kind: ResourceKind
}

interface ResourceEntry {
  handle: ResourceHandle
  value: unknown
}

export class ResourceTable {
  private entries = new Map<number, ResourceEntry>()
  private keys = new Map<string, ResourceHandle>()
  private nextId = 1

  register(key: string, value: unknown, kind: ResourceKind): ResourceHandle {
    const current = this.keys.get(key)
    const entry = current ? this.entries.get(current.id) : undefined
    if (entry && entry.value === value && entry.handle.kind === kind) return entry.handle
    const handle: ResourceHandle = { id: this.nextId++, gen: 1, kind }
    this.entries.set(handle.id, { handle, value })
    this.keys.set(key, handle)
    return handle
  }

  resolve<T = unknown>(handle: ResourceHandle | null | undefined): T | null {
    if (!handle) return null
    const entry = this.entries.get(handle.id)
    if (!entry || entry.handle.gen !== handle.gen || entry.handle.kind !== handle.kind) return null
    return entry.value as T
  }

  release(handle: ResourceHandle): boolean {
    const entry = this.entries.get(handle.id)
    if (!entry || entry.handle.gen !== handle.gen) return false
    this.entries.delete(handle.id)
    const key = [...this.keys.entries()].find(([, candidate]) => candidate.id === handle.id)?.[0]
    if (key) this.keys.delete(key)
    return true
  }

  invalidate(handle: ResourceHandle): boolean {
    const entry = this.entries.get(handle.id)
    if (!entry || entry.handle.gen !== handle.gen) return false
    entry.handle = { ...entry.handle, gen: entry.handle.gen + 1 }
    this.entries.delete(handle.id)
    const key = [...this.keys.entries()].find(([, candidate]) => candidate.id === handle.id)?.[0]
    if (key) this.keys.delete(key)
    return true
  }

  invalidateWorld(): void {
    this.entries.clear()
    this.keys.clear()
  }

  get size(): number { return this.entries.size }
}
