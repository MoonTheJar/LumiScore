export const LOGICAL_FPS = 60

export function exportFrameToLogical(frame: number, fps: number): number {
  if (!Number.isFinite(frame) || !Number.isFinite(fps) || fps <= 0)
    throw new Error(`非法导出帧映射：${frame} @ ${fps}fps`)
  return Math.round((frame * LOGICAL_FPS) / fps)
}

export function secondsToLogical(seconds: number): number {
  return Math.round(seconds * LOGICAL_FPS)
}
