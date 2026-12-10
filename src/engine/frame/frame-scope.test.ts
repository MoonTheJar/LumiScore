import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FrameScope } from './frame-scope'

afterEach(() => { FrameScope.active = null })

function harness() {
  const renderer = {
    info: { reset: vi.fn() },
    setRenderTarget: vi.fn(),
    autoClear: true,
    resetState: vi.fn(),
    getContext: () => ({ isContextLost: () => false }),
  } as unknown as THREE.WebGLRenderer
  const pass = { renderToScreen: true }
  const graph = {
    isLocked: false,
    hasActivePass: vi.fn(() => false),
    restoreRenderToScreen: vi.fn(),
  }
  const scope = new FrameScope(renderer, graph, () => 7)
  return { renderer, pass, graph, scope }
}

describe('FrameScope', () => {
  it('resets per-frame state and restores guards and pass state', () => {
    const { renderer, pass, graph, scope } = harness()
    scope.begin('preview')
    expect(scope.epoch).toBe(7)
    expect(renderer.info.reset).toHaveBeenCalledOnce()
    scope.guard(() => 1, () => {})
    scope.guard(() => pass.renderToScreen, (value) => { pass.renderToScreen = value })
    pass.renderToScreen = false
    scope.end()
    expect(pass.renderToScreen).toBe(true)
    expect(graph.restoreRenderToScreen).toHaveBeenCalledOnce()
    expect(FrameScope.active).toBeNull()
  })

  it('resets renderer state after an aborted frame', () => {
    const { renderer, scope } = harness()
    scope.begin('export')
    scope.abort('dangling-handle')
    scope.end()
    expect(renderer.resetState).toHaveBeenCalledOnce()
  })

  it('rolls back a failed begin so the next frame can start', () => {
    const { graph, scope } = harness()
    vi.mocked(graph.hasActivePass).mockReturnValueOnce(true)
    expect(() => scope.begin('bad')).toThrow('上一帧有未闭合的 render pass')
    expect(scope.inFrame).toBe(false)
    expect(FrameScope.active).toBeNull()
    expect(() => scope.begin('good')).not.toThrow()
    scope.end()
  })

  it('rejects reentrant frames', () => {
    const { scope } = harness()
    scope.begin('outer')
    expect(() => scope.begin('inner')).toThrow('FrameScope 重入')
    scope.end()
  })
})
