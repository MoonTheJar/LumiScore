import './fps-float.css'
import { bringToFront } from '../shell/layer'
import { canvasRect, clampIntoCanvas } from '../shell/dock'

const DOCK_KEY = 'lumiscore.float.fps.docked'
const POS_KEY = 'lumiscore.float.fps.pos'
const LONG_PRESS_MS = 420

export interface FpsControlHandle {
  root: HTMLElement
  setFps(fps: number): void
  setVisible(visible: boolean): void
  destroy(): void
}

function readDocked(): boolean {
  try { return localStorage.getItem(DOCK_KEY) !== '0' } catch { return true }
}

function readPos(): { x: number; y: number } | null {
  try {
    const raw = localStorage.getItem(POS_KEY)
    if (!raw) return null
    const pos = JSON.parse(raw) as { x?: unknown; y?: unknown }
    return typeof pos.x === 'number' && typeof pos.y === 'number' ? { x: pos.x, y: pos.y } : null
  } catch {
    return null
  }
}

function savePos(pos: { x: number; y: number }): void {
  try { localStorage.setItem(POS_KEY, JSON.stringify(pos)) } catch { /* noop */ }
}

export function createFpsControl(opts: {
  isVisible: () => boolean
  onOpenPerformance: () => void
}): FpsControlHandle {
  const root = document.createElement('div')
  root.className = 'sp-fps-dock'

  const link = document.createElement('button')
  link.type = 'button'
  link.className = 'sp-perf-link'
  link.textContent = '性能管理'
  link.addEventListener('click', opts.onOpenPerformance)

  const slot = document.createElement('button')
  slot.type = 'button'
  slot.className = 'sp-fps-slot'
  slot.textContent = '-- FPS'
  slot.title = '单击打开性能管理；长按拖出为悬浮帧率'
  slot.setAttribute('aria-label', '实时帧率，长按可拖出悬浮')

  root.append(link, slot)

  let float: HTMLDivElement | null = null
  let floatText: HTMLSpanElement | null = null
  let docked = readDocked()
  let visible = opts.isVisible()
  let fps = 0
  let pressTimer = 0
  let pressStart = { x: 0, y: 0 }
  let dragging = false
  let suppressClick = false
  let dragOffset = { x: 0, y: 0 }

  const paintFps = (): void => {
    const text = Number.isFinite(fps) && fps > 0 ? `${fps.toFixed(1)} FPS` : '-- FPS'
    slot.textContent = text
    if (floatText) floatText.textContent = text
  }

  const persistDocked = (): void => {
    try { localStorage.setItem(DOCK_KEY, docked ? '1' : '0') } catch { /* noop */ }
  }

  const dock = (): void => {
    docked = true
    persistDocked()
    float?.remove()
    float = null
    floatText = null
    dragging = false
    slot.hidden = !visible
  }

  const placeFloat = (x: number, y: number): void => {
    if (!float) return
    const pos = clampIntoCanvas({ x, y }, { w: float.offsetWidth, h: float.offsetHeight }, 8)
    float.style.left = `${Math.round(pos.x)}px`
    float.style.top = `${Math.round(pos.y)}px`
  }

  const ensureFloat = (): void => {
    if (float) return
    float = document.createElement('div')
    float.className = 'fps-float'
    float.dataset.noExport = 'true'
    float.setAttribute('role', 'status')
    float.setAttribute('aria-label', '实时帧率，双击归位')
    float.title = '拖动到场景窗的帧率位置或双击归位'
    floatText = document.createElement('span')
    floatText.className = 'fps-float__text'
    float.append(floatText)
    document.body.append(float)
    float.addEventListener('pointerdown', startFloatDrag)
    float.addEventListener('dblclick', dock)
    bringToFront(float)
    const r = slot.getBoundingClientRect()
    placeFloat(readPos()?.x ?? r.left, readPos()?.y ?? r.top)
    paintFps()
  }

  const startFloatDrag = (event: PointerEvent): void => {
    if (!float || event.button !== 0) return
    event.preventDefault()
    dragging = true
    const r = float.getBoundingClientRect()
    dragOffset = { x: event.clientX - r.left, y: event.clientY - r.top }
    bringToFront(float)
    window.addEventListener('pointermove', onFloatMove)
    window.addEventListener('pointerup', onFloatUp, { once: true })
    window.addEventListener('pointercancel', onFloatUp, { once: true })
  }

  const onFloatMove = (event: PointerEvent): void => {
    if (!dragging || !float) return
    placeFloat(event.clientX - dragOffset.x, event.clientY - dragOffset.y)
  }

  const onFloatUp = (): void => {
    window.removeEventListener('pointermove', onFloatMove)
    if (!dragging || !float) return
    dragging = false
    const r = float.getBoundingClientRect()
    const targets = [slot, link].map((el) => el.getBoundingClientRect())
    const overDock = targets.some((t) => t.width > 0 && t.height > 0 &&
      r.left < t.right + 12 && r.right > t.left - 12 && r.top < t.bottom + 12 && r.bottom > t.top - 12)
    if (overDock) dock()
    else {
      savePos({ x: r.left, y: r.top })
      window.dispatchEvent(new Event('lumi:fps-move'))
    }
  }

  const cancelPress = (): void => {
    window.clearTimeout(pressTimer)
    pressTimer = 0
  }

  slot.addEventListener('pointerdown', (event) => {
    if (!docked || event.button !== 0) return
    suppressClick = false
    pressStart = { x: event.clientX, y: event.clientY }
    cancelPress()
    pressTimer = window.setTimeout(() => {
      pressTimer = 0
      suppressClick = true
      docked = false
      persistDocked()
      ensureFloat()
      slot.hidden = true
      if (float) startFloatDrag(event)
    }, LONG_PRESS_MS)
  })
  slot.addEventListener('pointermove', (event) => {
    if (!pressTimer) return
    if (Math.hypot(event.clientX - pressStart.x, event.clientY - pressStart.y) > 6) cancelPress()
  })
  slot.addEventListener('pointerup', cancelPress)
  slot.addEventListener('pointercancel', cancelPress)
  slot.addEventListener('pointerleave', cancelPress)
  slot.addEventListener('click', () => {
    if (suppressClick) {
      suppressClick = false
      return
    }
    opts.onOpenPerformance()
  })

  if (!docked) {
    ensureFloat()
    slot.hidden = true
  }
  window.addEventListener('resize', () => {
    if (float) {
      const r = float.getBoundingClientRect()
      placeFloat(r.left, r.top)
    }
  })

  paintFps()
  slot.hidden = !visible || !docked
  const activeFloat = float as HTMLDivElement | null
  if (activeFloat) activeFloat.hidden = !visible

  return {
    root,
    setFps(value: number): void {
      fps = value
      paintFps()
    },
    setVisible(next: boolean): void {
      visible = next
      slot.hidden = !visible || !docked
      const activeFloat = float as HTMLDivElement | null
      if (activeFloat) activeFloat.hidden = !visible
    },
    destroy(): void {
      cancelPress()
      window.removeEventListener('pointermove', onFloatMove)
      float?.remove()
      root.remove()
    },
  }
}
