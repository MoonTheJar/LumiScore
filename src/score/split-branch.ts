// ── 分裂球分支：从真实连线图推导「一拆二 → 中心落点 → 会合」 ──────────
//
// 测试台（环形轨迹小球基础场景.html）的语义：
//   · SPLIT_POINT 是一个真实落点，球到那里一拆二；
//   · 主球走 SPLIT → NEXT，副球走 SPLIT → CENTER_POS（圆心实体）；
//   · 第一阶段两腿共用 JUMP_DURATION，同时落到 NEXT / CENTER；
//   · 第二阶段仍共用 JUMP_DURATION，同时到达 JOIN 合并。
//
// 主项目没有写死的点/时长：分裂点取连线图中第一个有两条有效后继的节点，
// 每条飞行腿取对应连线两端音符的真实 MIDI 时间。同刻和弦自然同时落下；
// 琶音、多声部错峰时各腿按自己的时间起飞/落地，绝不互相等待或套用
// 主球窗口。若图中存在 CENTER→JOIN 边，第二腿也使用该边的真实窗口。
// 这里把「选哪条分支、中心在哪、两腿同步窗口是什么」做成零 DOM / 零
// THREE 的纯函数，供：
//   · loadLinkTracks 构建球轨（唯一几何来源）；
//   · 顶栏「修复 → 分裂球」检测与重建；
//   · 单元测试固化测试台口径。

export interface SplitNode {
  /** playTargets 下标 */
  index: number
  /** 画面世界坐标 */
  x: number
  y: number
  /** 真实发声秒（MIDI 网格） */
  time: number
}

export interface SplitEdge {
  a: number
  b: number
}

export interface SplitSegmentLike {
  aNode: number
  bNode: number
  ta: number
  tb: number
}

export type SplitIssueCode =
  | 'missing-main-leg'
  | 'missing-join-leg'
  | 'missing-branch-leg'
  | 'missing-branch-join-leg'
  | 'split-not-entity'
  | 'center-not-entity'
  | 'join-not-entity'
  | 'leg-window-mismatch'
  | 'invalid-window'

export interface SplitIssue {
  code: SplitIssueCode
  message: string
}

export interface SplitPlan {
  /** 所属球轨（路径）序号，供修复项定位 */
  trackIndex?: number
  split: SplitNode
  main1: SplitNode
  center: SplitNode
  join: SplitNode
  /** 主球第一腿 SPLIT→MAIN1 / 第二腿 MAIN1→JOIN 的边 */
  mainEdge: SplitEdge
  joinEdge: SplitEdge
  /** 被副球替代、不再独立出球的冗余边 SPLIT→CENTER */
  branchEdge: SplitEdge
  /** 可选的 CENTER→JOIN 边；存在时同样由副球负责，不再生成普通球 */
  branchJoinEdge?: SplitEdge
  /** 段下标（由调用方按 a|b 建索引后填入） */
  mainSeg: number
  mainSeg2: number
  branchSeg: number
  /** CENTER→JOIN 段下标；-1 = 连线图没有这条边，第二腿由分支音直飞会合音 */
  branchJoinSeg: number
  /** 主球第一腿 SPLIT→MAIN1 */
  firstMainWindow: { ta: number; tb: number }
  /** 副球第一腿 SPLIT→CENTER：使用分支边自己的真实时间 */
  firstBranchWindow: { ta: number; tb: number }
  /** 主球第二腿 MAIN1→JOIN */
  secondMainWindow: { ta: number; tb: number }
  /** 副球第二腿 CENTER→JOIN：优先用 CENTER→JOIN 边，否则用两音符真实时间 */
  secondBranchWindow: { ta: number; tb: number }
}

export interface AnalyzeSplitOptions {
  /** 判定「中心落点被换成几何合成点」的容差（世界单位） */
  centerTolerance?: number
}

const DEFAULT_CENTER_TOL = 0.05

function byIndex(nodes: readonly SplitNode[]): Map<number, SplitNode> {
  return new Map(nodes.map((n) => [n.index, n]))
}

