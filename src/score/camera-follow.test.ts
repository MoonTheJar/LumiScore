import { describe, expect, it } from 'vitest'
import { smoothCameraFollowX, legacyToleranceToViewRatio } from './camera-follow'

const base = {
  currentX: 10,
  targetX: 12,
  dt: 1 / 60,
  tolerance: 0.1,
  smooth: 0.45,
  viewHalfWidth: 10,
}

describe('smoothCameraFollowX', () => {
  it('容忍度内完全不动，越过死区后只收敛超出量', () => {
    expect(smoothCameraFollowX({ ...base, targetX: 10.9 })).toBe(10)
    const next = smoothCameraFollowX({ ...base, targetX: 12 })
    expect(next).toBeGreaterThan(10)
    expect(next).toBeLessThan(10.2)
  })

  it('平滑度越大移动越慢，0 时立即收敛超出量', () => {
    const fast = smoothCameraFollowX({ ...base, smooth: 0.1 })
    const slow = smoothCameraFollowX({ ...base, smooth: 0.9 })
    expect(slow).toBeLessThan(fast)
    const instant = smoothCameraFollowX({ ...base, smooth: 0, dt: 0.016 })
    expect(instant).toBeCloseTo(11, 6) // 12 − 容忍度 1
  })

  it('起点/终点相位比主段更柔和', () => {
    const main = smoothCameraFollowX({ ...base })
    const lead = smoothCameraFollowX({ ...base, phase: 'lead' })
    const tail = smoothCameraFollowX({ ...base, phase: 'tail' })
    expect(lead).toBeLessThan(main)
    expect(tail).toBeLessThan(main)
  })

  it('匀速目标带速度前馈，长期跟随不会持续落后', () => {
    let x = 10
    for (let i = 0; i < 120; i++) {
      const target = 10 + (i + 1) / 60
      x = smoothCameraFollowX({ ...base, currentX: x, targetX: target, targetVelocityX: 1, dt: 1 / 60 })
      if (i > 30) expect(target - x).toBeLessThan(1.25)
    }
  })

  it('seek/首帧吸附；暂停 dt=0 不产生隐式动画', () => {
    expect(smoothCameraFollowX({ ...base, snap: true })).toBe(12)
    expect(smoothCameraFollowX({ ...base, dt: 0 })).toBe(10)
  })

  it('视野比例参与死区，焦点不会越出谱面', () => {
    expect(smoothCameraFollowX({ ...base, targetX: 10.9 })).toBe(10)
    expect(smoothCameraFollowX({ ...base, currentX: 99, targetX: -5, snap: true, maxX: 40 })).toBe(0)
    expect(legacyToleranceToViewRatio(1.4, 14)).toBeCloseTo(0.1)
    expect(legacyToleranceToViewRatio(0.08, 0.1)).toBeCloseTo(0.5)
  })
})
