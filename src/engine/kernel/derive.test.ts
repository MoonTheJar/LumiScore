import { describe, expect, it, vi } from 'vitest'
import type { FxSettings, SurfSettings } from '../../3dpreview/settings-panel'
import type { ProjectSpec } from '../frame/spec'
import { DeterministicKernel, deriveSceneState, invalidateImpactEventCache } from './derive'
import deriveSource from './derive.ts?raw'
import { hash32, rngFor } from './rng'
import { exportFrameToLogical } from './time'
import type { DerivedScore, KernelSegment, KernelTarget, KernelTrack } from './types'

type SurfPatch = Omit<Partial<SurfSettings>, 'fx'> & { fx?: Partial<FxSettings> }

function makeSpec(options: {
  surf?: SurfPatch
  camera?: Partial<ProjectSpec['camera']>
  revision?: number
} = {}): ProjectSpec {
  const defaultFx: FxSettings = {
    flashEnabled: false,
    flash: 0.8,
    ringEnabled: false,
    ring: 0.8,
    ringSpread: 3.2,
    ringDur: 0.6,
    ringWidth: 0.35,
    ringSoft: 2,
    ringWave: 0,
    sparkCount: 4,
    sparkEnabled: false,
    sparkSpeed: 1.4,
    sparkSize: 0.09,
  }
  const surf: SurfSettings = {
    viewRadius: 5,
    viewFeather: 1,
    mat: {
      score: { source: 'preset', preset: 'paper', tex: '', color: null, inkColor: null, texScale: 4 },
      ground: { source: 'preset', preset: 'paper', tex: '', color: null, inkColor: null, texScale: 4 },
      ball: { source: 'preset', preset: 'flat', tex: '', color: null, inkColor: null, texScale: 4 },
    },
    matTune: {
      score: { rough: 0.8, metal: 0, trans: 1 },
      ground: { rough: 0.8, metal: 0, trans: 1 },
      ball: { rough: 0.5, metal: 0, trans: 1 },
    },
    selectedObject: 'score',
    brightBall: 0.5,
    glowBall: 0.25,
    brightLit: 0.5,
    glowLit: 0.25,
    brightGround: 0.2,
    groundWidth: 2,
    groundWidthAuto: true,
    groundFade: 1,
    glowGround: 0,
    brightSky: 0,
    glowSky: 0,
    bloomStrength: 1,
    selectiveBloom: true,
    scoreGlow: 0,
    lighting: { ambient: 0.5, ambientColor: 0xffffff, keyColor: 0xffffff, keyIntensity: 1, keyAzimuth: 30, keyElevation: 55, env: 0.3 },
    device: 'auto',
    rt: false,
    fpsLimit: 60,
    showFps: false,
    rise: 0.015,
    theme: 'auto',
    sceneTheme: 'auto',
    ballSize: 0.25,
    flightMs: 700,
    bloomThreshold: 0.25,
    bloomAutoThreshold: false,
    bloomRadius: 0.5,
    ballLightIntensity: 0,
    trailPct: 100,
    litEnabled: true,
    litFollowBall: true,
    litColor: 0xffd166,
    litTie: 'stream',
    litSlur: 'off',
    litFingering: 'off',
    litChordMark: 'off',
    litLyric: 'off',
    waterOn: false,
    waterAmp: 0.03,
    waterSpeed: 0.6,
    waterWaveLen: 1.4,
    waterColor: 0x16324a,
    trajShape: 'parabola',
    jumpHeight: 0.5,
    termLeadGap: 90,
    termTailGap: 90,
    termLeadHFollow: true,
    termTailHFollow: true,
    termLeadH: 3,
    termTailH: 4,
    trackLine: { style: 'none', opacity: 0.45, color: 0x888888, followTrack: true },
    startLine: { style: 'none', opacity: 0.7, color: 0x9aa7b5 },
    endLine: { style: 'none', opacity: 0.7, color: 0x9aa7b5 },
    pathNames: [],
    pathColors: [],
    pathDefaultColors: [],
    selectedPaths: [],
    pathNums: {},
    pathStrs: {},
    repair: { patrolOn: true, autoApply: true, intervalSec: 30, onBoot: true, onSetting: true, onContext: true, onVisible: true },
    ...options.surf,
    fx: { ...defaultFx, ...options.surf?.fx },
  }
  return {
    schemaVersion: 1,
    revision: options.revision ?? 1,
    scoreId: 'score',
    seed: 123,
    score: { xml: '', symbolEdits: { o: [], h: [], x: {}, f: [], s: {}, bw: [], fb: {} }, links: {}, trajShape: {} },
    surf,
    camera: {
      mode: 'timeline',
      focusX: 4,
      focusY: 2,
      radius: 30,
      rot: [50, 20, 0],
      freePose: [10, 20, 30, 1, 2, 3],
      followTargetId: null,
      tol: 0,
      off: 0,
      smooth: 0.45,
      tolView: true,
      offY: 0,
      ...options.camera,
    },
    time: { avOffsetSec: 0, axisLead: 0.7, axisTail: 0.7, speed: 1 },
    device: {
      tier: 3,
      detectedTier: 3,
      mode: 'balanced',
      renderer: 'auto',
      maxFps: 60,
      maxDpr: 1,
      bloom: true,
      water: true,
      raytrace: false,
      particles: 12,
      trailPct: 100,
      exportMaxFps: 30,
      exportMaxHeight: 1080,
      scoreBatch: 2,
      warmup: 'idle',
      uiSuggestion: 'rich',
    },
  }
}