/**
 * 从连线边推导第一个可用的分裂计划。
 *
 * 有效分支要求时间严格向前（同刻和弦不构成「先后两条腿」），且主后继
 * 存在一条继续向前的边作为会合段；副后继时间不得晚于会合点，避免
 * 「副球视觉上还没到中心，主球已经走过会合点」的选边歧义。注意副球
 * 实际飞行窗口仍与主球同步，不使用这条边自身的时间。
 *
 * 中心落点 = 副后继音符本身（真实实体）。主项目谱面没有测试台那种外加
 * 圆盘，因此「圆心」语义落在分叉出去的那个真实分支音上，而不是分裂点—
 * 会合点中点的侧向偏移。
 */
export function deriveSplitPlan(
  nodes: readonly SplitNode[],
  edges: readonly SplitEdge[],
  segIndex: ReadonlyMap<string, number>,
  segments: readonly SplitSegmentLike[],
): SplitPlan | null {
  const nodeById = byIndex(nodes)
  const edgeKey = (a: number, b: number): string => `${a}|${b}`
  const outgoing = new Map<number, SplitEdge[]>()
  for (const e of edges) {
    const list = outgoing.get(e.a) ?? []
    list.push(e)
    outgoing.set(e.a, list)
  }

  for (const [fi, outsAll] of outgoing) {
    const split = nodeById.get(fi)
    if (!split) continue
    const outs = outsAll
      .filter((e) => {
        const b = nodeById.get(e.b)
        return b && b.time > split.time + 1e-6
      })
      .sort((p, q) => nodeById.get(p.b)!.time - nodeById.get(q.b)!.time)
    if (outs.length < 2) continue

    for (let mi = 0; mi < outs.length; mi++) {
      const main1 = nodeById.get(outs[mi]!.b)!
      const joinEdgeCandidates = (outgoing.get(main1.index) ?? [])
        .filter((e) => {
          const b = nodeById.get(e.b)
          return b && b.time > main1.time + 1e-6
        })
        .sort((p, q) => nodeById.get(p.b)!.time - nodeById.get(q.b)!.time)
      const joinEdge = joinEdgeCandidates[0]
      if (!joinEdge) continue
      const join = nodeById.get(joinEdge.b)!

      for (const branchEdge of outs) {
        if (branchEdge === outs[mi]) continue
        const center = nodeById.get(branchEdge.b)!
        if (center.time > join.time + 1e-6) continue
        const mainSeg = segIndex.get(edgeKey(split.index, main1.index)) ?? -1
        const mainSeg2 = segIndex.get(edgeKey(main1.index, join.index)) ?? -1
        const branchSeg = segIndex.get(edgeKey(split.index, center.index)) ?? -1
        const branchJoinKey = edgeKey(center.index, join.index)
        const branchJoinSeg = segIndex.get(branchJoinKey) ?? -1
        const hasBranchJoinEdge = edges.some((e) => e.a === center.index && e.b === join.index)
        if (mainSeg < 0 || mainSeg2 < 0 || branchSeg < 0 || (hasBranchJoinEdge && branchJoinSeg < 0)) continue
        const s3 = segments[mainSeg]
        const s4 = segments[mainSeg2]
        const sb = segments[branchSeg]
        const sb2 = branchJoinSeg >= 0 ? segments[branchJoinSeg] : undefined
        if (!s3 || !s4 || !sb || !(s3.tb > s3.ta) || !(s4.tb > s4.ta) || !(sb.tb > sb.ta)) continue
        if (sb2 && !(sb2.tb > sb2.ta)) continue
        // 没有 CENTER→JOIN 连线时，第二腿仍要从中心飞到会合点。直接沿用
        // 已换算到视觉时间轴上的两端落地时刻（含音画偏移），不要把 score
        // 时间与 visual 时间混用；同刻会合不生成计划，避免零时长插值。
        const secondBranch = sb2 ?? { ta: sb.tb, tb: s4.tb }
        if (!(secondBranch.tb > secondBranch.ta + 1e-9)) continue
        return {
          split,
          main1,
          center,
          join,
          mainEdge: { a: split.index, b: main1.index },
          joinEdge: { a: main1.index, b: join.index },
          branchEdge: { a: split.index, b: center.index },
          ...(hasBranchJoinEdge ? { branchJoinEdge: { a: center.index, b: join.index } } : {}),
          mainSeg,
          mainSeg2,
          branchSeg,
          branchJoinSeg,
          firstMainWindow: { ta: s3.ta, tb: s3.tb },
          firstBranchWindow: { ta: sb.ta, tb: sb.tb },
          secondMainWindow: { ta: s4.ta, tb: s4.tb },
          secondBranchWindow: { ta: secondBranch.ta, tb: secondBranch.tb },
        }
      }
    }
  }
  return null
}

