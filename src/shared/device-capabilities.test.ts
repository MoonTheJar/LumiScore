import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDevicePolicy, resetDeviceDetection, setCustomDprLimit, setCustomFpsLimit, setDeviceTier, setPerfMode, setRendererMode } from '../shared/device-capabilities'

describe('device capability policy', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    resetDeviceDetection()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('applies low-power limits in performance mode even on a manual high tier', () => {
    setDeviceTier(5)
    setPerfMode('performance')
    const policy = getDevicePolicy()
    expect(policy.tier).toBe(5)
    expect(policy.maxFps).toBe(30)
    expect(policy.maxDpr).toBe(1)
    expect(policy.bloom).toBe(false)
    expect(policy.water).toBe(false)
    expect(policy.exportMaxHeight).toBe(1080)
  })

  it('unlocks the high-tier budget in extreme mode', () => {
    setDeviceTier(5)
    setPerfMode('extreme')
    const policy = getDevicePolicy()
    expect(policy.maxFps).toBe(120)
    expect(policy.maxDpr).toBe(2)
    expect(policy.raytrace).toBe(true)
    expect(policy.exportMaxHeight).toBe(2160)
  })

  it('applies custom caps without exceeding the active policy', () => {
    setDeviceTier(5)
    setPerfMode('balanced')
    setCustomFpsLimit(45)
    setCustomDprLimit(1.1)
    const policy = getDevicePolicy()
    expect(policy.maxFps).toBe(45)
    expect(policy.maxDpr).toBe(1.1)
  })

  it('persists renderer choice and exposes it to the policy', () => {
    setRendererMode('cpu')
    expect(localStorage.getItem('lumiscore.rendererMode')).toBe('cpu')
    expect(getDevicePolicy().renderer).toBe('cpu')
  })
})