function seg(
  id: string,
  kind: KernelSegment['kind'],
  ta: number,
  tb: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  aNode = -1,
  bNode = -1,
): KernelSegment {
  return { id, kind, ta, tb, ax, ay, bx, by, aNode, bNode, dist: Math.hypot(bx - ax, by - ay) }
}

function track(id: string, segs: KernelSegment[], prevSeg: number[] = [], pathIdx = 0, color = 0x123456): KernelTrack {
  return { id, pathIdx, color, segs, prevSeg }
}

function target(id: string, time: number, x: number, y = 0, pathIdx = 0, color = 0x654321): KernelTarget {
  return { id, time, x, y, pathIdx, color, brightness: 0.5 }
}

function makeDerived(overrides: Partial<DerivedScore> = {}): DerivedScore {
  return {
    scoreId: 'score',
    duration: 4,
    visualStart: 0,
    visualEnd: 4,
    total: 4,
    trackLength: 100,
    staffSpace: 1,
    ballRadius: 0.25,
    ballZ: 0.1,
    avOffset: 0,
    bloomPeak: 0.4,
    targets: [target('n0', 0, 0), target('n1', 1, 5), target('n2', 2, 10)],
    tracks: [],
    mainWindow: { lo: 0, hi: 4 },
    ...overrides,
  }
}

function splitFixture(): DerivedScore {
  return makeDerived({
    duration: 2,
    visualEnd: 2,
    total: 2,
    trackLength: 20,
    targets: [
      target('p3', 0, 0),
      target('center', 1, 2, 2),
      target('p4', 1, 4),
      target('p5', 2, 8),
    ],
    tracks: [track('split-track', [
      seg('s3', 'edge', 0, 1, 0, 0, 4, 0, 0, 2),
      seg('branch', 'edge', 0, 1, 0, 0, 2, 2, 0, 1),
      seg('s4', 'edge', 1, 2, 4, 0, 8, 0, 2, 3),
    ], [-1, -1, 0])],
    mainWindow: { lo: 0, hi: 2 },
  })
}

function withSplit(): DerivedScore {
  const derived = splitFixture()
  derived.tracks[0]!.split = {
    mainSeg: 0,
    mainSeg2: 2,
    branchSeg: 1,
    branchJoinSeg: -1,
    centerNode: 1,
    joinNode: 3,
    p3: [0, 0, derived.ballZ],
    center: [2, 2, derived.ballZ],
    p5: [8, 0, derived.ballZ],
    firstMain: { ta: 0, tb: 1 },
    firstBranch: { ta: 0, tb: 1 },
    secondMain: { ta: 1, tb: 2 },
    secondBranch: { ta: 1, tb: 2 },
  }
  return derived
}

function impactFixture(): DerivedScore {
  return makeDerived({
    duration: 1,
    visualEnd: 1,
    total: 1,
    targets: [target('hit', 0, 1, 2, 0, 0x112233)],
    tracks: [track('impact-track', [seg('impact-seg', 'edge', -0.1, 0, 0, 0, 1, 2, -1, 0)])],
  })
}