/** 旧实现的「几何合成中心」：分裂点—会合点中点沿法向偏移。用于识别历史误搬。 */
export function syntheticCenter(
  split: { x: number; y: number },
  join: { x: number; y: number },
  branch: { x: number; y: number },
): { x: number; y: number } {
  const dx = join.x - split.x
  const dy = join.y - split.y
  const len = Math.hypot(dx, dy)
  const mx = (split.x + join.x) * 0.5
  const my = (split.y + join.y) * 0.5
  const side = dx * (branch.y - my) - dy * (branch.x - mx) >= 0 ? 1 : -1
  const off = Math.max(0.25, len * 0.35)
  return len > 1e-6
    ? { x: mx - (dy / len) * off * side, y: my + (dx / len) * off * side }
    : { x: branch.x, y: branch.y }
}

/**
 * 校验一个已挂载的分裂状态是否符合测试台口径。
 * 只报「硬错误」：段缺失、窗口非正、中心偏离真实分支音、窗口错配。
 * 同刻/变速导致的轻微时差不报，避免巡检天天误报。
 */
export function diagnoseSplit(
  plan: SplitPlan | null,
  mounted: {
    splitX: number
    splitY: number
    centerX: number
    centerY: number
    joinX: number
    joinY: number
    firstMainTa: number
    firstMainTb: number
    firstBranchTa: number
    firstBranchTb: number
    secondMainTa: number
    secondMainTb: number
    secondBranchTa: number
    secondBranchTb: number
    expectedBranchJoinSeg?: number
    mountedBranchJoinSeg?: number
  } | null,
  options: AnalyzeSplitOptions = {},
): SplitIssue[] {
  if (!plan) return []
  if (!mounted) return [{ code: 'missing-main-leg', message: '分裂计划存在但球轨未挂载副球' }]
  const issues: SplitIssue[] = []
  const tol = options.centerTolerance ?? DEFAULT_CENTER_TOL
  if (mounted.expectedBranchJoinSeg !== undefined
    && mounted.mountedBranchJoinSeg !== mounted.expectedBranchJoinSeg)
    issues.push({ code: 'missing-branch-join-leg', message: '副球中心→会合段未正确接管（可能出现双球）' })

  if (Math.hypot(mounted.splitX - plan.split.x, mounted.splitY - plan.split.y) > tol)
    issues.push({ code: 'split-not-entity', message: '分裂点不是连线图推导出的真实音符（可能写死了落点序号）' })
  if (Math.hypot(mounted.centerX - plan.center.x, mounted.centerY - plan.center.y) > tol)
    issues.push({ code: 'center-not-entity', message: '副球落点不是真实分支音符（疑似几何合成点）' })
  if (Math.hypot(mounted.joinX - plan.join.x, mounted.joinY - plan.join.y) > tol)
    issues.push({ code: 'join-not-entity', message: '会合点不是连线图推导出的真实音符' })

  const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6
  const checkWindow = (
    actualTa: number, actualTb: number,
    expected: { ta: number; tb: number },
    label: string,
  ): void => {
    if (!same(actualTa, expected.ta) || !same(actualTb, expected.tb))
      issues.push({ code: 'leg-window-mismatch', message: `${label}未使用自己的真实音符时间窗` })
    if (!(actualTb > actualTa))
      issues.push({ code: 'invalid-window', message: `${label}时间窗非正（零时长段）` })
  }
  checkWindow(mounted.firstMainTa, mounted.firstMainTb, plan.firstMainWindow, '主球第一腿')
  checkWindow(mounted.firstBranchTa, mounted.firstBranchTb, plan.firstBranchWindow, '副球第一腿')
  checkWindow(mounted.secondMainTa, mounted.secondMainTb, plan.secondMainWindow, '主球第二腿')
  checkWindow(mounted.secondBranchTa, mounted.secondBranchTb, plan.secondBranchWindow, '副球第二腿')
  return issues
}
