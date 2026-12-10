import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeferredDisposer } from './deferred-disposer'
import { FrameScope } from './frame-scope'

afterEach(() => {
  FrameScope.active = null
  vi.useRealTimers()
})

function harness(delay = 3) {
  const frames = { frameIndex: 0 } as FrameScope
  let world = 0
  const disposer = new DeferredDisposer(frames, () => world, delay)
  return { frames, disposer, setWorld: (value: number) => { world = value } }
}

describe('DeferredDisposer', () => {
  it('waits for the frame delay and disposes once', () => {
    vi.useFakeTimers()
    const { frames, disposer } = harness()
    const dispose = vi.fn()
    disposer.defer('geometry', dispose)
    disposer.drain()
    expect(dispose).not.toHaveBeenCalled()
    frames.frameIndex = 3
    disposer.drain()
    disposer.drain()
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('drops resources from an old world without disposing them', () => {
    const { frames, disposer, setWorld } = harness()
    const dispose = vi.fn()
    disposer.defer('old-world', dispose)
    setWorld(1)
    frames.frameIndex = 10
    disposer.drain()
    expect(dispose).not.toHaveBeenCalled()
    expect(disposer.pending).toBe(0)
  })

  it('rejects disposal requests during a frame', () => {
    const { disposer } = harness()
    FrameScope.active = { inFrame: true } as FrameScope
    expect(() => disposer.defer('bad', () => {})).toThrow('禁止帧中 dispose')
  })
})
