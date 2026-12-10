import type { ProjectSpec } from '../frame/spec'

export type Vec3 = readonly [number, number, number]
export type SegmentKind = 'head' | 'edge' | 'tail'

export interface KernelTarget {
  id: string
  time: number
  x: number
  y: number
  pathIdx: number
  color: number
  brightness: number
}

export interface KernelSegment {
  id: string
  kind: SegmentKind
  ta: number
  tb: number
  ax: number
  ay: number
  bx: number
  by: number
  aNode: number
  bNode: number
  dist: number
}

export interface KernelSplit {
  mainSeg: number
  mainSeg2: number
  branchSeg: number
  centerNode: number
  joinNode: number
  p3: Vec3
  center: Vec3
  p5: Vec3
}

export interface KernelTrack {
  id: string
  pathIdx: number
  color: number
  segs: KernelSegment[]
  prevSeg: number[]
  split?: KernelSplit
}

export interface DerivedScore {
  scoreId: string
  duration: number
  visualStart: number
  visualEnd: number
  total: number
  trackLength: number
  staffSpace: number
  ballRadius: number
  ballZ: number
  avOffset: number
  bloomPeak: number
  targets: KernelTarget[]
  tracks: KernelTrack[]
  mainWindow: { lo: number; hi: number } | null
}

export interface BallState {
  id: string
  trackId: string
  segIndex: number
  kind: SegmentKind
  pathIdx: number
  position: Vec3
  visible: boolean
  active: boolean
  radius: number
  color: number
  split: boolean
}

export interface TrailState {
  ballId: string
  times: Float32Array
  positions: Float32Array
  count: number
  headScale: number
  radius: number
}

export interface CameraState {
  mode: 'timeline' | 'free'
  focusX: number
  focusY: number
  radius: number
  rot: Vec3
  freePose: readonly number[]
  followTargetId: string | null
}

export interface RingState {
  eventId: number
  slot: number
  targetIdx: number
  position: Vec3
  age: number
  color: number
}

export interface SparkState {
  eventId: number
  slot: number
  position: Vec3
  color: Vec3
  life: number
}

export interface FlashState {
  eventId: number
  targetIdx: number
  age: number
  color: number
  brightness: number
}

export interface SceneState {
  frameIndex: number
  specRevision: number
  seed: number
  visualTime: number
  scoreTime: number
  balls: BallState[]
  trails: TrailState[]
  camera: CameraState
  lights: {
    litBoundary: number
    elemLit: Uint8Array
  }
  water: {
    phase: number
  }
  impacts: {
    rings: RingState[]
    sparks: SparkState[]
    flashes: FlashState[]
  }
  visibility: Uint8Array
  fx: {
    shadowDirty: boolean
    bloomThreshold: number
  }
}

export interface DeterministicInput {
  spec: ProjectSpec
  derived: DerivedScore
}
