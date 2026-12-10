/**
 * 小节渐进挂载控制器。
 *
 * 补挂一批小节后会刷新光标几何，而光标追赶又可能请求继续补挂；若不拦截，
 * 每次递归都会把目标推进到更后面的小节，长谱可在同一同步调用栈里排空，
 * 造成长任务甚至栈溢出。控制器把「同步补挂」变为不可重入：嵌套请求只安排
 * 下一帧泵，由外层循环或后续帧继续。
 */
export interface RevealControllerDeps {
  /** ensureToX 每轮最多挂载的小节数 */
  chunk: number
  /** 单次 ensureToX 的最大批数，剩余交给帧泵 */
  guard: number
  hasPending: () => boolean
  /** 已挂载小节前沿的用户坐标 */
  frontierX: () => number
  /** 真正执行挂载；内部刷新光标时可安全回调 ensureToX（会被识别为重入） */
  mount: (max: number) => number
  schedulePump: () => void
}

export interface RevealController {
  readonly locked: boolean
  /** 挂载一批；已在补挂中（嵌套调用）时返回 0。 */
  reveal(max: number): number
  /** 同步铺到 targetX，有批数上限；重入时只排帧泵，不开新循环。 */
  ensureToX(targetX: number): void
}

export function createRevealController(deps: RevealControllerDeps): RevealController {
  let active = false

  const reveal = (max: number): number => {
    if (active) return 0
    active = true
    try {
      return deps.mount(max)
    } finally {
      active = false
    }
  }

  const ensureToX = (targetX: number): void => {
    if (active) {
      if (deps.hasPending()) deps.schedulePump()
      return
    }
    let guard = 0
    while (deps.hasPending() && deps.frontierX() < targetX && guard < deps.guard) {
      const n = reveal(deps.chunk)
      guard++
      // 重排版/生成代号变化导致本批没有挂载：立即退出，绝不空转。
      if (n === 0) break
    }
    if (deps.hasPending()) deps.schedulePump()
  }

  return {
    get locked() {
      return active
    },
    reveal,
    ensureToX,
  }
}