describe('logical time and frame mapping', () => {
  it('maps 24/30 fps export frames onto the 60 Hz logical clock', () => {
    expect([0, 24, 48, 96].map((frame) => exportFrameToLogical(frame, 24))).toEqual([0, 60, 120, 240])
    expect([0, 30, 60, 120].map((frame) => exportFrameToLogical(frame, 30))).toEqual([0, 60, 120, 240])
    expect(exportFrameToLogical(12, 24)).toBe(30)
    expect(() => exportFrameToLogical(1, 0)).toThrow()
  })

  it('derives visual/score time, water phase and fx from the frame alone', () => {
    const spec = makeSpec({ surf: { bloomAutoThreshold: true, waterSpeed: 0.6 } })
    const derived = makeDerived({ visualStart: 2, avOffset: 0.25, duration: 4 })
    const state = deriveSceneState(spec, derived, 30, 9)
    expect(state.visualTime).toBeCloseTo(2.5)
    expect(state.scoreTime).toBeCloseTo(2.25)
    expect(state.water.phase).toBeCloseTo(0.3)
    expect(state.fx.shadowDirty).toBe(false)
    expect(state.fx.bloomThreshold).toBeCloseTo(0.34)
    expect(deriveSceneState(spec, derived, 0, 9).fx.shadowDirty).toBe(true)
    expect(deriveSceneState(spec, derived, 4, 9).fx.shadowDirty).toBe(true)
    expect(deriveSceneState(spec, derived, 1, 9).fx.shadowDirty).toBe(false)
  })

  it('clamps score time at both ends and keeps the real lighting boundary when lights are off', () => {
    const spec = makeSpec({ surf: { litEnabled: false, bloomThreshold: 0.73 } })
    const derived = makeDerived({ avOffset: 0.5, duration: 2 })
    expect(deriveSceneState(spec, derived, 0, 0).scoreTime).toBe(0)
    expect(deriveSceneState(spec, derived, 180, 0).scoreTime).toBe(2)
    const atOne = deriveSceneState(spec, derived, 90, 0)
    expect(atOne.scoreTime).toBe(1)
    expect(atOne.lights.litBoundary).toBe(2)
    expect([...atOne.lights.elemLit]).toEqual([0, 0, 0])
    expect(atOne.fx.bloomThreshold).toBe(0.73)
  })
})

