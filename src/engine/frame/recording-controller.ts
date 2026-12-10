import type { FrameGraph } from './frame-graph'
import type { TransactionalEditor } from './transaction'

export type RecordingState = 'idle' | 'prewarm' | 'capturing' | 'flushing'

export class RecordingController {
  state: RecordingState = 'idle'

  constructor(
    private editor: TransactionalEditor,
    private graph: FrameGraph,
  ) {}

  prewarm(width: number, height: number): void {
    this.assert('idle')
    this.editor.setLocked(true)
    try {
      this.graph.lock(width, height)
      this.state = 'prewarm'
    } catch (error) {
      this.editor.setLocked(false)
      throw error
    }
  }

  startCapture(): void {
    this.assert('prewarm')
    this.state = 'capturing'
  }

  startFlush(): void {
    this.assert('capturing')
    this.state = 'flushing'
  }

  finish(): void {
    if (this.state === 'idle') return
    try {
      this.graph.unlock()
      this.editor.setLocked(false)
      this.editor.replayPending()
    } finally {
      this.state = 'idle'
    }
  }

  private assert(expected: RecordingState): void {
    if (this.state !== expected) throw new Error(`RECORDING_STATE：${this.state} != ${expected}`)
  }
}
