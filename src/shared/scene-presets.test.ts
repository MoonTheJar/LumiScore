import { describe, expect, it } from 'vitest'
import { loadBuiltinPresets, validatePreset } from './scene-presets'

const template = {
  mat: { score: { color: 0xffffff, roughness: 0.5 }, ground: { color: 0x111111 } },
  trailPct: 100,
  fx: { ringDur: 1, ringEnabled: true },
  renderMode: 'normal',
}

function preset(overrides: Record<string, unknown> = {}): unknown {
  return {
    schema: 'lumiscore.scene-presets',
    version: 1,
    id: 'qa',
    name: 'QA',
    base: { trailPct: 120 },
    controls: [],
    ...overrides,
  }
}

describe('scene preset validation', () => {
  it('rejects prototype-polluting keys anywhere in base', () => {
    const maliciousBase = JSON.parse('{"mat":{"__proto__":{"polluted":true}}}') as Record<string, unknown>
    const raw = preset({ base: maliciousBase })
    const result = validatePreset(raw, template as never)
    expect(result.preset).toBeNull()
    expect(result.errors.join('\n')).toContain('__proto__')
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
  })

  it('rejects wrong container and scalar types against the scene template', () => {
    const nullMat = validatePreset(preset({ base: { mat: null } }), template as never)
    expect(nullMat.preset).toBeNull()
    expect(nullMat.errors.join('\n')).toContain('mat')

    const wrongLeaf = validatePreset(preset({ base: { trailPct: '120' } }), template as never)
    expect(wrongLeaf.preset).toBeNull()
    expect(wrongLeaf.errors.join('\n')).toContain('trailPct')

    const expectedObject = validatePreset(preset({ base: { fx: 1 } }), template as never)
    expect(expectedObject.preset).toBeNull()
    expect(expectedObject.errors.join('\n')).toContain('fx')
  })

  it('rejects null string enums such as mat.*.preset while keeping nullable colors valid', () => {
    const presetTemplate = {
      mat: { score: { preset: 'paper', source: 'preset', color: 0xffffff }, ground: { preset: 'paper' } },
    }
    const nullPreset = validatePreset(
      preset({ base: { mat: { score: { preset: null } } } }),
      presetTemplate as never,
    )
    expect(nullPreset.preset).toBeNull()
    expect(nullPreset.errors.join('\n')).toContain('preset')

    const nullSource = validatePreset(
      preset({ base: { mat: { score: { source: null } } } }),
      presetTemplate as never,
    )
    expect(nullSource.preset).toBeNull()
    expect(nullSource.errors.join('\n')).toContain('source')

    const valid = validatePreset(
      preset({ base: { mat: { score: { preset: 'metal', color: null } } } }),
      presetTemplate as never,
    )
    expect(valid.preset).not.toBeNull()
  })

  it('rejects mapping to array coordinates and incompatible toggle values', () => {
    const slider = preset({
      controls: [{
        id: 'bad-to', name: 'Bad', type: 'slider', min: 0, max: 1, default: 0.5,
        bindings: [{ path: 'trailPct', to: ['x', 'y'] }],
      }],
    })
    const result = validatePreset(slider, template as never)
    expect(result.preset).toBeNull()
    expect(result.errors.join('\n')).toContain('to')

    const toggle = preset({
      controls: [{
        id: 'bad-toggle', name: 'Bad', type: 'toggle', default: true,
        bindings: [{ path: 'fx.ringEnabled', to: [false, 1] }],
      }],
    })
    const toggleResult = validatePreset(toggle, template as never)
    expect(toggleResult.preset).toBeNull()
  })

  it('accepts a palette id as the default color when the id is declared', () => {
    const raw = preset({
      controls: [{
        id: 'color', name: 'Color', type: 'color', default: { mode: 'preset', value: 'scene' },
        palette: [{ id: 'scene', name: 'Scene', value: '#ff0000' }],
        bindings: [{ path: 'mat.score.color' }],
      }],
    })
    const result = validatePreset(raw, template as never)
    expect(result.errors).toEqual([])
    expect(result.preset?.controls[0]?.default).toEqual({ mode: 'preset', value: 'scene' })
  })

  it('preserves the frozen flag and rejects non-boolean values', () => {
    const frozen = validatePreset(preset({ frozen: true }), template as never)
    expect(frozen.preset?.frozen).toBe(true)
    const normal = validatePreset(preset(), template as never)
    expect(normal.preset?.frozen).toBeUndefined()
    const bad = validatePreset(preset({ frozen: 'yes' }), template as never)
    expect(bad.preset).toBeNull()
    expect(bad.errors.join('\n')).toContain('frozen')
  })

  it('freezes all four built-in scene presets while keeping their data loaded', () => {
    const builtin = loadBuiltinPresets()
    expect(builtin.map((p) => p.id).sort()).toEqual([
      'lakeside-reflection',
      'moonlit-echo',
      'porcelain-morning',
      'walnut-nocturne',
    ])
    expect(builtin.every((p) => p.frozen === true)).toBe(true)
    expect(builtin.every((p) => Object.keys(p.base).length > 0)).toBe(true)
  })
})
