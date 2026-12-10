import { diffSpec, freezeSpec, type DeepMutable, type ImpactTag, type ProjectSpec } from './spec'

export interface DerivedCache {
  invalidate(tags: ImpactTag[]): void
}

export class TransactionalEditor {
  private committed: ProjectSpec
  private draft: DeepMutable<ProjectSpec> | null = null
  private label = ''
  private subs = new Set<(spec: ProjectSpec, tags: ImpactTag[]) => void>()
  private pendingEdits: Array<() => void> = []
  locked = false

  constructor(initial: ProjectSpec, private derived: DerivedCache) {
    this.committed = freezeSpec(initial)
  }

  get spec(): ProjectSpec { return this.committed }

  transact(label: string, fn: (draft: DeepMutable<ProjectSpec>) => void): ProjectSpec | null {
    if (this.locked) {
      this.pendingEdits.push(() => this.transact(label, fn))
      return null
    }
    this.begin(label)
    try {
      this.mutate(fn)
      return this.commit()
    } catch (error) {
      this.rollback()
      throw error
    }
  }

  begin(label: string): void {
    if (this.locked) throw new Error('EDITOR_LOCKED：导出中编辑请走 transact() 入队')
    if (this.draft) throw new Error(`嵌套事务：${this.label} → ${label}`)
    this.label = label
    this.draft = structuredClone(this.committed) as unknown as DeepMutable<ProjectSpec>
  }

  mutate(fn: (draft: DeepMutable<ProjectSpec>) => void): void {
    if (!this.draft) throw new Error('mutate 必须在 begin/commit 之间')
    fn(this.draft)
  }

  commit(): ProjectSpec | null {
    if (!this.draft) return null
    const next = freezeSpec({ ...this.draft, revision: this.committed.revision + 1 }) as ProjectSpec
    const tags = diffSpec(this.committed, next)
    this.draft = null
    if (!(tags.length === 1 && tags[0] === 'uniform')) this.derived.invalidate(tags)
    this.committed = next
    for (const sub of this.subs) sub(next, tags)
    this.label = ''
    return next
  }

  rollback(): void {
    this.draft = null
    this.label = ''
  }

  subscribe(fn: (spec: ProjectSpec, tags: ImpactTag[]) => void): () => void {
    this.subs.add(fn)
    return () => this.subs.delete(fn)
  }

  setLocked(value: boolean): void {
    if (value) {
      this.commitPending()
      this.locked = true
    } else {
      this.locked = false
    }
  }

  commitPending(): void { if (this.draft) this.commit() }
  frozenSnapshot(): ProjectSpec { return this.committed }

  replayPending(): void {
    this.locked = false
    const queue = this.pendingEdits.splice(0)
    for (const edit of queue) edit()
  }
}