describe('balls and split trajectories', () => {
  it('uses horizontal linear motion with the exact head/edge arc formulas', () => {
    const spec = makeSpec()
    const derived = makeDerived({
      visualStart: 1,
      ballZ: 0.1,
      tracks: [track('arc', [
        seg('head', 'head', 2, 3, 0, 0, 4, 0),
        seg('edge', 'edge', 3, 4, 4, 0, 8, 0),
      ], [-1, 0])],
    })
    const waiting = deriveSceneState(spec, derived, 0, 0).balls[0]!
    expect(waiting.visible).toBe(true)
    expect(waiting.active).toBe(false)
    expect(waiting.position).toEqual([0, 0, 2.1])
    const headMid = deriveSceneState(spec, derived, 90, 0).balls[0]!
    expect(headMid.position[0]).toBeCloseTo(2)
    expect(headMid.position[2]).toBeCloseTo(0.6)
    const edgeMid = deriveSceneState(spec, derived, 150, 0).balls[1]!
    expect(edgeMid.position[0]).toBeCloseTo(6)
    expect(edgeMid.position[2]).toBeCloseTo(2.1)
  })

  it('uses absolute terminal heights when not following, and zero height for line trajectories', () => {
    const spec = makeSpec({ surf: { termLeadHFollow: false, termTailHFollow: false } })
    const derived = makeDerived({
      staffSpace: 2,
      tracks: [track('terminals', [
        seg('h', 'head', 0, 1, 0, 0, 4, 0),
        seg('t', 'tail', 0, 1, 0, 0, 4, 0),
      ])],
    })
    const balls = deriveSceneState(spec, derived, 30, 0).balls
    expect(balls[0]!.position[2]).toBeCloseTo(0.1 + 6 * 0.25)
    expect(balls[1]!.position[2]).toBeCloseTo(0.1 + 8 * 0.25)
    const line = deriveSceneState(makeSpec({ surf: { trajShape: 'line' } }), derived, 30, 0).balls
    expect(line[0]!.position[2]).toBeCloseTo(0.1)
    expect(line[1]!.position[2]).toBeCloseTo(0.1)
  })

  it('hides the redundant branch and evaluates both split legs analytically', () => {
    const spec = makeSpec({ surf: { trailPct: 0 } })
    const derived = withSplit()
    const first = deriveSceneState(spec, derived, 30, 0)
    expect(first.balls.find((ball) => ball.id === 'branch')).toMatchObject({ visible: false, active: false })
    const split = first.balls.find((ball) => ball.split)!
    expect(split.visible).toBe(true)
    expect(split.position[0]).toBeCloseTo(1)
    expect(split.position[1]).toBeCloseTo(1)
    expect(split.position[2]).toBeCloseTo(0.1 + Math.sqrt(8) * 0.5)

    const center = deriveSceneState(spec, derived, 60, 0).balls.find((ball) => ball.split)!
    expect(center.position).toEqual([2, 2, 0.1])
    const second = deriveSceneState(spec, derived, 90, 0).balls.find((ball) => ball.split)!
    expect(second.position[0]).toBeCloseTo(5)
    expect(second.position[2]).toBeCloseTo(0.1 + Math.sqrt(40) * 0.5)
    const joined = deriveSceneState(spec, derived, 120, 0).balls.find((ball) => ball.split)!
    expect(joined).toMatchObject({ visible: false, active: false })
    expect(joined.position).toEqual([8, 0, 0.1])
  })

  it('keeps the split ball on its own late branch window while main starts the join leg', () => {
    const derived = withSplit()
    const split = derived.tracks[0]!.split!
    split.firstMain = { ta: 0, tb: 0.5 }
    split.firstBranch = { ta: 0, tb: 0.75 }
    split.secondMain = { ta: 0.5, tb: 1.5 }
    split.secondBranch = { ta: 0.75, tb: 1.5 }
    derived.tracks[0]!.segs[0]!.tb = 0.5
    derived.tracks[0]!.segs[1]!.tb = 0.75
    derived.tracks[0]!.segs[2]!.ta = 0.5

    // 0.65s：主球已经在 MAIN1→JOIN（x=4..8），副球仍在 SPLIT→CENTER
    // （x=0..2），证明它没有被套上主球的 0.5s 落地窗口。
    const state = deriveSceneState(makeSpec({ surf: { trailPct: 0 } }), derived, 39, 0)
    const main = state.balls.find((ball) => ball.id === 's4')!
    const branch = state.balls.find((ball) => ball.split)!
    expect(main.position[0]).toBeGreaterThan(4)
    expect(branch.position[0]).toBeGreaterThan(1)
    expect(branch.position[0]).toBeLessThan(2)
    expect(branch.visible).toBe(true)
  })

  it('hides a real CENTER→JOIN edge and uses its own second-leg window', () => {
    const derived = withSplit()
    const tracks = derived.tracks[0]!
    tracks.segs.push(seg('branch-join', 'edge', 0.75, 1.5, 2, 2, 8, 0, 1, 3))
    tracks.segs[1]!.tb = 0.75
    tracks.split!.firstBranch = { ta: 0, tb: 0.75 }
    tracks.split!.branchJoinSeg = 3
    tracks.split!.secondBranch = { ta: 0.75, tb: 1.5 }
    const state = deriveSceneState(makeSpec({ surf: { trailPct: 0 } }), derived, 60, 0)
    expect(state.balls.find((ball) => ball.id === 'branch-join')).toMatchObject({ visible: false, active: false })
    const splitBall = state.balls.find((ball) => ball.split)!
    expect(splitBall.position[0]).toBeCloseTo(2 + (8 - 2) * (0.25 / 0.75), 5)
  })
})

