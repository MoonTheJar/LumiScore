import { describe, expect, it } from 'vitest'
import {
  computeAutoGraph,
  isAllowedSameOnsetEdge,
  isBlockedSameOnsetEdge,
  matchPortPairs,
  migrateLegacyGraceEdges,
  normalizeGraceTimes,
  parseXmlHeads,
  type GraceMigrationPath,
  type XmlHead,
} from './auto-links'

function note(id: string, step: string, opts: { grace?: boolean; chord?: boolean; octave?: number } = {}): string {
  return `<note id="${id}">${opts.chord ? '<chord/>' : ''}${opts.grace ? '<grace slash="yes"/>' : '<duration>4</duration>'}<pitch><step>${step}</step><octave>${opts.octave ?? 4}</octave></pitch><voice>1</voice><type>${opts.grace ? 'eighth' : 'quarter'}</type><staff>1</staff></note>`
}

function score(inner: string): string {
  return `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>P</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${inner}</measure></part></score-partwise>`
}

function headsFor(inner: string): XmlHead[] {
  return parseXmlHeads(score(inner))
}

function edgesFor(hs: XmlHead[]): Array<[string, string]> {
  const graph = computeAutoGraph(hs, { scope: 'voice', succ: 'onset' })
  return graph.edges.map((e) => [hs[e.from]!.noteId, hs[e.to]!.noteId])
}

function head(hs: XmlHead[], id: string): XmlHead {
  return hs.find((h) => h.noteId === id)!
}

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

describe('倚音结构识别与同刻边白名单', () => {
  it('单倚音保留到主音的边，普通同刻和弦仍被拦截', () => {
    const hs = headsFor(
      note('n0', 'C') + note('g1', 'D', { grace: true })
      + note('n1', 'E') + note('n1c', 'G', { chord: true }) + note('n2', 'F'),
    )
    expect(head(hs, 'g1')).toMatchObject({ graceOrder: 0, graceRole: 'BRIDGE', graceMainId: 'n1' })
    expect(isAllowedSameOnsetEdge(head(hs, 'g1'), head(hs, 'n1'))).toBe(true)
    expect(isBlockedSameOnsetEdge(head(hs, 'g1'), head(hs, 'n1'))).toBe(false)
    expect(isBlockedSameOnsetEdge(head(hs, 'n1'), head(hs, 'n1c'))).toBe(true)
    expect(edgesFor(hs)).toContainEqual(['g1', 'n1'])
  })

  it('复倚音按步骤串联，最后一步进入主音', () => {
    const hs = headsFor(
      note('n0', 'C') + note('g1', 'D', { grace: true }) + note('g2', 'E', { grace: true })
      + note('n1', 'F') + note('n2', 'G'),
    )
    expect(head(hs, 'g1').graceOrder).toBe(0)
    expect(head(hs, 'g2').graceOrder).toBe(1)
    expect(head(hs, 'g1').graceGroup).toBe(head(hs, 'g2').graceGroup)
    const edges = edgesFor(hs)
    expect(edges).toContainEqual(['g1', 'g2'])
    expect(edges).toContainEqual(['g2', 'n1'])
  })

  it('复倚音中的和弦副音共享步骤号，只连接相邻步骤，不与同步骤主符头互连', () => {
    const hs = headsFor(
      note('n0', 'C') + note('g1', 'D', { grace: true })
      + note('g1c', 'F', { grace: true, chord: true })
      + note('g2', 'E', { grace: true }) + note('n1', 'G'),
    )
    expect(head(hs, 'g1').graceOrder).toBe(0)
    expect(head(hs, 'g1c').graceOrder).toBe(0)
    expect(isAllowedSameOnsetEdge(head(hs, 'g1'), head(hs, 'g1c'))).toBe(false)
    const edges = edgesFor(hs)
    expect(edges.some(([a, b]) => (a === 'g1' && b === 'g1c') || (a === 'g1c' && b === 'g1'))).toBe(false)
    expect(edges).toContainEqual(['g1', 'g2'])
    expect(edges).toContainEqual(['g1c', 'g2'])
    expect(edges).toContainEqual(['g2', 'n1'])
    expect(edges.every(([a, b]) => !isBlockedSameOnsetEdge(head(hs, a), head(hs, b)))).toBe(true)
  })

  it('声部末尾后倚音使用 POST 与前一主音 ID', () => {
    const hs = headsFor(note('n0', 'C') + note('n1', 'D') + note('p1', 'E', { grace: true }))
    expect(head(hs, 'p1')).toMatchObject({ graceRole: 'POST', graceMainId: 'n1', graceOrder: 0 })
    expect(isAllowedSameOnsetEdge(head(hs, 'n1'), head(hs, 'p1'))).toBe(true)
    expect(edgesFor(hs)).toContainEqual(['n1', 'p1'])
  })
})

