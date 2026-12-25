import type { ProjectSpec } from '../frame/spec'
import { hash32, rngFor } from './rng'
import { LOGICAL_FPS } from './time'
import type {
  BallState,
  CameraState,
  DerivedScore,
  FlashState,
  KernelSegment,
  KernelSplit,
  KernelTrack,
  RingState,
  SceneState,
  SparkState,
  TrailState,
  Vec3,
} from './types'

const TIME_EPS = 1e-6
const TRAIL_SAMPLE_DT = 0.012
const TRAIL_REF_SEC = 0.8
const TRAIL_JOIN_MAX_DIST = 2
const SPARK_SLOTS = 360
/** 同帧并发圆晕的性能预算：极高密度/全和弦同刻时只保留最新（最亮）的一批，
 *  旧环此时已接近寿命末端、alpha 很低，裁掉几乎不可见；同时限制 ringPool 规模。 */
export const RING_MAX_ACTIVE = 64
const FLASH_DUR = 0.18
const SPARK_MAX_LIFE = 0.9
const GRAVITY = 6
const GROUND_Z = 0.02

interface BallRecord {
  ball: BallState
  track: KernelTrack
  seg: KernelSegment
  split: KernelSplit | null
}

interface ImpactEvent {
  eventId: number
  eventT: number
  trackId: string
  segIndex: number
  node: number
  repeat: number
  position: Vec3
  color: number
  brightness: number
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value))
}

function arcHeight(
  spec: ProjectSpec,
  derived: Pick<DerivedScore, 'staffSpace'>,
  kind: KernelSegment['kind'],
  dist: number,
): number {
  if (spec.surf.trajShape !== 'parabola') return 0
  if (kind === 'edge') return Math.max(0, spec.surf.jumpHeight) * dist
  const follow = kind === 'head' ? spec.surf.termLeadHFollow : spec.surf.termTailHFollow
  if (follow) return Math.max(0, spec.surf.jumpHeight) * dist
  const absolute = kind === 'head' ? spec.surf.termLeadH : spec.surf.termTailH
  return Math.max(0, absolute) * derived.staffSpace
}

function arcZ(kind: KernelSegment['kind'], u: number, height: number): number {
  if (height <= 0) return 0
  if (kind === 'edge') return 4 * height * u * (1 - u)
  if (kind === 'head') return height * (1 - u) * (1 - u)
  return height * u * u
}

export function ballPositionAt(
  spec: ProjectSpec,
  derived: Pick<DerivedScore, 'staffSpace' | 'ballZ'>,
  seg: KernelSegment,
  u: number,
): Vec3 {
  const height = arcHeight(spec, derived, seg.kind, seg.dist)
  return [
    seg.ax + (seg.bx - seg.ax) * u,
    seg.ay + (seg.by - seg.ay) * u,
    derived.ballZ + arcZ(seg.kind, u, height),
  ]
}

function isSegmentActive(seg: KernelSegment, time: number): boolean {
  return time >= seg.ta - TIME_EPS && time <= seg.tb + TIME_EPS
}

function segmentPositionAt(
  spec: ProjectSpec,
  derived: DerivedScore,
  visualStart: number,
  seg: KernelSegment,
  time: number,
): Vec3 | null {
  if (isSegmentActive(seg, time)) {
    const u = clamp((time - seg.ta) / Math.max(1e-6, seg.tb - seg.ta), 0, 1)
    return ballPositionAt(spec, derived, seg, u)
  }
  // 入场留白期间符头球停在起点线；seek 到留白结束之后则不保留残球。
  if (seg.kind === 'head' && time < seg.ta - TIME_EPS && time <= visualStart + TIME_EPS)
    return ballPositionAt(spec, derived, seg, 0)
  return null
}

function distance3(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}

function canJoinTrails(
  spec: ProjectSpec,
  derived: DerivedScore,
  track: KernelTrack,
  segIndex: number,
): boolean {
  const prevIndex = track.prevSeg[segIndex] ?? -1
  const prev = track.segs[prevIndex]
  const seg = track.segs[segIndex]
  if (!prev || !seg || track.split?.branchSeg === prevIndex || track.split?.branchJoinSeg === prevIndex) return false
  return distance3(ballPositionAt(spec, derived, prev, 1), ballPositionAt(spec, derived, seg, 0)) <= TRAIL_JOIN_MAX_DIST
}

