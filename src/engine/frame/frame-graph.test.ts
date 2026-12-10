import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { FrameGraph } from './frame-graph'

function harness() {
  const renderer = { setSize: vi.fn() } as unknown as THREE.WebGLRenderer
  const graph = new FrameGraph(renderer)
  const target = new THREE.WebGLRenderTarget(4, 4)
  return { renderer, graph, target }
}

describe('FrameGraph', () => {
  it('resizes registered targets and rejects changes while locked', () => {
    const { renderer, graph, target } = harness()
    graph.registerTarget('half', target, 0.5)
    graph.setSize(200, 100)
    expect(renderer.setSize).toHaveBeenCalledWith(200, 100, false)
    expect([target.width, target.height]).toEqual([100, 50])
    graph.lock(320, 180)
    expect([target.width, target.height]).toEqual([160, 90])
    expect(() => graph.setSize(640, 360)).toThrow('RT 已锁定')
    graph.unlock()
  })

  it('keeps fixed-size reflector targets unchanged', () => {
    const { graph, target } = harness()
    graph.registerTarget('reflector', target, 1, false)
    graph.setSize(200, 100)
    expect([target.width, target.height]).toEqual([4, 4])
  })

  it('drops world handles without disposing invalid GPU objects', () => {
    const { graph, target } = harness()
    const dispose = vi.spyOn(target, 'dispose')
    graph.registerTarget('bloom', target)
    graph.invalidateWorld()
    expect(graph.allTargets()).toEqual([])
    expect(dispose).not.toHaveBeenCalled()
  })
})
