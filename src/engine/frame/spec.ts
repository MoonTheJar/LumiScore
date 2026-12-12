import type { DevicePolicy } from '../../shared/device-capabilities'
import type { SurfSettings } from '../../3dpreview/settings-panel'
import type { SymbolEdits } from '../../shared/symbol-text'

export type ImpactTag = 'uniform' | 'material' | 'geometry' | 'layout' | 'device'

export type DeepMutable<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly []
    ? []
    : T extends readonly [infer Head, ...infer Tail]
      ? [DeepMutable<Head>, ...DeepMutable<Tail>]
      : T extends readonly (infer U)[]
        ? DeepMutable<U>[]
        : T extends object
          ? { -readonly [K in keyof T]: DeepMutable<T[K]> }
          : T

export interface ProjectSpec {
  readonly schemaVersion: 1
  readonly revision: number
  readonly scoreId: string
  readonly seed: number
  readonly score: {
    xml: string
    pathSvg?: string
    /** 第二页视觉编辑（对象格式，与 sessionStorage lumiscore.symbolEdits 同形） */
    symbolEdits: SymbolEdits
    links: Record<string, unknown>
    trajShape: Record<string, unknown>
  }
  readonly surf: SurfSettings
  readonly camera: {
    mode: 'timeline' | 'free'
    focusX: number
    focusY: number
    radius: number
    rot: readonly [number, number, number]
    freePose: readonly number[]
    followTargetId: string | null
    tol: number
    /** 0..1，镜头跟随平滑度；旧工程缺省由读取处兼容 */
    smooth?: number
    /** tol 的存储口径：true=视野半宽比例 */
    tolView?: boolean
    off: number
    offY: number
  }
  readonly time: {
    avOffsetSec: number
    axisLead: number
    axisTail: number
    speed: number
  }
  readonly device: DevicePolicy
}

export function freezeSpec<T extends object>(value: T): T {
  const clone = structuredClone(value)
  const seen = new WeakSet<object>()
  const walk = (item: unknown): void => {
    if (item === null || typeof item !== 'object' || seen.has(item)) return
    seen.add(item)
    Object.freeze(item)
    for (const key of Object.keys(item as Record<string, unknown>))
      walk((item as Record<string, unknown>)[key])
  }
  walk(clone)
  return clone
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((value, index) => deepEqual(value, b[index]))
  }
  const ak = Object.keys(a as Record<string, unknown>)
  const bk = Object.keys(b as Record<string, unknown>)
  if (ak.length !== bk.length) return false
  for (const key of ak) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false
    if (!deepEqual((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key])) return false
  }
  return true
}

const MATERIAL_KEYS: ReadonlyArray<keyof SurfSettings> = [
  'mat', 'matTune', 'scoreGlow', 'brightGround', 'glowGround', 'brightBall', 'glowBall',
  'brightLit', 'glowLit', 'lighting', 'theme', 'sceneTheme', 'pathColors', 'pathDefaultColors',
]
const GEOMETRY_KEYS: ReadonlyArray<keyof SurfSettings> = [
  'rise', 'groundWidth', 'groundWidthAuto', 'groundFade', 'trackLine', 'startLine', 'endLine',
]

export function diffSpec(a: ProjectSpec, b: ProjectSpec): ImpactTag[] {
  const tags = new Set<ImpactTag>()
  if (a.scoreId !== b.scoreId || !deepEqual(a.score, b.score)) tags.add('layout')
  if (MATERIAL_KEYS.some((key) => !deepEqual(a.surf[key], b.surf[key]))) tags.add('material')
  if (GEOMETRY_KEYS.some((key) => !deepEqual(a.surf[key], b.surf[key]))) tags.add('geometry')
  if (!deepEqual(a.device, b.device)) tags.add('device')
  if (!tags.size) tags.add('uniform')
  return [...tags]
}