/** 只向历史方向跨段，避免把已隐藏球的拖尾错误地延伸到下一段。 */
function trackPositionAt(
  spec: ProjectSpec,
  derived: DerivedScore,
  visualStart: number,
  track: KernelTrack,
  segIndex: number,
  time: number,
): Vec3 | null {
  let index = segIndex
  while (index >= 0) {
    const seg = track.segs[index]
    if (!seg || track.split?.branchSeg === index || track.split?.branchJoinSeg === index) return null
    const position = segmentPositionAt(spec, derived, visualStart, seg, time)
    if (position) return position
    if (time >= seg.ta - TIME_EPS || time > seg.tb + TIME_EPS) return null
    const prevIndex = track.prevSeg[index] ?? -1
    if (prevIndex < 0 || prevIndex === index || !canJoinTrails(spec, derived, track, index)) return null
    index = prevIndex
  }
  return null
}

function splitPositionAt(
  spec: ProjectSpec,
  derived: DerivedScore,
  split: KernelSplit,
  track: KernelTrack,
  time: number,
): Vec3 | null {
  const s3 = track.segs[split.mainSeg]
  const s4 = track.segs[split.mainSeg2]
  if (!s3 || !s4) return null
  // 旧实验页未带窗口时回退到主球段，保持其原有行为。
  const wFirstMain = split.firstMain ?? { ta: s3.ta, tb: s3.tb }
  const wFirstBranch = split.firstBranch ?? wFirstMain
  const wSecondMain = split.secondMain ?? { ta: s4.ta, tb: s4.tb }
  const wSecondBranch = split.secondBranch ?? wSecondMain
  if (time < Math.min(wFirstMain.ta, wFirstBranch.ta) - TIME_EPS
    || time > Math.max(wSecondMain.tb, wSecondBranch.tb) + TIME_EPS) return null
  // 以副球自己的第一腿落地时刻划分阶段；主球按自己的段独立运动。
  if (time <= wFirstBranch.tb + TIME_EPS) {
    const w = wFirstBranch
    const u = clamp((time - w.ta) / Math.max(1e-6, w.tb - w.ta), 0, 1)
    const dist = Math.hypot(split.center[0] - split.p3[0], split.center[1] - split.p3[1])
    return [
      split.p3[0] + (split.center[0] - split.p3[0]) * u,
      split.p3[1] + (split.center[1] - split.p3[1]) * u,
      derived.ballZ + arcZ('edge', u, arcHeight(spec, derived, 'edge', dist)),
    ]
  }
  const w = wSecondBranch
  const u = clamp((time - w.ta) / Math.max(1e-6, w.tb - w.ta), 0, 1)
  const dist = Math.hypot(split.p5[0] - split.center[0], split.p5[1] - split.center[1])
  return [
    split.center[0] + (split.p5[0] - split.center[0]) * u,
    split.center[1] + (split.p5[1] - split.center[1]) * u,
    derived.ballZ + arcZ('edge', u, arcHeight(spec, derived, 'edge', dist)),
  ]
}

function ballRadius(spec: ProjectSpec, derived: DerivedScore, pathIdx: number): number {
  const size = spec.surf.pathNums.ballSize?.[pathIdx] ?? spec.surf.ballSize
  return clamp(size * derived.staffSpace, 1e-4, 10)
}

