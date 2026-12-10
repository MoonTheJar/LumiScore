export type DeviceTier = 1 | 2 | 3 | 4 | 5
export type PerfMode = 'performance' | 'balanced' | 'extreme'
export type RendererMode = 'auto' | 'gpu' | 'cpu'
export type UiControlType = 'select' | 'slider' | 'color' | 'dialog'

export interface DeviceInfo {
  tier: DeviceTier
  cores: number
  memory: number
  dpr: number
  webgl: 0 | 1 | 2
  renderer: string
  software: boolean
  mobile: boolean
  maxTexture: number
}

export interface DevicePolicy {
  tier: DeviceTier
  detectedTier: DeviceTier
  mode: PerfMode
  renderer: RendererMode
  maxFps: number
  maxDpr: number
  bloom: boolean
  water: boolean
  raytrace: boolean
  particles: number
  trailPct: number
  exportMaxFps: number
  exportMaxHeight: number
  scoreBatch: number
  warmup: 'on-demand' | 'idle' | 'immediate'
  uiSuggestion: 'native' | 'auto' | 'rich'
}

const TIER_KEY = 'lumiscore.deviceTier'
const MODE_KEY = 'lumiscore.perfMode'
const RENDERER_KEY = 'lumiscore.rendererMode'
const FPS_KEY = 'lumiscore.customFpsLimit'
const DPR_KEY = 'lumiscore.customDprLimit'
const POLICY_EVENT = 'lumi:device-policy'

let cachedInfo: DeviceInfo | null = null

function clampTier(value: unknown): DeviceTier | null {
  const n = Number(value)
  return n >= 1 && n <= 5 ? n as DeviceTier : null
}

function readPref<T extends string>(key: string, values: readonly T[]): T | null {
  try {
    const value = localStorage.getItem(key)
    return values.includes(value as T) ? value as T : null
  } catch {
    return null
  }
}

function readPositive(key: string): number | null {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null || raw.trim() === '') return null
    const value = Number(raw)
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

export function detectDevice(): DeviceInfo {
  if (cachedInfo) return cachedInfo
  const nav = navigator as Navigator & { deviceMemory?: number }
  const cores = navigator.hardwareConcurrency ?? 4
  const memory = nav.deviceMemory ?? 4
  const dpr = window.devicePixelRatio || 1
  const mobile = /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || matchMedia('(pointer: coarse)').matches
  let webgl: 0 | 1 | 2 = 0
  let renderer = 'unavailable'
  let software = true
  let maxTexture = 0
  try {
    const canvas = document.createElement('canvas')
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl') as WebGLRenderingContext | null
    if (gl) {
      webgl = 'drawBuffers' in gl ? 2 : 1
      const ext = gl.getExtension('WEBGL_debug_renderer_info')
      renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER))
      software = /swiftshader|llvmpipe|software|basic render|microsoft.*render/i.test(renderer)
      maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE)
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    }
  } catch {
    webgl = 0
  }

  let tier: DeviceTier
  if (!webgl) tier = 1
  else if (software || cores <= 2 || memory <= 2) tier = 2
  else if (cores <= 4 || memory <= 4 || webgl === 1) tier = 2
  else if (cores >= 16 && memory >= 16 && maxTexture >= 16384 && !mobile) tier = 5
  else if (cores >= 8 && memory >= 8 && webgl === 2) tier = 4
  else tier = 3

  cachedInfo = { tier, cores, memory, dpr, webgl, renderer, software, mobile, maxTexture }
  return cachedInfo
}

const BASE_POLICY: Record<DeviceTier, Omit<DevicePolicy, 'detectedTier' | 'mode' | 'renderer'>> = {
  1: { tier: 1, maxFps: 30, maxDpr: 1, bloom: false, water: false, raytrace: false, particles: 0, trailPct: 0, exportMaxFps: 24, exportMaxHeight: 720, scoreBatch: 1, warmup: 'on-demand', uiSuggestion: 'native' },
  2: { tier: 2, maxFps: 30, maxDpr: 1, bloom: true, water: false, raytrace: false, particles: 8, trailPct: 50, exportMaxFps: 30, exportMaxHeight: 1080, scoreBatch: 1, warmup: 'idle', uiSuggestion: 'native' },
  3: { tier: 3, maxFps: 60, maxDpr: 1.25, bloom: true, water: true, raytrace: false, particles: 12, trailPct: 100, exportMaxFps: 60, exportMaxHeight: 1080, scoreBatch: 2, warmup: 'idle', uiSuggestion: 'auto' },
  4: { tier: 4, maxFps: 60, maxDpr: 1.5, bloom: true, water: true, raytrace: true, particles: 24, trailPct: 375, exportMaxFps: 60, exportMaxHeight: 1440, scoreBatch: 4, warmup: 'immediate', uiSuggestion: 'rich' },
  5: { tier: 5, maxFps: 120, maxDpr: 2, bloom: true, water: true, raytrace: true, particles: 32, trailPct: 500, exportMaxFps: 60, exportMaxHeight: 2160, scoreBatch: 4, warmup: 'immediate', uiSuggestion: 'rich' },
}

