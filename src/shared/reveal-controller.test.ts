import { describe, expect, it } from 'vitest'
import { createRevealController } from './reveal-controller'

/**
 * 120 小节长谱回归：mount 完成一批后模拟 updateCursorGeometry → moveCursor
 * → ensureRevealToUserX，且目标始终设在「当前前沿 + 1.5 屏」。旧实现中
 * 每次嵌套都会重新进入 while 并把目标继续向前推，可能同步排空整份乐谱。
 */
function makeLongScore(total = 120): {
  controller: ReturnType<typeof createRevealController>
  mounted: number
  pumps: number
  maxDepth: number
  mountCalls: number
} {
  let pending = total
  let frontier = 0
  let depth = 0
  let maxDepth = 0
  let mountCalls = 0
  let pumps = 0
  let controller: ReturnType<typeof createRevealController>
  controller = createRevealController({
    chunk: 4,
    guard: 24,
    hasPending: () => pending > 0,
    frontierX: () => frontier,
    mount: (max) => {
      depth++
      maxDepth = Math.max(maxDepth, depth)
      mountCalls++
      const n = Math.min(max, pending)
      pending -= n
      frontier += n * 100
      // 与真实 moveCursor 相同：按最新前沿请求再补 1.5 屏。
      if (pending > 0) controller.ensureToX(frontier + 150)
      depth--
      return n
    },
    schedulePump: () => {
      pumps++
    },
  })
  const state = {
    controller,
    get mounted() {
      return total - pending
    },
    get pumps() {
      return pumps
    },
    get maxDepth() {
      return maxDepth
    },
    get mountCalls() {
      return mountCalls
    },
  }
  return state
}

describe('revealController / 第二页长谱补挂', () => {
  it('120 小节：光标刷新造成的嵌套请求不会递归排空全谱', () => {
    const score = makeLongScore(120)
    score.controller.ensureToX(150)
    expect(score.maxDepth).toBe(1)
    expect(score.mountCalls).toBe(1)
    expect(score.mounted).toBe(4)
    expect(score.pumps).toBeGreaterThan(0)
  })

  it('帧泵逐批推进时始终只有一层挂载，直到铺完', () => {
    const score = makeLongScore(120)
    score.controller.ensureToX(Infinity)
    let guard = 0
    while (score.mounted < 120 && guard < 100) {
      // 模拟 rAF pump：每帧一批，而不是再次调用 ensureToX 的大循环。
      score.controller.reveal(2)
      guard++
    }
    expect(score.mounted).toBe(120)
    expect(score.maxDepth).toBe(1)
    expect(guard).toBeLessThan(100)
  })

  it('外层 ensureToX 仍受 guard 限制，剩余小节交给帧泵', () => {
    const score = makeLongScore(120)
    score.controller.ensureToX(Infinity)
    // guard=24、chunk=4：最多 96 小节，且每次挂载内部不递归。
    expect(score.mounted).toBe(96)
    expect(score.mountCalls).toBe(24)
    expect(score.pumps).toBeGreaterThan(0)
  })

  it('mount 返回 0（如重排版）时退出循环，不空转', () => {
    let pending = 10
    let calls = 0
    const controller = createRevealController({
      chunk: 2,
      guard: 6,
      hasPending: () => pending > 0,
      frontierX: () => 0,
      mount: () => {
        calls++
        return 0
      },
      schedulePump: () => undefined,
    })
    controller.ensureToX(100)
    expect(calls).toBe(1)
    expect(pending).toBe(10)
  })

  it('挂载抛错也会释放锁，后续帧仍可继续', () => {
    let shouldThrow = true
    const controller = createRevealController({
      chunk: 1,
      guard: 4,
      hasPending: () => true,
      frontierX: () => 0,
      mount: () => {
        if (shouldThrow) {
          shouldThrow = false
          throw new Error('decorate failed')
        }
        return 0
      },
      schedulePump: () => undefined,
    })
    expect(() => controller.reveal(1)).toThrow('decorate failed')
    expect(controller.locked).toBe(false)
    expect(() => controller.reveal(1)).not.toThrow()
  })
})
