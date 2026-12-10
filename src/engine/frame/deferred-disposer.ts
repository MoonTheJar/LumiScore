import { FrameScope } from './frame-scope'

interface DisposeItem {
  atFrame: number
  world: number
  run: () => void
  tag: string
}

export class DeferredDisposer {
  private queue: DisposeItem[] = []
  private idleTimer = 0

  constructor(
    private frames: FrameScope,
    private getWorld: () => number,
    private delay = 3,
  ) {}

  defer(tag: string, run: () => void): void {
    if (FrameScope.active?.inFrame) throw new Error(`禁止帧中 dispose：${tag}`)
    this.queue.push({ atFrame: this.frames.frameIndex + this.delay, world: this.getWorld(), run, tag })
    this.scheduleIdleDrain()
  }

  drain(): void {
    if (FrameScope.active?.inFrame) {
      this.scheduleIdleDrain()
      return
    }
    const now = this.frames.frameIndex
    const world = this.getWorld()
    const keep: DisposeItem[] = []
    for (const item of this.queue) {
      if (item.world !== world) continue
      if (item.atFrame > now) {
        keep.push(item)
        continue
      }
      try {
        item.run()
      } catch (error) {
        console.error('dispose 失败', item.tag, error)
      }
    }
    this.queue = keep
    if (keep.length) this.scheduleIdleDrain()
  }

  private scheduleIdleDrain(): void {
    if (this.idleTimer) return
    this.idleTimer = window.setTimeout(() => {
      this.idleTimer = 0
      this.drain()
    }, 250)
  }

  get pending(): number { return this.queue.length }
}