function makeBallRecords(spec: ProjectSpec, derived: DerivedScore, visualTime: number): BallRecord[] {
  const records: BallRecord[] = []
  for (const track of derived.tracks) {
    for (let segIndex = 0; segIndex < track.segs.length; segIndex++) {
      const seg = track.segs[segIndex]!
      const branch = track.split?.branchSeg === segIndex || track.split?.branchJoinSeg === segIndex
      const active = !branch && isSegmentActive(seg, visualTime)
      const waitingHead = !branch && !active && seg.kind === 'head'
        && visualTime < seg.ta - TIME_EPS && visualTime <= derived.visualStart + TIME_EPS
      const u = clamp((visualTime - seg.ta) / Math.max(1e-6, seg.tb - seg.ta), 0, 1)
      records.push({
        track,
        seg,
        split: null,
        ball: {
          id: seg.id,
          trackId: track.id,
          segIndex,
          kind: seg.kind,
          pathIdx: track.pathIdx,
          position: waitingHead ? ballPositionAt(spec, derived, seg, 0) : ballPositionAt(spec, derived, seg, u),
          visible: active || waitingHead,
          active,
          radius: ballRadius(spec, derived, track.pathIdx),
          color: track.color,
          split: false,
        },
      })
    }
  }
  for (const track of derived.tracks) {
    const split = track.split
    if (!split) continue
    const s3 = track.segs[split.mainSeg]
    const s4 = track.segs[split.mainSeg2]
    if (!s3 || !s4) continue
    const active = visualTime >= Math.min(split.firstMain?.ta ?? s3.ta, split.firstBranch?.ta ?? s3.ta) - TIME_EPS
      && visualTime < Math.max(split.secondMain?.tb ?? s4.tb, split.secondBranch?.tb ?? s4.tb)
    const position: Vec3 = splitPositionAt(spec, derived, split, track, visualTime)
      ?? (visualTime < s3.ta
        ? [split.p3[0], split.p3[1], derived.ballZ]
        : [split.p5[0], split.p5[1], derived.ballZ])
    records.push({
      track,
      seg: s3,
      split,
      ball: {
        id: `${track.id}:split`,
        trackId: track.id,
        segIndex: split.mainSeg,
        kind: 'edge',
        pathIdx: track.pathIdx,
        position,
        visible: active,
        active,
        radius: ballRadius(spec, derived, track.pathIdx),
        color: track.color,
        split: true,
      },
    })
  }
  return records
}

function emptyTrail(record: BallRecord): TrailState {
  return {
    ballId: record.ball.id,
    times: new Float32Array(0),
    positions: new Float32Array(0),
    count: 0,
    headScale: 0,
    radius: record.ball.radius,
  }
}

function buildTrail(
  record: BallRecord,
  spec: ProjectSpec,
  derived: DerivedScore,
  visualTime: number,
): TrailState {
  const pct = spec.surf.pathNums.trailPct?.[record.track.pathIdx] ?? spec.surf.trailPct
  const trailSec = (pct / 100) * TRAIL_REF_SEC
  if (!Number.isFinite(trailSec) || trailSec <= 0) return emptyTrail(record)

  let end: number
  if (record.ball.visible) {
    end = visualTime
  } else if (record.split && record.seg) {
    const endT = Math.max(
      record.split.secondMain?.tb ?? record.track.segs[record.split.mainSeg2]?.tb ?? 0,
      record.split.secondBranch?.tb ?? 0,
    )
    if (visualTime <= endT + TIME_EPS) return emptyTrail(record)
    end = endT
  } else {
    if (visualTime <= record.seg.tb + TIME_EPS) return emptyTrail(record)
    end = record.seg.tb
  }

  let cutoff = visualTime - trailSec
  if (record.split) cutoff = Math.max(cutoff, record.split.firstBranch?.ta ?? record.seg.ta)
  if (!record.ball.visible && visualTime - end >= trailSec - TIME_EPS) return emptyTrail(record)
  if (end < cutoff - TIME_EPS) return emptyTrail(record)
  const steps = Math.max(0, Math.floor((end - cutoff) / TRAIL_SAMPLE_DT + 1e-9))
  // 常见情况：当前段仍在播放，历史点全部可由相邻段继承。先用固定容量数组，
  // 避免每帧为 times/positions 各建一个普通数组、再复制到 Float32Array。
  const maxPoints = steps + 1
  const timeData = new Float32Array(maxPoints)
  const positionData = new Float32Array(maxPoints * 3)
  let count = 0
  for (let step = steps; step >= 0; step--) {
    const time = Math.max(cutoff, end - step * TRAIL_SAMPLE_DT)
    const position = record.split
      ? splitPositionAt(spec, derived, record.split, record.track, time)
      : trackPositionAt(spec, derived, derived.visualStart, record.track, record.ball.segIndex, time)
    if (!position) continue
    timeData[count] = time
    positionData[count * 3] = position[0]
    positionData[count * 3 + 1] = position[1]
    positionData[count * 3 + 2] = position[2]
    count++
  }

  return {
    ballId: record.ball.id,
    times: count === maxPoints ? timeData : timeData.slice(0, count),
    positions: count === maxPoints ? positionData : positionData.slice(0, count * 3),
    count,
    headScale: record.ball.visible ? 1 : clamp(1 - (visualTime - end) / trailSec, 0, 1),
    radius: record.ball.radius,
  }
}

