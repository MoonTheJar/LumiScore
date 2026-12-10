export interface FrameMismatch {
  frame: number
  path?: string
}

export function findFirstMismatch(
  count: number,
  mismatchAt: (frame: number) => FrameMismatch | null,
): FrameMismatch | null {
  if (!Number.isInteger(count) || count < 0) throw new Error('帧数必须是非负整数')
  if (count === 0 || mismatchAt(count - 1) === null) return null
  let lo = 0
  let hi = count - 1
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (mismatchAt(mid)) hi = mid
    else lo = mid + 1
  }
  return mismatchAt(lo) ?? { frame: lo }
}
