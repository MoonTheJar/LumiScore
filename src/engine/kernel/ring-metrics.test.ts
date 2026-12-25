import { describe, expect, it } from 'vitest'
import { RING_DISCARD_ALPHA, RING_SHADER_MIN_WIDTH, ringMetrics } from './ring-metrics'

function tailOf(alpha: number, soft: number): number {
  return alpha > RING_DISCARD_ALPHA
    ? Math.pow(Math.max(0, -2 * Math.log(RING_DISCARD_ALPHA / alpha)), 1 / soft) * 1.08
    : 0
}

function expectNoClipping(m: ReturnType<typeof ringMetrics>, alpha: number): void {
  expect(Number.isFinite(m.half)).toBe(true)
  expect(m.half).toBeGreaterThan(0)
  expect(m.soft).toBeGreaterThanOrEqual(1)
  expect(m.soft).toBeLessThanOrEqual(8)
  expect(m.uW).toBeGreaterThanOrEqual(RING_SHADER_MIN_WIDTH - 1e-12)
  expect(m.uR).toBeCloseTo(m.radius / m.half)
  // 与 shader 一致：实际归一化带宽是 max(uW, 0.002)，对应实际带宽 m.width（已保证 >= 0.002*half）
  const visibleTail = m.radius + m.width * tailOf(alpha, m.soft)
  expect(visibleTail).toBeLessThanOrEqual(m.half + 1e-9)
}

describe('ringMetrics', () => {
  it('covers the visible gaussian tail across the whole lifecycle with default params', () => {
    for (const ease of [0, 0.2, 0.5, 0.8, 1]) {
      for (const alpha of [1, 0.5, 0.1, 0.01, 0.003]) {
        const m = ringMetrics({
          r0: 0.5, spread: 3.2, width: 0.35, wave: 0, ease, soft: 2, alpha, staffSpace: 1,
        })
        expectNoClipping(m, alpha)
      }
    }
  })

  it('never clips under extreme or malformed parameters', () => {
    const cases = [
      { r0: 0.5, spread: 1e9, width: 0, wave: 100, ease: 1, soft: 0.1, alpha: 0.999, staffSpace: 1 },
      { r0: 1e6, spread: 0, width: 1e-9, wave: 0, ease: 1, soft: 6, alpha: 0.9, staffSpace: 0.2 },
      { r0: 0.5, spread: -5, width: 50, wave: -3, ease: 0.5, soft: 8, alpha: 0.01, staffSpace: 1 },
      { r0: Number.NaN, spread: Number.POSITIVE_INFINITY, width: Number.NaN, wave: Number.NaN, ease: Number.NaN, soft: Number.NaN, alpha: Number.NaN, staffSpace: Number.NaN },
    ]
    for (const input of cases) {
      const m = ringMetrics(input)
      expectNoClipping(m, Math.max(0, Math.min(1, Number.isFinite(input.alpha) ? input.alpha : 0)))
      // 极端扩散/带宽被钳到合理上限，平面不会无限膨胀
      expect(m.half).toBeLessThan(1e7)
    }
  })

  it('returns zero tail when alpha is already below the discard threshold', () => {
    const m = ringMetrics({
      r0: 0.5, spread: 3.2, width: 0.35, wave: 0, ease: 1, soft: 2, alpha: 0.001, staffSpace: 1,
    })
    expect(m.half).toBeGreaterThanOrEqual(m.radius)
    expect(m.uW).toBeGreaterThanOrEqual(RING_SHADER_MIN_WIDTH - 1e-12)
  })
})
