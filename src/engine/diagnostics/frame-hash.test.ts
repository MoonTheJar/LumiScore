import { describe, expect, it } from 'vitest'
import { compareSceneStates, hashSceneState } from './frame-hash'

describe('hashSceneState', () => {
  it('returns a deterministic eight-digit lowercase FNV-1a hash', () => {
    const state = {
      frameIndex: 12,
      camera: { rot: [0, 1, 0] },
      visibility: new Uint8Array([1, 0, 1]),
    }
    const hash = hashSceneState(state)
    expect(hash).toMatch(/^[0-9a-f]{8}$/)
    expect(hashSceneState(state)).toBe(hash)
  })

  it('ignores object key order at every nesting level', () => {
    const a = {
      frameIndex: 3,
      camera: { focusX: 1, rot: [0, 2, 0] },
      balls: [{ id: 'ball-1', position: [1, 2, 3] }],
    }
    const b = {
      balls: [{ position: [1, 2, 3], id: 'ball-1' }],
      camera: { rot: [0, 2, 0], focusX: 1 },
      frameIndex: 3,
    }
    expect(hashSceneState(a)).toBe(hashSceneState(b))
    expect(compareSceneStates(a, b)).toEqual({ equal: true })
  })

  it('hashes typed arrays by numeric value, independent of their backing buffer', () => {
    const floatBuffer = new Float32Array([99, 0.25, -1.5, NaN, Infinity, 88])
    const byteBuffer = new Uint8Array([9, 0, 128, 255, 8])
    const a = {
      floats: floatBuffer.subarray(1, 5),
      bytes: byteBuffer.subarray(1, 4),
    }
    const b = {
      bytes: new Uint8Array([0, 128, 255]),
      floats: new Float32Array([0.25, -1.5, NaN, Infinity]),
    }
    expect(hashSceneState(a)).toBe(hashSceneState(b))
    expect(compareSceneStates(a, b)).toEqual({ equal: true })
    expect(hashSceneState({ values: new Float32Array([1, 2]) })).not.toBe(
      hashSceneState({ values: new Uint8Array([1, 2]) }),
    )
  })

  it('preserves undefined and special numeric values without JSON collisions', () => {
    const a = { optional: undefined, values: [NaN, Infinity, -Infinity] }
    const b = { values: [NaN, Infinity, -Infinity], optional: undefined }
    expect(hashSceneState(a)).toBe(hashSceneState(b))
    expect(compareSceneStates(a, b)).toEqual({ equal: true })
    expect(hashSceneState({ optional: undefined })).not.toBe(hashSceneState({}))
    expect(hashSceneState([undefined])).not.toBe(hashSceneState([null]))
    expect(hashSceneState(NaN)).not.toBe(hashSceneState(null))
    expect(hashSceneState(Infinity)).not.toBe(hashSceneState(-Infinity))
  })
})

describe('compareSceneStates', () => {
  it('finds the first nested difference using sorted object keys and array indexes', () => {
    const a = {
      trails: [{ positions: new Float32Array([1, 2, 3]) }],
      camera: { rot: [0, 0, 0], focusX: 4 },
      frameIndex: 8,
    }
    const b = {
      frameIndex: 8,
      camera: { focusX: 4, rot: [0, 0.25, 0] },
      trails: [{ positions: new Float32Array([1, 9, 3]) }],
    }
    expect(compareSceneStates(a, b)).toEqual({ equal: false, firstDiffPath: '$.camera.rot[1]' })
  })

  it('reports typed-array element and length differences', () => {
    expect(
      compareSceneStates(
        { lights: { elemLit: new Uint8Array([0, 1, 2]) } },
        { lights: { elemLit: new Uint8Array([0, 1, 3]) } },
      ),
    ).toEqual({ equal: false, firstDiffPath: '$.lights.elemLit[2]' })
    expect(
      compareSceneStates(
        { positions: new Float32Array([1, 2]) },
        { positions: new Float32Array([1, 2, 3]) },
      ),
    ).toEqual({ equal: false, firstDiffPath: '$.positions[2]' })
    expect(
      compareSceneStates(
        { values: new Float32Array([1, 2]) },
        { values: new Uint8Array([1, 2]) },
      ),
    ).toEqual({ equal: false, firstDiffPath: '$.values' })
  })

  it('distinguishes missing keys, undefined values, and array lengths', () => {
    expect(compareSceneStates({ optional: undefined }, {})).toEqual({
      equal: false,
      firstDiffPath: '$.optional',
    })
    expect(compareSceneStates({ optional: 1 }, { optional: undefined })).toEqual({
      equal: false,
      firstDiffPath: '$.optional',
    })
    expect(compareSceneStates([1], [1, undefined])).toEqual({ equal: false, firstDiffPath: '$[1]' })
  })

  it('uses the root path and quotes object keys that are not identifiers', () => {
    expect(compareSceneStates(1, 2)).toEqual({ equal: false, firstDiffPath: '$' })
    expect(compareSceneStates({ 'a.b': 1 }, { 'a.b': 2 })).toEqual({
      equal: false,
      firstDiffPath: '$["a.b"]',
    })
  })
})
