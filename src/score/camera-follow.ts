// ── 时间轴相机跟随：视野相对容忍度 + 指数平滑（纯函数） ──────────────
//
// focusX 是轨道坐标；容忍度 UI 用「视野半宽比例」表示，避免谱宽/缩放
// 改变后同一个数值手感完全不同。平滑只作用于相机表现层，不参与任何
// 音符时间、点亮、撞击或球轨迹计算。

export type CameraFollowPhase = 'lead' | 'main' | 'tail'

export interface CameraFollowOptions {
  /** 当前实际焦点（未叠加画面偏移） */
  currentX: number
  /** 内核给出的原始跟随目标 */
  targetX: number
  /** 秒 */
  dt: number
  /** 0..0.5，允许球偏离画面中心多少个「视野半宽」后才开始追 */
  tolerance: number
  /** 0..1，越大越慢；0 = 无缓动 */
  smooth: number
  /** 当前视野半宽（轨道单位，通常取 surf.viewRadius） */
  viewHalfWidth: number
  /** 目标水平速度（轨道单位/秒），用于匀速前馈，消除“球先走、镜头后追” */
  targetVelocityX?: number
  phase?: CameraFollowPhase
  /** 跳转/首帧：直接吸附，不做跨谱面的长途追赶 */
  snap?: boolean
  minX?: number
  maxX?: number
}

export function clampCameraFocus(x: number, minX = 0, maxX = Number.POSITIVE_INFINITY): number {
  if (!Number.isFinite(x)) return Number.isFinite(minX) ? minX : 0
  return Math.max(minX, Math.min(maxX, x))
}

/**
 * 推进一帧焦点。
 *
 * 误差先扣掉容忍度，再只对「超出部分」做指数收敛。因此球在死区内时
 * 镜头完全不动；刚越过死区时也不会按全误差猛跳。lead/tail 阶段降低
 * 响应速度，让起点入场和终点飞出比主段更柔和。
 */
export function smoothCameraFollowX(opts: CameraFollowOptions): number {
  const minX = opts.minX ?? 0
  const maxX = opts.maxX ?? Number.POSITIVE_INFINITY
  const target = clampCameraFocus(opts.targetX, minX, maxX)
  if (opts.snap || !Number.isFinite(opts.currentX)) return target

  const current = clampCameraFocus(opts.currentX, minX, maxX)
  const halfWidth = Math.max(1e-4, opts.viewHalfWidth)
  const tol = clampCameraFocus(opts.tolerance, 0, 0.5) * halfWidth
  const err = target - current
  const excess = Math.abs(err) - tol
  if (excess <= 0) return current

  const s = clampCameraFocus(opts.smooth, 0, 1)
  // 0 → 18/s（约 56ms 时间常数）；0.55 → 4.4/s；1 → 1.1/s。
  const rate = 18 * 0.06 ** s
  const phaseScale = opts.phase === 'lead' || opts.phase === 'tail' ? 0.62 : 1
  const dt = Number.isFinite(opts.dt) ? Math.max(0, Math.min(opts.dt, 0.25)) : 0
  if (dt <= 0) return current
  const k = s <= 0 ? 1 : 1 - Math.exp(-rate * phaseScale * dt)
  const correction = excess * k
  const velocity = Number.isFinite(opts.targetVelocityX) ? opts.targetVelocityX! : 0
  // 只在速度方向与误差方向一致时前馈：目标朝镜头回来时不推镜头，
  // 反向/换段时也不会把旧速度带到新方向。
  const sameDirection = velocity * err > 0 ? velocity * dt * phaseScale : 0
  const step = Math.min(Math.abs(err), correction + Math.abs(sameDirection))
  return clampCameraFocus(current + Math.sign(err) * step, minX, maxX)
}

/** 旧存档 tolView 缺省：旧值是轨道单位（第五页 0..0.25、测试台常用 1.5），
 *  按当时相机的实际可见半宽换算为比例，并夹到新面板范围。 */
export function legacyToleranceToViewRatio(value: number, viewHalfWidth: number): number {
  if (!Number.isFinite(value)) return 0.08
  return clampCameraFocus(value / Math.max(1e-4, viewHalfWidth), 0, 0.5)
}
