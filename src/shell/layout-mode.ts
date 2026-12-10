export type LandscapeChrome = 'auto' | 'topbar' | 'rail'
export type EffectiveLayout = 'auto' | 'topbar' | 'rail'

const KEY = 'lumiscore.landscapeChrome'
const portraitMq = matchMedia('(max-aspect-ratio: 1/1)')
const ultraMq = matchMedia('(min-aspect-ratio: 2/1)')

export function getLandscapeChrome(): LandscapeChrome {
  try {
    const value = localStorage.getItem(KEY)
    return value === 'topbar' || value === 'rail' ? value : 'auto'
  } catch {
    return 'auto'
  }
}

export function getEffectiveLayout(): EffectiveLayout {
  if (portraitMq.matches) return 'auto'
  const pref = getLandscapeChrome()
  if (pref !== 'auto') return pref
  return ultraMq.matches ? 'rail' : 'topbar'
}

export function syncLandscapeLayout(): EffectiveLayout {
  const mode = getEffectiveLayout()
  document.documentElement.dataset.effectiveLayout = mode
  window.dispatchEvent(new CustomEvent('lumi:layout-mode', { detail: mode }))
  return mode
}

export function initLandscapeChrome(): LandscapeChrome {
  const mode = getLandscapeChrome()
  document.documentElement.dataset.landscapeChrome = mode
  syncLandscapeLayout()
  window.addEventListener('resize', syncLandscapeLayout)
  portraitMq.addEventListener('change', syncLandscapeLayout)
  ultraMq.addEventListener('change', syncLandscapeLayout)
  return mode
}

export function setLandscapeChrome(mode: LandscapeChrome): void {
  document.documentElement.dataset.landscapeChrome = mode
  try { localStorage.setItem(KEY, mode) } catch { /* noop */ }
  syncLandscapeLayout()
}
