import * as THREE from 'three'

export interface RTDesc {
  key: string
  scale: number
  type: THREE.TextureDataType
  colorSpace: THREE.ColorSpace
  depth: boolean
  samples: number
  resize?: boolean
}

export class FrameGraph {
  private targets = new Map<string, THREE.WebGLRenderTarget>()
  private desc = new Map<string, RTDesc>()
  private reads = new Set<THREE.Texture>()
  private passes: Array<{ renderToScreen: boolean }> = []
  private resizeCallbacks = new Set<(w: number, h: number) => void>()
  private locked: { w: number; h: number } | null = null
  activePass: unknown = null

  constructor(private renderer: THREE.WebGLRenderer) {}

  replaceRenderer(renderer: THREE.WebGLRenderer): void {
    if (this.activePass) throw new Error('渲染中禁止替换 renderer')
    this.renderer = renderer
  }

  invalidateWorld(): void {
    if (this.activePass) throw new Error('渲染中禁止失效 world')
    this.targets.clear()
    this.desc.clear()
    this.passes.length = 0
    this.activePass = null
  }

  get isLocked(): boolean { return this.locked !== null }

  allTargets(): THREE.WebGLRenderTarget[] { return [...this.targets.values()] }

  registerTarget(key: string, target: THREE.WebGLRenderTarget, scale = 1, resize = true): void {
    this.targets.set(key, target)
    this.desc.set(key, {
      key,
      scale,
      type: target.texture.type,
      colorSpace: target.texture.colorSpace as THREE.ColorSpace,
      depth: target.depthBuffer,
      samples: target.samples,
      resize,
    })
  }

  acquire(desc: RTDesc): THREE.WebGLRenderTarget {
    this.desc.set(desc.key, desc)
    const existing = this.targets.get(desc.key)
    if (existing) {
      if (
        existing.texture.type !== desc.type ||
        existing.texture.colorSpace !== desc.colorSpace ||
        existing.depthBuffer !== desc.depth ||
        existing.samples !== desc.samples
      ) throw new Error(`RT_DESC_MISMATCH：${desc.key}`)
      return existing
    }
    const target = new THREE.WebGLRenderTarget(1, 1, {
      type: desc.type,
      colorSpace: desc.colorSpace,
      depthBuffer: desc.depth,
      stencilBuffer: false,
      samples: desc.samples,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    })
    target.texture.name = desc.key
    this.targets.set(desc.key, target)
    return target
  }

  reconfigure(desc: RTDesc, defer: (tag: string, run: () => void) => void): void {
    if (this.locked) throw new Error('RT 已锁定，拒绝 reconfigure')
    const old = this.targets.get(desc.key)
    if (old) defer(`rt:${desc.key}`, () => old.dispose())
    this.targets.delete(desc.key)
    this.desc.delete(desc.key)
    this.desc.set(desc.key, desc)
  }

  bindRead(texture: THREE.Texture): void { this.reads.add(texture) }
  unbindRead(texture: THREE.Texture): void { this.reads.delete(texture) }
  clearReads(): void { this.reads.clear() }
  assertNoFeedback(target: THREE.WebGLRenderTarget | null): void {
    if (target && this.reads.has(target.texture))
      throw new Error(`FEEDBACK_LOOP：${target.texture.name}`)
  }

  registerPass(pass: { renderToScreen: boolean }): void {
    if (!this.passes.includes(pass)) this.passes.push(pass)
  }
  beginPass(pass: object): void {
    if (this.activePass) throw new Error('render pass 重入')
    this.activePass = pass
  }
  endPass(pass: object): void {
    if (this.activePass !== pass) throw new Error('render pass 未按栈闭合')
    this.activePass = null
  }
  registerResize(callback: (w: number, h: number) => void): void { this.resizeCallbacks.add(callback) }
  hasActivePass(): boolean { return this.activePass !== null }
  restoreRenderToScreen(): void {
    for (const pass of this.passes) pass.renderToScreen = false
  }

  setSize(w: number, h: number): void {
    if (this.locked) throw new Error(`RT 已锁定，拒绝 setSize ${w}x${h}`)
    this.setSizeInternal(w, h)
  }

  lock(w: number, h: number): void {
    this.locked = { w, h }
    this.setSizeInternal(w, h)
  }

  unlock(): void { this.locked = null }

  private setSizeInternal(w: number, h: number): void {
    this.renderer.setSize(w, h, false)
    for (const [key, target] of this.targets) {
      const desc = this.desc.get(key)
      if (!desc || desc.resize === false) continue
      target.setSize(Math.max(1, Math.floor(w * desc.scale)), Math.max(1, Math.floor(h * desc.scale)))
    }
    for (const callback of this.resizeCallbacks) callback(w, h)
  }

  disposeAll(): void {
    for (const target of this.targets.values()) target.dispose()
    this.targets.clear()
    this.desc.clear()
  }
}