function focusXAtTime(derived: DerivedScore, visualTime: number): number {
  const total = Math.max(0, derived.visualEnd - derived.visualStart)
  if (total <= 0 || !Number.isFinite(total)) return 0
  const displayTime = clamp(visualTime - derived.visualStart, 0, total)
  return (displayTime / total) * derived.trackLength
}

function compareBallOrder(a: BallRecord, b: BallRecord): number {
  if (a.track.id !== b.track.id) return a.track.id < b.track.id ? -1 : 1
  if (a.ball.segIndex !== b.ball.segIndex) return a.ball.segIndex - b.ball.segIndex
  if (a.ball.id !== b.ball.id) return a.ball.id < b.ball.id ? -1 : 1
  return 0
}

function nearestBall(balls: BallRecord[], focusX: number): BallState | null {
  let nearest: BallRecord | null = null
  let nearestDistance = Infinity
  for (const ball of balls) {
    const distance = Math.abs(ball.ball.position[0] - focusX)
    if (distance < nearestDistance || (distance === nearestDistance && nearest && compareBallOrder(ball, nearest) < 0)) {
      nearest = ball
      nearestDistance = distance
    }
  }
  return nearest?.ball ?? null
}

function deriveCamera(
  spec: ProjectSpec,
  derived: DerivedScore,
  visualTime: number,
  records: BallRecord[],
): CameraState {
  const rot: Vec3 = [spec.camera.rot[0], spec.camera.rot[1], spec.camera.rot[2]]
  if (spec.camera.mode === 'free') {
    return {
      mode: 'free',
      focusX: spec.camera.focusX,
      focusY: spec.camera.focusY,
      radius: spec.camera.radius,
      rot,
      freePose: [...spec.camera.freePose],
      followTargetId: null,
    }
  }

  const linearX = focusXAtTime(derived, visualTime)
  let followed: BallState | null = null
  let followTargetId: string | null = null
  const candidates = records.filter((record) => !record.ball.split
    && record.ball.segIndex !== record.track.split?.branchSeg
    && record.ball.segIndex !== record.track.split?.branchJoinSeg)
  const active = candidates.filter((record) => record.ball.active)
  const edges = active.filter((record) => record.ball.kind === 'edge')
  const wanted = spec.camera.followTargetId
  const pinned = wanted === null ? null : edges.find((record) => record.ball.id === wanted)?.ball ?? null
  if (pinned) {
    followed = pinned
    followTargetId = wanted
  } else {
    followed = nearestBall(edges, linearX)
    if (!followed) followed = nearestBall(active.filter((record) => record.ball.kind === 'tail'), linearX)
    if (!followed) followed = nearestBall(active.filter((record) => record.ball.kind === 'head'), linearX)
    // 琶音/多声部的段落间隙可能没有任何活动球。此时不能突然退回整曲
    // 线性进度，否则镜头会从最后落点跳走。取最近已经结束的段终点；
    // 开头尚未有结束段时，停在最早的入场球起点。
    if (!followed) {
      let ended = candidates.filter((record) => record.seg.tb <= visualTime + TIME_EPS)
      // 全曲末尾优先保持尾球终点；段落间隙则优先主路径 edge，避免被
      // 同时结束的一声部 head/tail 抢去焦点。
      if (visualTime >= derived.visualEnd - TIME_EPS) {
        const tails = ended.filter((record) => record.ball.kind === 'tail')
        if (tails.length) ended = tails
      } else {
        const edges = ended.filter((record) => record.ball.kind === 'edge')
        if (edges.length) ended = edges
      }
      let latest: BallRecord | null = null
      for (const record of ended) {
        if (!latest || record.seg.tb > latest.seg.tb + TIME_EPS
          || (Math.abs(record.seg.tb - latest.seg.tb) <= TIME_EPS
            && Math.abs(record.ball.position[0] - linearX) < Math.abs(latest.ball.position[0] - linearX))) {
          latest = record
        }
      }
      if (latest) followed = latest.ball
      else followed = nearestBall(candidates.filter((record) => record.ball.kind === 'head'), linearX)
    }
  }
  return {
    mode: 'timeline',
    focusX: followed?.position[0] ?? linearX,
    focusY: spec.camera.focusY,
    radius: spec.camera.radius,
    rot,
    freePose: [...spec.camera.freePose],
    followTargetId,
  }
}