describe('analytic trails', () => {
  it('samples oldest-to-newest at 0.012 s, includes t, and honors per-path trail length', () => {
    const spec = makeSpec({ surf: { trajShape: 'line', trailPct: 100, pathNums: { trailPct: [50] } } })
    const derived = makeDerived({ tracks: [track('trail', [seg('s', 'edge', -1, 2, -1, 0, 2, 0)])] })
    const trail = deriveSceneState(spec, derived, 18, 0).trails[0]!
    expect(trail.count).toBe(34)
    expect(trail.times[0]).toBeCloseTo(-0.096, 5)
    expect(trail.times[trail.count - 1]).toBeCloseTo(0.3, 6)
    for (let i = 1; i < trail.count; i++) {
      expect(trail.times[i]! - trail.times[i - 1]!).toBeCloseTo(0.012, 5)
      expect(trail.positions[i * 3]!).toBeGreaterThan(trail.positions[(i - 1) * 3]!)
    }
    expect(trail.positions[(trail.count - 1) * 3]).toBeCloseTo(0.3)
    expect(trail.headScale).toBe(1)
    expect(trail.radius).toBeGreaterThan(0)
  })

  it('continues through prevSeg only when the junction distance is at most 2', () => {
    const spec = makeSpec({ surf: { trajShape: 'line', trailPct: 100 } })
    const continuous = makeDerived({ tracks: [track('t', [
      seg('first', 'edge', 0, 0.5, 0, 0, 1, 0),
      seg('second', 'edge', 0.5, 1, 1, 0, 3, 0),
    ], [-1, 0])] })
    const trail = deriveSceneState(spec, continuous, 36, 0).trails[1]!
    expect(trail.times[0]).toBeLessThan(0.5)
    expect(trail.positions[0]).toBeCloseTo(0)
    expect(trail.positions[(trail.count - 1) * 3]).toBeCloseTo(1.4)

    const disconnected = makeDerived({ tracks: [track('t', [
      seg('first', 'edge', 0, 0.5, 0, 0, 1, 0),
      seg('second', 'edge', 0.5, 1, 5, 0, 7, 0),
    ], [-1, 0])] })
    const noJoin = deriveSceneState(spec, disconnected, 36, 0).trails[1]!
    expect(noJoin.times[0]).toBeGreaterThanOrEqual(0.5)
    expect(noJoin.positions[0]).toBeGreaterThanOrEqual(5)
  })

  it('freezes hidden history at tb and decays headScale by age/trailSec', () => {
    const spec = makeSpec({ surf: { trajShape: 'line', trailPct: 62.5 } })
    const derived = makeDerived({ tracks: [track('t', [seg('s', 'edge', 0, 0.5, 0, 0, 1, 0)])] })
    const trail = deriveSceneState(spec, derived, 48, 0).trails[0]!
    expect(trail.times[trail.count - 1]).toBeCloseTo(0.5, 6)
    expect(trail.times.every((time) => time <= 0.500001)).toBe(true)
    expect(trail.headScale).toBeCloseTo(0.4)
    expect(deriveSceneState(spec, derived, 66, 0).trails[0]!.count).toBe(0)
  })

  it('starts split trails at s3.ta and fades them after the join', () => {
    const spec = makeSpec({ surf: { trajShape: 'line', trailPct: 100 } })
    const derived = withSplit()
    const active = deriveSceneState(spec, derived, 30, 0).trails.find((trail) => trail.ballId.endsWith(':split'))!
    expect(active.times[0]).toBeGreaterThanOrEqual(0)
    expect(active.times[active.count - 1]).toBeCloseTo(0.5, 6)
    const fading = deriveSceneState(spec, derived, 132, 0).trails.find((trail) => trail.ballId.endsWith(':split'))!
    expect(fading.times[fading.count - 1]).toBeCloseTo(2, 6)
    expect(fading.headScale).toBeCloseTo(0.75)
    expect(deriveSceneState(spec, derived, 168, 0).trails.find((trail) => trail.ballId.endsWith(':split'))!.count).toBe(0)
  })
})

describe('camera, lighting and visibility', () => {
  it('pins an active edge target, otherwise uses nearest-x with stable track/segment ties', () => {
    const spec = makeSpec()
    const derived = makeDerived({
      duration: 2,
      visualEnd: 2,
      total: 2,
      trackLength: 20,
      tracks: [
        track('z', [seg('z-edge', 'edge', 0, 1, 9, 0, 9, 0)]),
        track('a', [seg('a-edge', 'edge', 0, 1, 1, 0, 1, 0)]),
      ],
      mainWindow: { lo: 0, hi: 2 },
    })
    const tied = deriveSceneState(spec, derived, 30, 0).camera
    expect(tied.focusX).toBe(1)
    expect(tied.followTargetId).toBeNull()
    const pinned = deriveSceneState(makeSpec({ camera: { followTargetId: 'z-edge' } }), derived, 30, 0).camera
    expect(pinned.focusX).toBe(9)
    expect(pinned.followTargetId).toBe('z-edge')
  })

  it('falls back to tail, then keeps the final tail endpoint after the window', () => {
    const spec = makeSpec()
    const derived = makeDerived({
      duration: 2,
      visualEnd: 2,
      total: 2,
      trackLength: 20,
      tracks: [
        track('head', [seg('h', 'head', 0, 1, 5, 0, 5, 0)]),
        track('tail', [seg('t', 'tail', 0, 1, 2, 0, 2, 0)]),
      ],
      mainWindow: { lo: 0, hi: 2 },
    })
    expect(deriveSceneState(spec, derived, 30, 0).camera.focusX).toBe(2)
    expect(deriveSceneState(spec, derived, 126, 0).camera.focusX).toBe(2)
    expect(deriveSceneState(spec, makeDerived({ ...derived, mainWindow: null }), 30, 0).camera.focusX).toBe(2)
  })

  it('copies the free pose and takes focusY/radius/rot from spec.camera', () => {
    const spec = makeSpec({ camera: { mode: 'free', focusX: 7, focusY: 3, radius: 40, rot: [10, 20, 30] } })
    const camera = deriveSceneState(spec, makeDerived(), 0, 0).camera
    expect(camera).toEqual({
      mode: 'free',
      focusX: 7,
      focusY: 3,
      radius: 40,
      rot: [10, 20, 30],
      freePose: [10, 20, 30, 1, 2, 3],
      followTargetId: null,
    })
    expect(camera.freePose).not.toBe(spec.camera.freePose)
    expect(camera.rot).not.toBe(spec.camera.rot)
  })

  it('uses an upper bound for backward seeks and an inclusive viewRadius test', () => {
    const spec = makeSpec({ camera: { mode: 'free', focusX: 5 }, surf: { viewRadius: 5 } })
    const derived = makeDerived()
    expect(deriveSceneState(spec, derived, 90, 0).lights.litBoundary).toBe(2)
    expect(deriveSceneState(spec, derived, 30, 0).lights.litBoundary).toBe(1)
    expect([...deriveSceneState(spec, derived, 90, 0).visibility]).toEqual([1, 1, 1])
  })
})

