// 圆晕几何度量（纯函数，无 three 依赖，可直接单测）。
//
// 渲染层用一个 [-1,1] 的平面画高斯软边环带，片元里丢弃 alpha < RING_DISCARD_ALPHA
// 的像素。若平面半宽没有覆盖「环半径 + 可见尾部」，极端参数（环很宽/很软/接近强度阈值、
// 或 shader 的最小归一化带宽 0.002 生效）下尾部会被平面边缘裁掉，表现为环带缺边或硬切。
// 这里统一求解一个与 shader 完全一致的最小半宽，保证任意参数下都不裁切。

export const RING_DISCARD_ALPHA = 0.002
/** 片元 shader 中归一化带宽的下限（与 RING_FS 的 max(uW, 0.002) 对齐） */
export const RING_SHADER_MIN_WIDTH = 0.002
const RING_TAIL_MARGIN = 1.08

export interface RingMetricsInput {
  /** 起始半径（内部单位） */
  r0: number
  /** 扩散倍数 */
  spread: number
  /** 环带宽度系数（×staffSpace） */
  width: number
  /** 冲击波（带宽随扩散增长） */
  wave: number
  /** 0..1 进度 */
  ease: number
  /** 软边指数 */
  soft: number
  /** 当前强度（0..1） */
  alpha: number
  staffSpace: number
}

export interface RingMetrics {
  radius: number
  /** 实际使用的带宽（内部单位，与 shader 一致） */
  width: number
  /** 平面半宽（mesh.scale） */
  half: number
  /** 传给 shader 的软边指数（已钳位） */
  soft: number
  /** 归一化环半径 */
  uR: number
  /** 归一化带宽（>= RING_SHADER_MIN_WIDTH） */
  uW: number
}

function finite(v: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}
function clampNum(v: number, lo: number, hi: number, fallback: number): number {
  return Math.max(lo, Math.min(hi, finite(v, fallback)))
}

export function ringMetrics(i: RingMetricsInput): RingMetrics {
  const staff = finite(i.staffSpace, 0) > 0 ? i.staffSpace : 1
  const soft = clampNum(i.soft, 1, 8, 2)
  const spread = clampNum(i.spread, 0, 32, 0)
  const wave = clampNum(i.wave, 0, 4, 0)
  const ease = clampNum(i.ease, 0, 1, 0)
  const alpha = clampNum(i.alpha, 0, 1, 0)
  const r0 = Math.max(0, finite(i.r0, staff * 0.5))
  const widthBase = Math.max(1e-5, clampNum(i.width, 0, 8, 0) * staff * (1 + wave * ease * 3))
  const radius = r0 * (1 + spread * ease)

  // 片元丢弃阈值反解可见尾部：|d-uR|/w <= tail 之外 alpha 已低于丢弃阈值
  const tail = alpha > RING_DISCARD_ALPHA
    ? Math.pow(Math.max(0, -2 * Math.log(RING_DISCARD_ALPHA / alpha)), 1 / soft) * RING_TAIL_MARGIN
    : 0
  const minTail = Math.min(0.5, RING_SHADER_MIN_WIDTH * tail)
  // half >= radius + width * tail，且 width >= max(widthBase, RING_SHADER_MIN_WIDTH * half)
  // 两式联立：half >= radius + widthBase*tail 且 half >= radius / (1 - minTail)
  const half = Math.max(
    radius + widthBase * tail,
    radius / (1 - minTail),
    radius + widthBase * 1.5,
    staff * 0.5,
  )
  const width = Math.max(widthBase, RING_SHADER_MIN_WIDTH * half)
  return { radius, width, half, soft, uR: radius / half, uW: width / half }
}
