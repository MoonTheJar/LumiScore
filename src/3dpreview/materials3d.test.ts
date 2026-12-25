import { describe, expect, it } from 'vitest'
import { baseColorOf, inkColorOf, isAnyPreset, isGlassPreset, makeBaseMaterial, PRESET_DEFS } from './materials3d'

describe('material preset fallback', () => {
  it('recognizes valid presets and rejects null/unknown/prototype keys', () => {
    expect(isAnyPreset('paper')).toBe(true)
    expect(isAnyPreset('metal')).toBe(true)
    expect(isAnyPreset('glass')).toBe(true)
    expect(isAnyPreset(null)).toBe(false)
    expect(isAnyPreset(undefined)).toBe(false)
    expect(isAnyPreset('unknown')).toBe(false)
    expect(isAnyPreset('toString')).toBe(false)
  })

  it('falls back to paper instead of throwing when preset is null or unknown', () => {
    expect(baseColorOf(null as never)).toBe(PRESET_DEFS.paper.base)
    expect(baseColorOf('unknown' as never)).toBe(PRESET_DEFS.paper.base)
    expect(inkColorOf(null as never)).toBe(PRESET_DEFS.paper.ink)
    expect(isGlassPreset(null as never)).toBe(false)
    expect(makeBaseMaterial(null as never)).toBeTruthy()
  })
})
