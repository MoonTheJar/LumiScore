import { describe, expect, it } from 'vitest'
import {
  deriveSplitPlan,
  diagnoseSplit,
  syntheticCenter,
  type SplitNode,
  type SplitPlan,
  type SplitSegmentLike,
} from './split-branch'

function fixture(): {
  nodes: SplitNode[]
  edges: { a: number; b: number }[]
  segs: SplitSegmentLike[]
  index: Map<string, number>
} {
  // 0=分裂点，1=主后继，2=副后继（中心实体），3=会合点
  const nodes = [
    { index: 0, x: 0, y: 0, time: 0 },
    { index: 1, x: 4, y: 0, time: 1 },
    { index: 2, x: 2, y: -3, time: 1 },
    { index: 3, x: 8, y: 0, time: 2 },
  ]
  const edges = [
    { a: 0, b: 1 },
    { a: 0, b: 2 },
    { a: 1, b: 3 },
  ]
  const segs: SplitSegmentLike[] = [
    { aNode: 0, bNode: 1, ta: 10, tb: 11 },
    { aNode: 0, bNode: 2, ta: 10, tb: 11 },
    { aNode: 1, bNode: 3, ta: 11, tb: 12.5 },
  ]
  const index = new Map(edges.map((e, i) => [`${e.a}|${e.b}`, i]))
  return { nodes, edges, segs, index }
}

function mounted(plan: SplitPlan) {
  return {
    splitX: plan.split.x,
    splitY: plan.split.y,
    centerX: plan.center.x,
    centerY: plan.center.y,
    joinX: plan.join.x,
    joinY: plan.join.y,
    firstMainTa: plan.firstMainWindow.ta,
    firstMainTb: plan.firstMainWindow.tb,
    firstBranchTa: plan.firstBranchWindow.ta,
    firstBranchTb: plan.firstBranchWindow.tb,
    secondMainTa: plan.secondMainWindow.ta,
    secondMainTb: plan.secondMainWindow.tb,
    secondBranchTa: plan.secondBranchWindow.ta,
    secondBranchTb: plan.secondBranchWindow.tb,
    expectedBranchJoinSeg: plan.branchJoinSeg,
    mountedBranchJoinSeg: plan.branchJoinSeg,
  }
}

describe('deriveSplitPlan', () => {
  it('中心落点取真实分支音符，而不是几何合成点', () => {
    const f = fixture()
    const plan = deriveSplitPlan(f.nodes, f.edges, f.index, f.segs)!
    expect(plan).not.toBeNull()
    expect(plan.center).toMatchObject({ index: 2, x: 2, y: -3 })
    expect(plan.main1.index).toBe(1)
    expect(plan.join.index).toBe(3)
    expect(plan.branchSeg).toBe(1)

    const fake = syntheticCenter(plan.split, plan.join, plan.center)
    expect(Math.hypot(fake.x - plan.center.x, fake.y - plan.center.y)).toBeGreaterThan(0.5)
  })

  it('不写死 1.5s；琶音/多声部各腿使用自己的真实 MIDI 时间窗', () => {
    const f = fixture()
    // 分支音比主后继晚 0.4s：副球第一腿必须用自己的 [10,11.4]，
    // 主球仍按 [10,11] 落下，不等待副球。
    f.segs[1] = { ...f.segs[1]!, tb: 11.4 }
    const plan = deriveSplitPlan(f.nodes, f.edges, f.index, f.segs)!
    expect(plan.firstMainWindow).toEqual({ ta: 10, tb: 11 })
    expect(plan.firstBranchWindow).toEqual({ ta: 10, tb: 11.4 })
    expect(plan.secondMainWindow).toEqual({ ta: 11, tb: 12.5 })
    expect(plan.secondBranchWindow).toEqual({ ta: 11.4, tb: 12.5 })
    expect(plan.firstBranchWindow).not.toEqual(plan.firstMainWindow)
  })

  it('图中有 CENTER→JOIN 边时，第二腿使用该边的真实窗口并标记隐藏段', () => {
    const f = fixture()
    f.edges.push({ a: 2, b: 3 })
    f.segs.push({ aNode: 2, bNode: 3, ta: 11.4, tb: 12.5 })
    f.index.set('2|3', 3)
    const plan = deriveSplitPlan(f.nodes, f.edges, f.index, f.segs)!
    expect(plan.branchJoinSeg).toBe(3)
    expect(plan.secondBranchWindow).toEqual({ ta: 11.4, tb: 12.5 })
  })

  it('同刻和弦/反向边不构成分裂；缺少会合段时返回 null', () => {
    const f = fixture()
    const sameTime = f.nodes.map((n) => ({ ...n }))
    sameTime[2]!.time = 0
    expect(deriveSplitPlan(sameTime, f.edges, f.index, f.segs)).toBeNull()

    const noJoin = f.edges.filter((e) => !(e.a === 1 && e.b === 3))
    expect(deriveSplitPlan(f.nodes, noJoin, f.index, f.segs)).toBeNull()
  })
})

describe('diagnoseSplit', () => {
  it('正确挂载时无异常', () => {
    const f = fixture()
    const plan = deriveSplitPlan(f.nodes, f.edges, f.index, f.segs)!
    const issues = diagnoseSplit(plan, mounted(plan))
    expect(issues).toEqual([])
  })

  it('识别副球错套主球窗口，导致落点偏离自己的 MIDI 时间', () => {
    const f = fixture()
    f.segs[1] = { ...f.segs[1]!, tb: 11.4 }
    const plan = deriveSplitPlan(f.nodes, f.edges, f.index, f.segs)!
    const issues = diagnoseSplit(plan, {
      ...mounted(plan),
      firstBranchTb: 11,
      secondBranchTa: 11,
    })
    expect(issues.filter((i) => i.code === 'leg-window-mismatch').length).toBeGreaterThan(0)
  })

  it('识别旧的几何合成中心与错误时间窗', () => {
    const f = fixture()
    const plan = deriveSplitPlan(f.nodes, f.edges, f.index, f.segs)!
    const fake = syntheticCenter(plan.split, plan.join, plan.center)
    const issues = diagnoseSplit(plan, {
      ...mounted(plan),
      centerX: fake.x,
      centerY: fake.y,
      // 错误：第二阶段仍套第一阶段窗口
      secondMainTa: 10,
      secondMainTb: 11,
      secondBranchTa: 10,
      secondBranchTb: 11,
    })
    expect(issues.map((i) => i.code)).toContain('center-not-entity')
    expect(issues.filter((i) => i.code === 'leg-window-mismatch').length).toBeGreaterThan(0)
  })

  it('识别写死的分裂点/会合点', () => {
    const f = fixture()
    const plan = deriveSplitPlan(f.nodes, f.edges, f.index, f.segs)!
    const issues = diagnoseSplit(plan, {
      ...mounted(plan),
      splitX: -99,
      joinY: 99,
    })
    expect(issues.map((i) => i.code)).toContain('split-not-entity')
    expect(issues.map((i) => i.code)).toContain('join-not-entity')
  })

  it('没有分裂计划时不误报', () => {
    expect(diagnoseSplit(null, null)).toEqual([])
  })
})
