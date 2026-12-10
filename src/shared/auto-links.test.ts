import { describe, expect, it } from 'vitest'
import { matchPortPairs } from './auto-links'

describe('matchPortPairs / connectPorts 补齐未覆盖端口', () => {
  it('target 未覆盖时按 S→T 方向判断，并选择另一条可用 source', () => {
    const S = [0, 1]
    const T = [2, 3, 4, 5, 6]
    const guard = (s: number, t: number): boolean => {
      // 模拟 docBefore：真实实现会读取 hs[t]，非法下标会直接 TypeError。
      if (!S.includes(s) || !T.includes(t)) throw new TypeError(`非法端点 ${s}>${t}`)
      // 首轮 ti=2 映射到 si=1；拒绝它，强制 target 2 进入 cover('t') 补齐。
      return !(s === 1 && t === 2)
    }
    const pairs = matchPortPairs(S, T, guard, (i) => i)
    expect(pairs).toContainEqual([0, 2])
    expect(pairs).not.toContainEqual([1, 2])
    for (const [s, t] of pairs) {
      expect(S).toContain(s)
      expect(T).toContain(t)
      expect(guard(s, t)).toBe(true)
    }
  })

  it('N≠M 的各种数量组合都不会把越界/反向端点交给 guard', () => {
    for (let n = 1; n <= 7; n++) {
      for (let m = 1; m <= 7; m++) {
        const S = Array.from({ length: n }, (_, i) => i)
        const T = Array.from({ length: m }, (_, i) => 100 + i)
        const seen: Array<[number, number]> = []
        const pairs = matchPortPairs(S, T, (s, t) => {
          if (!S.includes(s) || !T.includes(t)) throw new TypeError(`非法端点 ${s}>${t}`)
          seen.push([s, t])
          // 拒绝一部分首选映射，迫使 cover('s')/cover('t') 进入补齐分支。
          return (s + t) % 3 !== 0
        }, (i) => i)
        expect(pairs.every(([s, t]) => S.includes(s) && T.includes(t))).toBe(true)
        expect(new Set(pairs.map(([s, t]) => `${s}>${t}`)).size).toBe(pairs.length)
        for (const [s, t] of seen) {
          expect(S).toContain(s)
          expect(T).toContain(t)
        }
      }
    }
  })

  it('空端口与重复下标不产生自环或重复边', () => {
    expect(matchPortPairs([], [2], () => true, (i) => i)).toEqual([])
    expect(matchPortPairs([1], [], () => true, (i) => i)).toEqual([])
    const pairs = matchPortPairs([1, 1, 2], [3, 3], (s, t) => s !== t, (i) => i)
    expect(new Set(pairs.map(([s, t]) => `${s}>${t}`)).size).toBe(pairs.length)
    expect(pairs.every(([s, t]) => s !== t)).toBe(true)
  })
})
