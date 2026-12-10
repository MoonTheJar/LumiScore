import { getDevicePolicy } from '../shared/device-capabilities'

export type UiMode = 'rich' | 'native'
export type UiPreference = 'auto' | 'native' | 'rich'
export type UiControlType = 'select' | 'slider' | 'color' | 'dialog'

const MODE_KEY = 'lumiscore.uiMode'
const PREF_KEY = 'lumiscore.uiPreference'
const OVERRIDE_PREFIX = 'lumiscore.uiOverride.'

function supported(): boolean {
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function') return false
  if (typeof ResizeObserver === 'undefined') return false
  if (typeof matchMedia !== 'function') return false
  return (
    CSS.supports('selector(:has(*))') &&
    CSS.supports('color', 'color-mix(in srgb, red, blue)') &&
    CSS.supports('height', '100svh')
  )
}

function readPreference(): UiPreference {
  try {
    const query = new URLSearchParams(location.search).get('ui')
    if (query === 'auto' || query === 'native' || query === 'rich') return query
    const saved = localStorage.getItem(PREF_KEY) ?? localStorage.getItem(MODE_KEY)
    return saved === 'auto' || saved === 'native' || saved === 'rich' ? saved : 'auto'
  } catch {
    return 'auto'
  }
}

function resolve(pref: UiPreference, type?: UiControlType): UiMode {
  if (type) {
    try {
      const override = localStorage.getItem(OVERRIDE_PREFIX + type)
      if (override === 'native' || override === 'rich') return override
    } catch {
      // 无存储权限时继续使用全局偏好。
    }
  }
  if (pref === 'native' || pref === 'rich') return pref
  const suggestion = getDevicePolicy().uiSuggestion
  if (suggestion === 'native' || suggestion === 'rich') return suggestion
  return supported() ? 'rich' : 'native'
}

export function initUiMode(): UiMode {
  const pref = readPreference()
  document.documentElement.dataset.uiPref = pref
  const mode = resolve(pref)
  document.documentElement.dataset.uiMode = mode
  return mode
}

export function getUiPreference(): UiPreference {
  const pref = document.documentElement.dataset.uiPref
  return pref === 'native' || pref === 'rich' || pref === 'auto' ? pref : 'auto'
}

export function getUiMode(): UiMode {
  return document.documentElement.dataset.uiMode === 'native' ? 'native' : 'rich'
}

export function getControlUiMode(type: UiControlType): UiMode {
  return resolve(getUiPreference(), type)
}

export function getControlUiPreference(type: UiControlType): UiPreference {
  try {
    const override = localStorage.getItem(OVERRIDE_PREFIX + type)
    return override === 'native' || override === 'rich' ? override : 'auto'
  } catch {
    return 'auto'
  }
}

export function setUiPreference(pref: UiPreference): void {
  document.documentElement.dataset.uiPref = pref
  document.documentElement.dataset.uiMode = resolve(pref)
  try { localStorage.setItem(PREF_KEY, pref) } catch { /* 隐私模式下仍保留当前页面结果 */ }
}

export function setUiMode(mode: UiMode): void {
  setUiPreference(mode)
}

export function setControlUiMode(type: UiControlType, pref: UiPreference): void {
  try {
    if (pref === 'auto') localStorage.removeItem(OVERRIDE_PREFIX + type)
    else localStorage.setItem(OVERRIDE_PREFIX + type, pref)
  } catch {
    // 隐私模式下仅更新当前内存状态。
  }
  document.documentElement.dataset[`ui${type[0]!.toUpperCase()}${type.slice(1)}`] = resolve(getUiPreference(), type)
}

const surfaceState = new WeakMap<HTMLElement, { previous: HTMLElement | null; onKey?: (event: KeyboardEvent) => void }>()

function focusables(surface: HTMLElement): HTMLElement[] {
  return [...surface.querySelectorAll<HTMLElement>('button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
    .filter((node) => node.getClientRects().length > 0)
}

export function createUiSurface(id?: string): HTMLElement {
  if (getControlUiMode('dialog') === 'native' && typeof window.HTMLDialogElement === 'function') {
    const dialog = document.createElement('dialog')
    dialog.className = 'sh-modal'
    if (id) dialog.id = id
    return dialog
  }
  const wrap = document.createElement('div')
  wrap.className = 'sh-modal'
  if (id) wrap.id = id
  return wrap
}

export function showUiSurface(surface: HTMLElement): void {
  const previous = document.activeElement as HTMLElement | null
  if (surface.tagName === 'DIALOG' && 'showModal' in surface) {
    if (!surface.hasAttribute('open')) (surface as HTMLDialogElement).showModal()
    surfaceState.set(surface, { previous })
    return
  }
  surface.hidden = false
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Tab') return
    const list = focusables(surface)
    if (!list.length) return
    const first = list[0]!
    const last = list[list.length - 1]!
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }
  surface.addEventListener('keydown', onKey)
  surfaceState.set(surface, { previous, onKey })
  const target = surface.querySelector<HTMLElement>('[autofocus]') ?? focusables(surface)[0]
  target?.focus()
}

export function hideUiSurface(surface: HTMLElement): void {
  const state = surfaceState.get(surface)
  if (surface.tagName === 'DIALOG' && 'close' in surface) {
    if (surface.hasAttribute('open')) (surface as HTMLDialogElement).close()
  } else if (!surface.hidden) {
    // hidden=true 即使已经处于隐藏状态，浏览器也可能再次产生属性变更记录；
    // createModal 的 hidden MutationObserver 会再次调用本函数，重复赋值会形成
    // “观察 → 写 hidden → 再观察”的无限微任务循环（点叉后页面卡死）。
    surface.hidden = true
  }
  if (state?.onKey) surface.removeEventListener('keydown', state.onKey)
  surfaceState.delete(surface)
  if (state?.previous?.isConnected) state.previous.focus()
}
