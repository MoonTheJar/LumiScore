// ── 每轨音色热替换调度（纯逻辑，零 Web Audio / Tone 依赖，可直接单测） ────────
// 核心不变量：
//  1. 同一轨的每次新任务分配递增序号，只有仍是最新序号的任务才能写状态/提交结果；
//     旧任务即使后完成也只会被 dispose，绝不覆盖新结果（修复 A→B 慢 A 后完成覆盖 B）。
//  2. 任务进行期间由调用方继续用原音色发声；加载失败不调用 commit，只上报 error。
//  3. 所有任务自身捕获错误，返回 Promise 永不 reject。

export type SoundPhase = 'download' | 'decode' | 'activate'

export interface SoundTaskProgress {
  phase: SoundPhase
  ratio: number
  loaded: number
  total: number
}

export interface SoundTaskState<TMeta> {
  loading: boolean
  progress: number | null
  phase?: SoundPhase | null
  phaseRatio?: number | null
  phaseLoaded?: number
  phaseTotal?: number
  error?: string | null
  meta: TMeta
}

export interface SoundTaskRunOptions<TValue, TMeta> {
  key: string
  meta: TMeta
  initialPhase: SoundPhase | null
  isAlive(): boolean
  onUpdate(state: SoundTaskState<TMeta>): void
  build(
    isCurrent: () => boolean,
    onDetail: (d: SoundTaskProgress) => void,
  ): Promise<{ value: TValue; meta: TMeta }>
  /** 仅最新且存活时调用；返回 false 表示目标已不存在（runner 会负责 dispose） */
  commit(value: TValue): boolean
  releaseOld(): void
  dispose(value: TValue): void
}

export class SoundTaskRunner {
  private seq = new Map<string, number>()

  cancelKey(key: string): void {
    this.seq.set(key, (this.seq.get(key) ?? 0) + 1)
  }

  cancelAll(): void {
    for (const [k, v] of this.seq) this.seq.set(k, v + 1)
  }

  run<TValue, TMeta>(opts: SoundTaskRunOptions<TValue, TMeta>): Promise<void> {
    const seq = (this.seq.get(opts.key) ?? 0) + 1
    this.seq.set(opts.key, seq)
    const isCurrent = (): boolean => this.seq.get(opts.key) === seq && opts.isAlive()

    const initial: SoundTaskState<TMeta> = {
      loading: true,
      progress: 0,
      phase: opts.initialPhase,
      phaseRatio: 0,
      meta: opts.meta,
    }
    opts.onUpdate(initial)

    let lastPhase: SoundPhase | null = opts.initialPhase
    let lastRatio = 0
    const onDetail = (d: SoundTaskProgress): void => {
      if (!isCurrent()) return
      const ratio = Math.max(0, Math.min(1, d.ratio))
      if (d.phase !== lastPhase || Math.abs(ratio - lastRatio) >= 0.01 || ratio >= 1) {
        lastPhase = d.phase
        lastRatio = ratio
        opts.onUpdate({
          loading: true,
          progress: ratio,
          phase: d.phase,
          phaseRatio: ratio,
          phaseLoaded: d.loaded,
          phaseTotal: d.total,
          meta: opts.meta,
        })
      }
    }

    return (async () => {
      try {
        const built = await opts.build(isCurrent, onDetail)
        if (!isCurrent()) {
          opts.dispose(built.value)
          return
        }
        if (!opts.commit(built.value)) {
          opts.dispose(built.value)
          return
        }
        opts.releaseOld()
        opts.onUpdate({
          loading: false,
          progress: null,
          phase: null,
          phaseRatio: null,
          error: null,
          meta: built.meta,
        })
      } catch (err) {
        if (!isCurrent()) return
        // 错误名字（如 Stale instrument task 的 AbortError）若由过期检查抛出也不覆盖当前任务
        opts.onUpdate({
          loading: false,
          progress: null,
          phase: null,
          phaseRatio: null,
          error: err instanceof Error ? err.message : String(err),
          meta: opts.meta,
        })
      }
    })()
  }
}