describe('旧工程倚音边的一次性迁移', () => {
  const xml = note('n0', 'C') + note('g1', 'D', { grace: true }) + note('n1', 'E') + note('n2', 'F')
  const hs = headsFor(xml)
  const candidates = new Map([['staff:0|1', [['g1', 'n1'] as [string, string], ['n1', 'n2'] as [string, string]]]])

  it('只补倚音候选并立即标记；再次载入不重复补边', () => {
    const path: GraceMigrationPath = { trackKey: 'staff:0|1', auto: [['n0', 'g1']], manual: [] }
    expect(migrateLegacyGraceEdges([path], candidates, hs, [])).toBe(true)
    expect(path.auto).toEqual([['n0', 'g1'], ['g1', 'n1']])
    expect(path.graceEdgesMigrated).toBe(true)
    expect(migrateLegacyGraceEdges([path], candidates, hs, [])).toBe(false)
    expect(path.auto).toHaveLength(2)
  })

  it('removed 中的明确删除不复活，但仍完成一次性迁移', () => {
    const path: GraceMigrationPath = { trackKey: 'staff:0|1', auto: [], manual: [] }
    expect(migrateLegacyGraceEdges([path], candidates, hs, [['n1', 'g1']])).toBe(false)
    expect(path.auto).toEqual([])
    expect(path.graceEdgesMigrated).toBe(true)
  })

  it('AI replace / 工程导入的显式空结果不会被当成旧缺边补回', () => {
    const path = { trackKey: 'staff:0|1', auto: [] as [string, string][], manual: [], graceEdgesMigrated: true }
    expect(migrateLegacyGraceEdges([path], candidates, hs, [])).toBe(false)
    expect(path.auto).toEqual([])
  })
})

describe('normalizeGraceTimes', () => {
  it('保留真实且严格递增的 timemap 时间及同步骤和弦时间', () => {
    const hs = headsFor(
      note('n0', 'C') + note('g1', 'D', { grace: true })
      + note('g1c', 'F', { grace: true, chord: true })
      + note('g2', 'E', { grace: true }) + note('n1', 'G'),
    )
    const times = new Map([['n0', 0], ['g1', 0.44], ['g1c', 0.44], ['g2', 0.47], ['n1', 0.5]])
    const out = normalizeGraceTimes(hs, times)
    expect(out.get('g1')).toBe(0.44)
    expect(out.get('g1c')).toBe(0.44)
    expect(out.get('g2')).toBe(0.47)
    expect(out.get('n1')).toBe(0.5)
  })

  it('缺失/相同时间按步骤补出顺序，普通主音时间不变', () => {
    const hs = headsFor(
      note('n0', 'C') + note('g1', 'D', { grace: true }) + note('g2', 'E', { grace: true })
      + note('n1', 'F') + note('n2', 'G'),
    )
    const times = new Map([['n0', 0], ['n1', 1], ['n2', 2]])
    const out = normalizeGraceTimes(hs, times)
    const t1 = out.get('g1')!
    const t2 = out.get('g2')!
    expect(Number.isFinite(t1)).toBe(true)
    expect(t2).toBeGreaterThan(t1)
    expect(t2).toBeLessThanOrEqual(1)
    expect(out.get('n1')).toBe(1)
    expect(out.get('n0')).toBe(0)
  })

  it('跨声部依附边只认 graceMainId 对应的主音和弦，不误连其他同拍位和弦', () => {
    const hs = headsFor(note('g1', 'D', { grace: true }) + note('m1', 'E'))
    const g = { ...head(hs, 'g1'), part: 0, staff: 1, voice: '1', graceRole: 'BRIDGE' as const, graceMainId: 'm1' }
    const m = { ...head(hs, 'm1'), part: 0, staff: 2, voice: '2' }
    expect(isAllowedSameOnsetEdge(g, m)).toBe(true)
    expect(isAllowedSameOnsetEdge(g, { ...m, noteId: 'm1c', chordRootId: 'm1' })).toBe(true)
    expect(isAllowedSameOnsetEdge(g, { ...m, noteId: 'other', chordRootId: 'other-root' })).toBe(false)
    expect(isAllowedSameOnsetEdge({ ...g, graceMainId: null }, m)).toBe(false)
  })

  it('timemap 给单倚音与主音完全同刻时仍重建先后窗口', () => {
    const hs = headsFor(note('n0', 'C') + note('g1', 'D', { grace: true }) + note('n1', 'E'))
    const out = normalizeGraceTimes(hs, new Map([['n0', 0], ['g1', 1], ['n1', 1]]))
    expect(out.get('g1')!).toBeLessThan(1)
    expect(out.get('n1')).toBe(1)
  })
})
