import * as THREE from 'three'

export interface FrameGraphLike {
  isLocked: boolean
  hasActivePass(): boolean
  restoreRenderToScreen(): void
}

export class FrameScope {
  inFrame = false
  frameIndex = -1
  epoch = 0
  aborted: string | null = null
  onEnd?: (frame: number, abort: string | null) => void
  private guards: Array<() => void> = []

  constructor(
    private renderer: THREE.WebGLRenderer,
    private graph: FrameGraphLike,
    private getEpoch: () => number,
  ) {}

  static active: FrameScope | null = null

  replaceRenderer(renderer: THREE.WebGLRenderer): void {
    if (this.inFrame) throw new Error('渲染中禁止替换 renderer')
    this.renderer = renderer
  }

  begin(tag: string, frameIndex = this.frameIndex + 1): void {
    if (this.inFrame) throw new Error(`FrameScope 重入：${tag}`)
    this.inFrame = true
    try {
      this.frameIndex = frameIndex
      this.epoch = this.getEpoch()
      this.aborted = null
      FrameScope.active = this
      this.renderer.info.reset()
      this.renderer.setRenderTarget(null)
      if (!this.renderer.autoClear) throw new Error('renderer.autoClear 必须为 true')
      if (this.graph.hasActivePass()) throw new Error('上一帧有未闭合的 render pass')
    } catch (error) {
      this.guards.length = 0
      this.inFrame = false
      FrameScope.active = null
      throw error
    }
  }

  guard<T>(save: () => T, set: (value: T) => void): T {
    const old = save()
    this.guards.push(() => set(old))
    return old
  }

  abort(reason: string): void {
    this.aborted = reason
    console.error('[frame.abort]', this.frameIndex, reason)
  }

  resetFrameIndex(frameIndex: number): void {
    this.frameIndex = frameIndex
  }

  end(): void {
    try {
      this.renderer.setRenderTarget(null)
      this.graph.restoreRenderToScreen()
      for (let i = this.guards.length - 1; i >= 0; i--) this.guards[i]!()
      if (this.aborted) this.renderer.resetState()
      if (this.renderer.getContext().isContextLost()) this.abort('context-lost')
    } finally {
      this.guards.length = 0
      this.inFrame = false
      FrameScope.active = null
      this.onEnd?.(this.frameIndex, this.aborted)
    }
  }
}

if (typeof window !== 'undefined') {
  Object.defineProperty(window, '__frameScope', {
    configurable: true,
    get: () => FrameScope.active,
  })
}