describe('impacts and seeded sparks', () => {
  it('emits stable event ids, ring slots, flashes and sparks at tb', () => {
    const spec = makeSpec({ surf: { fx: { ringEnabled: true, ringDur: 0.5, sparkEnabled: true, sparkCount: 3, flashEnabled: true } } })
    const derived = impactFixture()
    const state = deriveSceneState(spec, derived, 0, 77)
    const eventId = hash32('score', 'impact-track', 0, 0, 0)
    expect(state.impacts.rings).toEqual([{
      eventId,
      slot: 0,
      targetIdx: 0,
      position: [1, 2, 0.002],
      age: 0,
      color: 0x112233,
    }])
    expect(state.impacts.sparks).toHaveLength(3)
    expect(state.impacts.sparks.map((spark) => spark.slot)).toEqual([0, 1, 2].map((i) => (eventId + i) % 360).sort((a, b) => a - b))
    expect(state.impacts.flashes[0]).toMatchObject({ eventId, targetIdx: 0, age: 0, brightness: 0.5 })
    const flashing = deriveSceneState(spec, derived, 6, 77).impacts.flashes[0]!
    expect(flashing.age).toBeCloseTo(0.1)
    expect(flashing.brightness).toBe(0.5)
    expect(deriveSceneState(spec, derived, 12, 77).impacts.flashes).toEqual([])
    expect(deriveSceneState(spec, derived, 30, 77).impacts.rings).toEqual([])
  })

  it('caps concurrent rings with a fixed budget, keeping the newest events', () => {
    const N = 80
    const spec = makeSpec({ surf: { fx: { ringEnabled: true, ringDur: 2 } } })
    const targets = Array.from({ length: N }, (_, i) => target(`n${i}`, 0, i + 1, 2, 0, 0x112233))
    const tracks = Array.from({ length: N }, (_, i) => track(
      `t${String(i).padStart(3, '0')}`,
      [seg(`s${i}`, 'edge', -0.1, 0, i + 1, 2, i + 1, 2, -1, i)],
    ))
    const derived = makeDerived({ duration: 1, visualEnd: 1, total: 1, targets, tracks })
    const rings = deriveSceneState(spec, derived, 0, 0).impacts.rings
    expect(rings.length).toBe(64)
    expect(rings.map((r) => r.slot)).toEqual(Array.from({ length: 64 }, (_, i) => i))
    expect(rings[0]!.targetIdx).toBe(N - 64)
    expect(rings[rings.length - 1]!.targetIdx).toBe(N - 1)
  })

  it('invalidates cached impact colors when manual color mode or color changes', () => {
    const derived = impactFixture()
    const follow = makeSpec({ surf: { litFollowBall: true, fx: { flashEnabled: true } } })
    expect(deriveSceneState(follow, derived, 0, 1).impacts.flashes[0]?.color).toBe(0x112233)
    const manual = makeSpec({ surf: { litFollowBall: false, litColor: 0xff0000, fx: { flashEnabled: true } } })
    expect(deriveSceneState(manual, derived, 0, 1).impacts.flashes[0]?.color).toBe(0xff0000)
    const changed = makeSpec({ surf: { litFollowBall: false, litColor: 0x00ff00, fx: { flashEnabled: true } } })
    expect(deriveSceneState(changed, derived, 0, 1).impacts.flashes[0]?.color).toBe(0x00ff00)
    const followAgain = makeSpec({ surf: { litFollowBall: true, fx: { flashEnabled: true } } })
    derived.targets[0]!.color = 0x334455
    invalidateImpactEventCache(derived)
    expect(deriveSceneState(followAgain, derived, 0, 1).impacts.flashes[0]?.color).toBe(0x334455)
  })

  it('adds the split-center impact independently of normal segment impacts', () => {
    const spec = makeSpec({ surf: { fx: { ringEnabled: true, ringDur: 0.5 } } })
    const state = deriveSceneState(spec, withSplit(), 60, 0)
    const ids = state.impacts.rings.map((ring) => ring.eventId)
    // 中心撞击归属分支段（branchSeg=1），时间 = 第一阶段同步落地时刻
    expect(ids).toContain(hash32('score', 'split-track', 1, 1, 0))
    expect(ids).toContain(hash32('score', 'split-track', 0, 2, 0))
  })

  it('does not emit a second impact at the hidden branch edge’s own late time', () => {
    const spec = makeSpec({ surf: { fx: { ringEnabled: true, ringDur: 0.5 } } })
    const derived = withSplit()
    derived.tracks[0]!.segs[1]!.tb = 1.4
    // 中心同步撞击发生在 1.0s；到 1.6s 时旧圆晕已结束。若仍遍历隐藏的
    // 分支边，1.4s 的普通撞击会在没有球落地的位置多出一个圆晕。
    const state = deriveSceneState(spec, derived, 96, 0)
    expect(state.impacts.rings).toEqual([])
  })

  it('keeps every simultaneous ring until its own duration ends, without id-modulo eviction', () => {
    const tracks: KernelTrack[] = []
    const targets: KernelTarget[] = []
    const count = 24
    for (let i = 0; i < count; i++) {
      // 同一拍位、不同符头：对应一个和弦的多个并行球，而不是依次经过的单音。
      targets.push(target(`n${i}`, 0, i))
      tracks.push(track(`t${String(i).padStart(2, '0')}`, [seg(`s${i}`, 'edge', -0.1, 0, i, 0, i, 0, -1, i)]))
    }
    const spec = makeSpec({ surf: { fx: { ringEnabled: true, ringDur: 1 } } })
    const derived = makeDerived({ duration: 1, visualEnd: 1, total: 1, tracks, targets })
    const atHit = deriveSceneState(spec, derived, 0, 0).impacts.rings
    expect(atHit).toHaveLength(count)
    expect(new Set(atHit.map((ring) => ring.eventId)).size).toBe(count)
    expect(atHit.map((ring) => ring.slot)).toEqual(Array.from({ length: count }, (_, i) => i))
    expect(new Set(atHit.map((ring) => ring.position[0])).size).toBe(count)

    const later = deriveSceneState(spec, derived, 30, 0).impacts.rings
    expect(later).toHaveLength(count)
    // 活跃期间事件身份和位置不变；只有紧凑渲染序号允许随到期事件重排。
    expect(new Set(later.map((ring) => ring.eventId))).toEqual(new Set(atHit.map((ring) => ring.eventId)))
    expect(later.every((ring) => ring.age === 0.5)).toBe(true)
    expect(deriveSceneState(spec, derived, 60, 0).impacts.rings).toEqual([])
  })

  it('does not let a late event replace an older ring with the same legacy hash slot', () => {
    const tracks: KernelTrack[] = []
    const targets: KernelTarget[] = []
    for (let i = 0; i < 20; i++) {
      targets.push(target(`n${i}`, i * 0.01, i))
      tracks.push(track(`t${String(i).padStart(2, '0')}`, [seg(`s${i}`, 'edge', -0.1, i * 0.01, i, 0, i, 0, -1, i)]))
    }
    const spec = makeSpec({ surf: { fx: { ringEnabled: true, ringDur: 1 } } })
    const derived = makeDerived({ duration: 1, visualEnd: 1, total: 1, tracks, targets })
    const state = deriveSceneState(spec, derived, 12, 0)
    const expected = new Set<number>()
    for (let i = 0; i < 20; i++) expected.add(hash32('score', `t${String(i).padStart(2, '0')}`, 0, i, 0))
    expect(state.impacts.rings).toHaveLength(20)
    expect(new Set(state.impacts.rings.map((ring) => ring.eventId))).toEqual(expected)
  })

  it('matches spawnSparks random draws and analytic ballistic motion', () => {
    const spec = makeSpec({ surf: { fx: { sparkEnabled: true, sparkCount: 1, sparkSpeed: 1.4 } } })
    const derived = impactFixture()
    const seed = 77
    const state = deriveSceneState(spec, derived, 6, seed)
    const spark = state.impacts.sparks[0]!
    const eventId = hash32('score', 'impact-track', 0, 0, 0)
    const random = rngFor(seed, String(eventId), 0)
    const angle = random() * Math.PI * 2
    const radius = random() * 0.15
    const azimuth = random() * Math.PI * 2
    const hs = (0.4 + random() * 1.2) * 1.4
    const vz = (0.8 + random() * 1.6) * 1.4
    const life = 0.4 + random() * 0.5
    const x = 1 + Math.cos(angle) * radius + Math.cos(azimuth) * hs * 0.1
    const y = 2 + Math.sin(angle) * radius + Math.sin(azimuth) * hs * 0.1
    expect(spark.life).toBeCloseTo(life)
    expect(spark.position[0]).toBeCloseTo(x, 6)
    expect(spark.position[1]).toBeCloseTo(y, 6)
    expect(spark.position[2]).toBeCloseTo(0.02 + vz * 0.1 - 3 * 0.1 * 0.1, 6)
    const k = 1 - 0.1 / life
    const glow = Math.pow(k, 1.2) * 1.8
    expect(spark.color[0]).toBeCloseTo(glow, 6)
    expect(spark.color[1]).toBeCloseTo(glow * (0.75 + 0.25 * k), 6)
    expect(spark.color[2]).toBeCloseTo(glow * (0.45 + 0.55 * k), 6)
  })

  it('is identical for the same seed and different for another seed', () => {
    const spec = makeSpec({ surf: { fx: { sparkEnabled: true, sparkCount: 12 } } })
    const derived = impactFixture()
    const a = deriveSceneState(spec, derived, 6, 123).impacts.sparks
    const b = deriveSceneState(spec, derived, 6, 123).impacts.sparks
    const c = deriveSceneState(spec, derived, 6, 124).impacts.sparks
    expect(a).toEqual(b)
    expect(a).not.toEqual(c)
    for (const spark of a) {
      expect(spark.position.every(Number.isFinite)).toBe(true)
      expect(spark.position[2]).toBeGreaterThanOrEqual(0.02)
    }
  })
})

