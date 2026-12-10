import { describe, expect, it, vi } from 'vitest'
import { RecordingController } from './recording-controller'
import type { FrameGraph } from './frame-graph'
import type { TransactionalEditor } from './transaction'

function harness() {
  const editor = {
    setLocked: vi.fn(),
    replayPending: vi.fn(),
  } as unknown as TransactionalEditor
  const graph = {
    lock: vi.fn(),
    unlock: vi.fn(),
  } as unknown as FrameGraph
  return { editor, graph, controller: new RecordingController(editor, graph) }
}

describe('RecordingController', () => {
  it('locks input and render targets through the full recording lifecycle', () => {
    const { editor, graph, controller } = harness()
    controller.prewarm(1920, 1080)
    expect(editor.setLocked).toHaveBeenCalledWith(true)
    expect(graph.lock).toHaveBeenCalledWith(1920, 1080)
    controller.startCapture()
    controller.startFlush()
    controller.finish()
    expect(graph.unlock).toHaveBeenCalledOnce()
    expect(editor.replayPending).toHaveBeenCalledOnce()
    expect(controller.state).toBe('idle')
  })

  it('rejects out-of-order transitions', () => {
    const { controller } = harness()
    expect(() => controller.startCapture()).toThrow('RECORDING_STATE')
  })
})