function upperBoundTime(targets: DerivedScore['targets'], scoreTime: number): number {
  let lo = 0
  let hi = targets.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (targets[mid]!.time <= scoreTime) lo = mid + 1
    else hi = mid
  }
  return lo
}

function impactColor(spec: ProjectSpec, target: DerivedScore['targets'][number] | undefined, fallback: number): number {
  if (!spec.surf.litFollowBall) return spec.surf.litColor
  return target?.color ?? fallback
}

const impactEventCache = new WeakMap<DerivedScore, { key: string; events: ImpactEvent[] }>();

/** 主题/路径色/点亮参数变化时，主程序显式失效；逐帧求值不再遍历全部目标。 */
export function invalidateImpactEventCache(derived: DerivedScore): void {
  impactEventCache.delete(derived);
}

function buildImpactEvents(spec: ProjectSpec, derived: DerivedScore): ImpactEvent[] {
  const cacheKey = `${spec.surf.litFollowBall ? 1 : 0}:${spec.surf.litColor}`;
  const cached = impactEventCache.get(derived);
  if (cached && cached.key === cacheKey) return cached.events;
  const events: ImpactEvent[] = []
  const add = (
    track: KernelTrack,
    segIndex: number,
    node: number,
    eventT: number,
    x: number,
    y: number,
    repeat: number,
  ): void => {
    const target = node >= 0 ? derived.targets[node] : undefined
    events.push({
      eventId: hash32(derived.scoreId, track.id, segIndex, node, repeat),
      eventT,
      trackId: track.id,
      segIndex,
      node,
      repeat,
      position: [target?.x ?? x, target?.y ?? y, 0.002],
      color: impactColor(spec, target, track.color),
      brightness: target?.brightness ?? 0,
    })
  }
  for (const track of derived.tracks) {
    const branchSeg = track.split?.branchSeg ?? -1
    const branchJoinSeg = track.split?.branchJoinSeg ?? -1
    for (let segIndex = 0; segIndex < track.segs.length; segIndex++) {
      const seg = track.segs[segIndex]!
      // 分叉边及其汇合后的 CENTER→JOIN 边都没有独立球：副球沿这两条
      // 边飞行，撞击在下面按真实落地时间单独添加。
      if (seg.bNode >= 0 && segIndex !== branchSeg && segIndex !== branchJoinSeg) add(track, segIndex, seg.bNode, seg.tb, seg.bx, seg.by, 0)
    }
    const split = track.split
    if (split && split.centerNode >= 0) {
      const branchT = split.firstBranch?.tb
        ?? split.firstMain?.tb
        ?? track.segs[split.mainSeg]?.tb
        ?? 0
      add(track, split.branchSeg, split.centerNode, branchT, split.center[0], split.center[1], 0)
    }
    // 同刻会合由主球 s4 的普通事件负责；若副球自己的 CENTER→JOIN 更晚到，
    // 则在它的真实到达时刻补一次（沿用 mainSeg2/node 的稳定事件身份）。
    if (split && split.joinNode >= 0 && split.secondBranch) {
      const joinT = split.secondBranch.tb
      const mainJoinT = track.segs[split.mainSeg2]?.tb ?? joinT
      if (Math.abs(joinT - mainJoinT) > TIME_EPS)
        add(track, split.mainSeg2, split.joinNode, joinT, split.p5[0], split.p5[1], 1)
    }
  }
  events.sort((a, b) => a.eventT - b.eventT
    || (a.trackId < b.trackId ? -1 : a.trackId > b.trackId ? 1 : 0)
    || a.segIndex - b.segIndex
    || a.node - b.node
    || a.repeat - b.repeat
    || a.eventId - b.eventId)
  impactEventCache.set(derived, { key: cacheKey, events })
  return events
}

/** 事件按时间排序；只遍历仍可能产生特效的时间后缀，长谱面不再每帧扫描全部历史。 */
function forEachActiveImpact(
  events: ImpactEvent[],
  visualTime: number,
  maxAge: number,
  visit: (event: ImpactEvent) => void,
): void {
  if (!events.length || maxAge <= 0) return
  let lo = 0, hi = events.length
  const minTime = visualTime - maxAge
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (events[mid]!.eventT < minTime) lo = mid + 1
    else hi = mid
  }
  for (let i = lo; i < events.length; i++) {
    const event = events[i]!
    if (event.eventT > visualTime + TIME_EPS) break
    visit(event)
  }
}