export function getRendererMode(): RendererMode {
  const saved = readPref(RENDERER_KEY, ['auto', 'gpu', 'cpu'] as const)
  if (saved) return saved
  try {
    const surf = JSON.parse(localStorage.getItem('lumiscore.surf3d') ?? '{}') as { device?: RendererMode }
    return surf.device === 'gpu' || surf.device === 'cpu' ? surf.device : 'auto'
  } catch {
    return 'auto'
  }
}

export function getDevicePolicy(): DevicePolicy {
  const info = detectDevice()
  const manualTier = clampTier(readPref(TIER_KEY, ['1', '2', '3', '4', '5']))
  const tier = manualTier ?? info.tier
  const mode = readPref(MODE_KEY, ['performance', 'balanced', 'extreme'] as const) ?? 'balanced'
  const renderer = getRendererMode()
  const base = { ...BASE_POLICY[tier], detectedTier: info.tier, mode, renderer }
  let policy: DevicePolicy
  if (mode === 'performance') {
    policy = {
      ...base,
      maxFps: Math.min(30, base.maxFps),
      maxDpr: 1,
      bloom: false,
      water: false,
      raytrace: false,
      particles: 0,
      trailPct: Math.min(50, base.trailPct),
      exportMaxFps: Math.min(30, base.exportMaxFps),
      exportMaxHeight: Math.min(1080, base.exportMaxHeight),
      scoreBatch: Math.min(2, base.scoreBatch),
      uiSuggestion: 'native',
    }
  } else if (mode === 'extreme') {
    policy = {
      ...base,
      maxFps: tier >= 4 ? 120 : 60,
      maxDpr: Math.min(2, base.maxDpr + 0.25),
      bloom: tier >= 2,
      water: tier >= 3,
      raytrace: tier >= 4,
      particles: Math.max(8, base.particles),
      trailPct: tier >= 4 ? 500 : Math.min(100, base.trailPct),
      exportMaxFps: tier >= 3 ? 60 : base.exportMaxFps,
      exportMaxHeight: tier >= 4 ? 2160 : base.exportMaxHeight,
    }
  } else {
    policy = base
  }
  const customFps = readPositive(FPS_KEY)
  const customDpr = readPositive(DPR_KEY)
  if (customFps !== null) policy.maxFps = Math.max(1, Math.min(policy.maxFps, Math.round(customFps)))
  if (customDpr !== null) policy.maxDpr = Math.max(0.5, Math.min(policy.maxDpr, customDpr))
  return policy
}

export function initDevicePolicy(): DevicePolicy {
  const policy = getDevicePolicy()
  applyDevicePolicy(policy)
  return policy
}

export function applyDevicePolicy(policy = getDevicePolicy()): DevicePolicy {
  const root = document.documentElement
  root.dataset.deviceTier = String(policy.tier)
  root.dataset.perfMode = policy.mode
  root.dataset.rendererMode = policy.renderer
  window.dispatchEvent(new CustomEvent<DevicePolicy>(POLICY_EVENT, { detail: policy }))
  return policy
}

export function setDeviceTier(tier: DeviceTier | null): void {
  try { tier === null ? localStorage.removeItem(TIER_KEY) : localStorage.setItem(TIER_KEY, String(tier)) } catch { /* noop */ }
  applyDevicePolicy()
}

export function setPerfMode(mode: PerfMode): void {
  try { localStorage.setItem(MODE_KEY, mode) } catch { /* noop */ }
  applyDevicePolicy()
}

export function setCustomFpsLimit(fps: number | null): void {
  try {
    if (fps === null || !Number.isFinite(fps) || fps <= 0) localStorage.removeItem(FPS_KEY)
    else localStorage.setItem(FPS_KEY, String(Math.round(fps)))
  } catch { /* noop */ }
  applyDevicePolicy()
}

export function setCustomDprLimit(dpr: number | null): void {
  try {
    if (dpr === null || !Number.isFinite(dpr) || dpr <= 0) localStorage.removeItem(DPR_KEY)
    else localStorage.setItem(DPR_KEY, String(dpr))
  } catch { /* noop */ }
  applyDevicePolicy()
}

export function setRendererMode(mode: RendererMode): void {
  try {
    localStorage.setItem(RENDERER_KEY, mode)
    const surf = JSON.parse(localStorage.getItem('lumiscore.surf3d') ?? '{}') as Record<string, unknown>
    localStorage.setItem('lumiscore.surf3d', JSON.stringify({ ...surf, device: mode }))
  } catch { /* noop */ }
  applyDevicePolicy()
}

export function subscribeDevicePolicy(cb: (policy: DevicePolicy) => void): () => void {
  const listener = (event: Event): void => cb((event as CustomEvent<DevicePolicy>).detail)
  window.addEventListener(POLICY_EVENT, listener)
  return () => window.removeEventListener(POLICY_EVENT, listener)
}

export function resetDeviceDetection(): DeviceInfo {
  cachedInfo = null
  return detectDevice()
}

export function tierLabel(tier: DeviceTier, locale = 'zh-CN'): string {
  const labels = {
    1: ['生存', 'Survival'],
    2: ['入门', 'Entry'],
    3: ['均衡', 'Balanced'],
    4: ['高性能', 'High'],
    5: ['极致', 'Ultra'],
  } as const
  return labels[tier][locale === 'en' ? 1 : 0]
}
