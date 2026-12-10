// 画面比例：顶栏辅助虚线与视频/图片/SVG 导出裁剪共用同一张表、同一个“居中裁剪”口径。
// 预设只读；custom 的宽高由用户输入并持久化。

export interface AspectRatio {
  id: string
  ratio: number
  color: string
}

export const ASPECT_RATIOS: AspectRatio[] = [
  { id: "4:3", ratio: 4 / 3, color: "#FF6B35" },
  { id: "16:9", ratio: 16 / 9, color: "#00A8FF" },
  { id: "1.85:1", ratio: 1.85, color: "#2ECC71" },
  { id: "2.39:1", ratio: 2.39, color: "#00B894" },
  { id: "1:1", ratio: 1, color: "#95A5A6" },
  { id: "9:16", ratio: 9 / 16, color: "#005B96" },
  { id: "3:4", ratio: 3 / 4, color: "#A04000" },
  { id: "4:5", ratio: 4 / 5, color: "#9B59B6" },
]

const CUSTOM_KEY = "lumiscore.aspect.custom"
export interface CustomAspect { w: number; h: number }

export function sanitizeAspectWidth(value: unknown, fallback = 16): number {
  const n = typeof value === "number" ? value : Number.parseFloat(String(value))
  return Number.isFinite(n) ? Math.max(1, Math.min(100000, n)) : fallback
}

export function loadCustomAspect(): CustomAspect {
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_KEY) ?? "null") as Partial<CustomAspect> | null
    return {
      w: sanitizeAspectWidth(raw?.w, 16),
      h: sanitizeAspectWidth(raw?.h, 9),
    }
  } catch {
    return { w: 16, h: 9 }
  }
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a), y = Math.abs(b)
  while (y > 0) { const r = x % y; x = y; y = r }
  return x || 1
}

export function saveCustomAspect(value: CustomAspect): CustomAspect {
  const w = sanitizeAspectWidth(value.w, 16)
  const h = sanitizeAspectWidth(value.h, 9)
  // 整数宽高按最大公约数化简；小数比例保持原样，避免擅自取整。
  const divisor = Number.isInteger(w) && Number.isInteger(h) ? gcd(w, h) : 1
  const next = { w: w / divisor, h: h / divisor }
  try { localStorage.setItem(CUSTOM_KEY, JSON.stringify(next)) } catch { /* 隐私模式 */ }
  return next
}

export function ratioById(id: string | null | undefined, custom?: CustomAspect): number | null {
  if (!id || id === "source") return null
  if (id === "custom") {
    const c = custom ?? loadCustomAspect()
    return c.w / c.h
  }
  return ASPECT_RATIOS.find((r) => r.id === id)?.ratio ?? null
}

/** 居中裁剪框：让裁剪画面至少两条对边贴满画布，另两条对边之外的是裁掉的。 */
export function cropRectFor(
  w: number,
  h: number,
  ratio: number,
): { x: number; y: number; w: number; h: number } {
  const canvasRatio = w / Math.max(1e-6, h)
  let cw = w
  let ch = h
  if (canvasRatio > ratio) {
    ch = h
    cw = h * ratio
  } else {
    cw = w
    ch = w / ratio
  }
  return { x: (w - cw) / 2, y: (h - ch) / 2, w: cw, h: ch }
}
