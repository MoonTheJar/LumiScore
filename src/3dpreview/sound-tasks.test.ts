import { describe, expect, it } from 'vitest'
import { SoundTaskRunner, type SoundTaskState } from './sound-tasks'

interface Meta {
  target: string
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeHarness() {
  const states: SoundTaskState<Meta>[] = []
  const committed: string[] = []
  const disposed: string[] = []
  let released = 0
  let alive = true
  let commitOk = true
  return {
    states,
    committed,
    disposed,
    setAlive: (v: boolean) => { alive = v },
    setCommitOk: (v: boolean) => { commitOk = v },
    get released() { return released },
    opts(key: string, target: string, p: Promise<string>, initialTarget = 'old') {
      return {
        key,
        meta: { target },
        initialPhase: 'download' as const,
        isAlive: () => alive,
        onUpdate: (s: SoundTaskState<Meta>) => { states.push(s) },
        build: async (_isCurrent: () => boolean, _onDetail: (d: never) => void) => ({
          value: await p,
          meta: { target },
        }),
        commit: (value: string) => {
          if (!commitOk) return false
          committed.push(value)
          return true
        },
        releaseOld: () => { released += 1 },
        dispose: (value: string) => { disposed.push(value) },
      }
    },
  }
}

describe('SoundTaskRunner', () => {
  it('latest-wins: slow A resolving after fast B is disposed and never committed', async () => {
    const h = makeHarness()
    const runner = new SoundTaskRunner()
    const a = deferred<string>()
    const b = deferred<string>()

    const runA = runner.run(h.opts('t0', 'A', a.promise))
    const runB = runner.run(h.opts('t0', 'B', b.promise))

    b.resolve('inst-B')
    await runB
    a.resolve('inst-A')
    await runA

    expect(h.committed).toEqual(['inst-B'])
    expect(h.disposed).toEqual(['inst-A'])
    expect(h.released).toBe(1)
    const last = h.states[h.states.length - 1]!
    expect(last.loading).toBe(false)
    expect(last.error).toBeNull()
    expect(last.meta.target).toBe('B')
  })

  it('keeps current sound meta and records error without rejecting when build fails', async () => {
    const h = makeHarness()
    const runner = new SoundTaskRunner()
    await expect(runner.run(h.opts('t0', 'bad-sf', Promise.reject(new Error('network down')), 'piano'))).resolves.toBeUndefined()

    expect(h.committed).toEqual([])
    expect(h.released).toBe(0)
    expect(h.disposed).toEqual([])
    const last = h.states[h.states.length - 1]!
    expect(last.loading).toBe(false)
    expect(last.error).toBe('network down')
    expect(last.meta.target).toBe('bad-sf')
  })

  it('disposes without commit when cancelled, disposed, or commit returns false', async () => {
    const h = makeHarness()
    const runner = new SoundTaskRunner()
    const a = deferred<string>()
    const runA = runner.run(h.opts('t0', 'A', a.promise))
    runner.cancelAll()
    a.resolve('inst-A')
    await runA
    expect(h.committed).toEqual([])
    expect(h.disposed).toEqual(['inst-A'])

    const b = deferred<string>()
    const runB = runner.run(h.opts('t1', 'B', b.promise))
    h.setAlive(false)
    b.resolve('inst-B')
    await runB
    expect(h.committed).toEqual([])
    expect(h.disposed).toEqual(['inst-A', 'inst-B'])

    h.setAlive(true)
    h.setCommitOk(false)
    await runner.run(h.opts('t2', 'C', Promise.resolve('inst-C')))
    expect(h.committed).toEqual([])
    expect(h.disposed).toEqual(['inst-A', 'inst-B', 'inst-C'])
  })

  it('throttles tiny progress deltas while emitting phase changes and completion', async () => {
    const states: SoundTaskState<Meta>[] = []
    const runner = new SoundTaskRunner()
    await runner.run({
      key: 't0',
      meta: { target: 'online' },
      initialPhase: 'download',
      isAlive: () => true,
      onUpdate: (s) => states.push(s),
      build: async (_isCurrent, onDetail) => {
        onDetail({ phase: 'download', ratio: 0.001, loaded: 1, total: 1000 })
        onDetail({ phase: 'download', ratio: 0.002, loaded: 2, total: 1000 })
        onDetail({ phase: 'download', ratio: 0.02, loaded: 20, total: 1000 })
        onDetail({ phase: 'decode', ratio: 0.001, loaded: 1, total: 10 })
        onDetail({ phase: 'decode', ratio: 0.001, loaded: 1, total: 10 })
        onDetail({ phase: 'decode', ratio: 1, loaded: 10, total: 10 })
        return { value: 'ok', meta: { target: 'online' } }
      },
      commit: () => true,
      releaseOld: () => undefined,
      dispose: () => undefined,
    })
    const loadingUpdates = states.filter((s) => s.loading)
    expect(loadingUpdates.map((s) => [s.phase, s.progress])).toEqual([
      ['download', 0],
      ['download', 0.02],
      ['decode', 0.001],
      ['decode', 1],
    ])
  })
})