function buildRings(events: ImpactEvent[], spec: ProjectSpec, visualTime: number): RingState[] {
  if (!spec.surf.fx.ringEnabled || spec.surf.fx.ring <= 0) return []
  const duration = Math.max(1e-4, spec.surf.fx.ringDur)
  const rings: RingState[] = []
  // slot 只是本帧的紧凑渲染序号，不是事件身份。旧实现用 eventId % 8 做
  // Map 键，同刻和弦/密集经过句一旦碰撞，后一个事件会覆盖尚未播完的前
  // 一个，表现为圆晕突然消失或和弦只亮一个。这里保留窗口内的全部事件；
  // 某个旧事件到期后序号会前移，但每帧都按 state 全量重绑网格，不会把
  // 上一轮的关闭定时器误用到新事件上。
  forEachActiveImpact(events, visualTime, duration, event => {
    const age = visualTime - event.eventT
    if (age >= duration) return
    rings.push({
      eventId: event.eventId,
      slot: rings.length,
      targetIdx: event.node,
      // 撞击事件由 WeakMap 缓存且只读；直接复用坐标，避免每帧为每个环
      // 分配新数组。渲染层只读取 x/y/z，不会修改该值。
      position: event.position,
      age: Math.max(0, age),
      color: event.color,
    })
  })
  if (rings.length > RING_MAX_ACTIVE) {
    // 事件按时间升序，保留尾部（最新）的预算数量，并重排紧凑槽位
    rings.splice(0, rings.length - RING_MAX_ACTIVE)
    for (let i = 0; i < rings.length; i++) rings[i]!.slot = i
  }
  return rings
}

/** 连续弹道解析；每次触地后水平速度乘 0.6，竖直速度乘 -0.35 并应用主实现的静止阈值。 */
function sparkPosition(
  origin: Vec3,
  vx: number,
  vy: number,
  vz: number,
  age: number,
): Vec3 {
  let x = origin[0]
  let y = origin[1]
  let remaining = age
  for (let bounce = 0; bounce < 64; bounce++) {
    if (vz <= 0) {
      vz *= -0.35
      if (Math.abs(vz) < 0.25) vz = 0
    }
    if (vz === 0) return [x, y, GROUND_Z]
    const flight = (2 * vz) / GRAVITY
    const dt = Math.min(remaining, flight)
    x += vx * dt
    y += vy * dt
    if (remaining < flight) return [x, y, GROUND_Z + vz * dt - 0.5 * GRAVITY * dt * dt]
    remaining -= flight
    vx *= 0.6
    vy *= 0.6
    // 触地时竖直速度反向，由下一轮统一执行 -0.35 反弹。
    vz = -vz
  }
  return [x, y, GROUND_Z]
}

function buildSparks(events: ImpactEvent[], spec: ProjectSpec, visualTime: number, seed: number): SparkState[] {
  if (!spec.surf.fx.sparkEnabled) return []
  const count = Math.min(SPARK_SLOTS, Math.max(0, Math.round(spec.surf.fx.sparkCount)))
  if (count === 0) return []
  const slots = new Map<number, SparkState>()
  forEachActiveImpact(events, visualTime, SPARK_MAX_LIFE, event => {
    const age = visualTime - event.eventT
    if (age > SPARK_MAX_LIFE) return
    for (let i = 0; i < count; i++) {
      const slot = (event.eventId + i) % SPARK_SLOTS
      const random = rngFor(seed, String(event.eventId), i)
      const angle = random() * Math.PI * 2
      const radius = random() * 0.15
      const azimuth = random() * Math.PI * 2
      const horizontalSpeed = (0.4 + random() * 1.2) * spec.surf.fx.sparkSpeed
      const verticalSpeed = (0.8 + random() * 1.6) * spec.surf.fx.sparkSpeed
      const life = 0.4 + random() * 0.5
      // 新事件即使其中短命火花已熄灭，也仍覆盖旧槽，不能留下旧粒子。
      if (age >= life) {
        slots.delete(slot)
        continue
      }
      const origin: Vec3 = [
        event.position[0] + Math.cos(angle) * radius,
        event.position[1] + Math.sin(angle) * radius,
        GROUND_Z,
      ]
      const safeAge = Math.max(0, age)
      const lifeRatio = Math.max(0, 1 - safeAge / life)
      const glow = lifeRatio ** 1.2 * 1.8
      slots.set(slot, {
        eventId: event.eventId,
        slot,
        position: sparkPosition(
          origin,
          Math.cos(azimuth) * horizontalSpeed,
          Math.sin(azimuth) * horizontalSpeed,
          verticalSpeed,
          safeAge,
        ),
        color: [glow, glow * (0.75 + 0.25 * lifeRatio), glow * (0.45 + 0.55 * lifeRatio)],
        life,
      })
    }
  })
  return [...slots.entries()].sort((a, b) => a[0] - b[0]).map((entry) => entry[1])
}