describe('seek equivalence, memo and isolation', () => {
  it('makes seek exactly equal to sequential derivation, including 24/30 fps mappings', () => {
    const spec = makeSpec({ surf: { fx: { ringEnabled: true, sparkEnabled: true, flashEnabled: true } } })
    const derived = withSplit()
    const kernel = new DeterministicKernel()
    const sequential = Array.from({ length: 150 }, (_, frame) => kernel.deriveAt(spec, derived, frame, 55))
    for (const frame of [0, 1, 17, 59, 60, 91, 120, 149]) {
      const sought = kernel.deriveAt(spec, derived, frame, 55)
      expect(sought).toEqual(sequential[frame])
      expect(sought).toEqual(deriveSceneState(spec, derived, frame, 55))
    }
    for (const fps of [24, 30]) {
      for (const exportFrame of [0, 1, 7, 24, 48]) {
        const logical = exportFrameToLogical(exportFrame, fps)
        expect(kernel.deriveAt(spec, derived, logical, 55)).toEqual(sequential[logical])
      }
    }
  })

  it('memoizes only the same inputs and never shares mutable output arrays between computations', () => {
    const spec = makeSpec()
    const derived = impactFixture()
    const kernel = new DeterministicKernel()
    const first = kernel.deriveAt(spec, derived, 6, 1)
    expect(kernel.deriveAt(spec, derived, 6, 1)).toBe(first)
    const second = deriveSceneState(spec, derived, 6, 1)
    expect(second).not.toBe(first)
    expect(second.balls).not.toBe(first.balls)
    expect(second.balls[0]!.position).not.toBe(first.balls[0]!.position)
    expect(second.trails[0]!.times).not.toBe(first.trails[0]!.times)
    expect(second.visibility).not.toBe(first.visibility)
    expect(kernel.deriveAt({ ...spec, revision: 2 }, derived, 6, 1).specRevision).toBe(2)
    expect(kernel.deriveAt(spec, derived, 6, 2).seed).toBe(2)
  })

  it('does not call Math.random and has no clock or rendering imports', () => {
    const random = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must not be used by the deterministic kernel')
    })
    try {
      const spec = makeSpec({ surf: { fx: { ringEnabled: true, sparkEnabled: true, flashEnabled: true } } })
      expect(() => deriveSceneState(spec, withSplit(), 66, 987)).not.toThrow()
    } finally {
      random.mockRestore()
    }
    expect(deriveSource).not.toMatch(/\bMath\s*\.\s*random\b/)
    expect(deriveSource).not.toMatch(/\bDate\s*\.\s*now\b|\bperformance\s*\./)
    expect(deriveSource).not.toMatch(/from\s+['"][^'"]*(?:three|player|renderer)/)
  })
})