function buildFlashes(events: ImpactEvent[], spec: ProjectSpec, visualTime: number): FlashState[] {
  if (!spec.surf.fx.flashEnabled || spec.surf.fx.flash <= 0) return []
  const flashes = new Map<number, FlashState>()
  forEachActiveImpact(events, visualTime, FLASH_DUR, event => {
    const age = visualTime - event.eventT
    if (age >= FLASH_DUR) return
    flashes.set(event.node, {
      eventId: event.eventId,
      targetIdx: event.node,
      age: Math.max(0, age),
      color: event.color,
      brightness: event.brightness,
    })
  })
  return [...flashes.values()].sort((a, b) => a.targetIdx - b.targetIdx || a.eventId - b.eventId)
}

/** 求值只依赖入参；任意帧都可直接计算，不需要上一帧推进状态。 */
export function deriveSceneState(
  spec: ProjectSpec,
  derived: DerivedScore,
  frameIndex: number,
  seed: number,
): SceneState {
  if (!Number.isFinite(frameIndex)) throw new Error('非法逻辑帧号')
  const visualTime = derived.visualStart + frameIndex / LOGICAL_FPS
  const scoreTime = clamp(visualTime - derived.avOffset, 0, Math.max(0, derived.duration))
  const records = makeBallRecords(spec, derived, visualTime)
  const balls = records.map((record) => record.ball)
  const trails = records.map((record) => buildTrail(record, spec, derived, visualTime))
  const camera = deriveCamera(spec, derived, visualTime, records)
  const litBoundary = upperBoundTime(derived.targets, scoreTime)
  const elemLit = new Uint8Array(derived.targets.length)
  if (spec.surf.litEnabled) elemLit.fill(1, 0, litBoundary)
  const visibility = new Uint8Array(derived.targets.length)
  for (let i = 0; i < derived.targets.length; i++)
    visibility[i] = Math.abs(derived.targets[i]!.x - camera.focusX) <= spec.surf.viewRadius ? 1 : 0
  const events = buildImpactEvents(spec, derived)

  return {
    frameIndex,
    specRevision: spec.revision,
    seed,
    visualTime,
    scoreTime,
    balls,
    trails,
    camera,
    lights: { litBoundary, elemLit },
    water: { phase: (visualTime - derived.visualStart) * spec.surf.waterSpeed },
    impacts: {
      rings: buildRings(events, spec, visualTime),
      sparks: buildSparks(events, spec, visualTime, seed),
      flashes: buildFlashes(events, spec, visualTime),
    },
    visibility,
    fx: {
      shadowDirty: frameIndex % 4 === 0,
      bloomThreshold: spec.surf.bloomAutoThreshold
        ? Math.max(0.01, derived.bloomPeak * 0.85)
        : spec.surf.bloomThreshold,
    },
  }
}

interface MemoEntry {
  spec: ProjectSpec
  derived: DerivedScore
  frameIndex: number
  seed: number
  state: SceneState
}

export class DeterministicKernel {
  private memo: MemoEntry | null = null

  deriveAt(spec: ProjectSpec, derived: DerivedScore, frameIndex: number, seed: number): SceneState {
    const memo = this.memo
    if (memo && memo.spec === spec && memo.derived === derived
      && memo.frameIndex === frameIndex && memo.seed === seed
      && memo.state.specRevision === spec.revision) return memo.state
    const state = deriveSceneState(spec, derived, frameIndex, seed)
    this.memo = { spec, derived, frameIndex, seed, state }
    return state
  }
}
