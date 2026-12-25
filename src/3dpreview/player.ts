// ═══════════════════════════════════════════════════════════════════════
// 播放系统（音频执行器）：
//   MIDI 解析（@tonejs/midi，保留轨名/乐器标记）→ 每轨独立音色（采样/合成器补丁）
//   → 每轨 Gain（音量/静音）→ 音符按 (事件秒 / speed) 直接投递到 AudioContext 时间轴
//   （唯一事件源 + 单处变速；进度/时间一律读 playbackEngine 单一播放头）
//   音色自动对应：导入轨标记（轨名/乐器名）→ 对应音色；未识别自动回退钢琴
// ═══════════════════════════════════════════════════════════════════════
import { Gain, Limiter, getContext, getDestination, start as toneStart } from 'tone'
import { playbackEngine } from '../engine/playback/PlaybackEngine'
import { setSoundfontInUseProvider } from './smplr-soundfont'
import { createInstrument, gmProgramToInstrumentId, matchInstrumentName, resolveSoundfontName, type CreateInstrumentOptions, type InstrumentId, type InstrumentRuntime, type SoundSourceKind } from './instruments'
import type { SoundLoadDetail } from './smplr-soundfont'
import { migrateTrackPrefsName, patchTrackPref, readTrackPrefs, type TrackPref, type TrackSoundPref } from '../shared/track-prefs'
import { SoundTaskRunner } from './sound-tasks'

export type PlayerState = 'idle' | 'loading' | 'ready' | 'playing'

/** 音色选择（音轨面板下拉）：auto=三级兜底链，其余为强制音源/在线音色 */
export type SoundTarget =
  | { kind: 'auto' }
  | { kind: 'online'; sfName: string }
  | { kind: 'pianoSample' }
  | { kind: 'synth' }

function targetToPref(t: SoundTarget): TrackSoundPref {
  return t.kind === 'online' ? { kind: 'online', sfName: t.sfName } : { kind: t.kind }
}
function prefToTarget(p: TrackSoundPref): SoundTarget {
  if (p.kind === 'online' && p.sfName) return { kind: 'online', sfName: p.sfName }
  if (p.kind === 'pianoSample') return { kind: 'pianoSample' }
  if (p.kind === 'synth') return { kind: 'synth' }
  return { kind: 'auto' }
}

/** 每轨音色状态（供面板显示当前生效音源与加载进度） */
export interface TrackSoundState {
  /** 当前实际正在发声的音源（后台加载期间保持原音色发声） */
  source: SoundSourceKind | 'loading'
  /** 0-1 综合加载进度；null = 无进行中的加载 */
  progress: number | null
  /** 用户选择的目标音色 */
  target: SoundTarget
  /** 是否正在后台加载目标音色 */
  loading?: boolean
  /** 当前加载阶段（下载 / 解码 / 激活） */
  phase?: SoundLoadDetail['phase'] | null
  /** 当前阶段 0–1 进度 */
  phaseRatio?: number | null
  phaseLoaded?: number
  phaseTotal?: number
  /** 目标音色加载失败原因；null/undefined 表示正常（失败时保留原音色发声） */
  error?: string | null
}

export interface MidiNote {
  pitch: number // 0-127
  time: number // 秒
  duration: number // 秒
  velocity: number // 0-1
}
export interface MidiTrack {
  id: string
  name: string // 轨名/乐器名（原始标记）
  instrumentId: InstrumentId // 自动映射结果
  /** smplr 在线 soundfont 音色名；null = 鼓组或无对应采样（用合成器） */
  sfName: string | null
  /** 轨名是否命中已知乐器（false 时界面显示原名） */
  instrumentKnown: boolean
  channel: number // 轨索引（点亮颜色 trackColors[channel]）
  notes: MidiNote[]
}
export interface ParsedMidi {
  name: string
  duration: number // 秒
  bpm: number
  timeSignature: [number, number]
  tracks: MidiTrack[]
}

export interface PlayerCallbacks {
  onProgress(t: number): void
  onEnd(): void
  onState(s: PlayerState): void
}

// ── MIDI 解析 ───────────────────────────────────────────────────────
/**
 * 播放源选择：默认标准 MIDI（XML 生成）；用户在设置里显式选择后才用原始 MIDI。
 * 第五页球段与点亮使用当前播放源的真实事件时间戳。
 */
export function playbackMidiB64(): string | null {
  const std = sessionStorage.getItem('lumiscore.midi')
  if (!std) return sessionStorage.getItem('lumiscore.midiOrig')
  let useOrig = false
  try {
    useOrig = localStorage.getItem('lumiscore.playOriginal') === '1'
  } catch {
    /* noop */
  }
  return useOrig ? sessionStorage.getItem('lumiscore.midiOrig') ?? std : std
}

let midiModuleLoad: Promise<typeof import('@tonejs/midi')> | null = null
function loadMidiModule(): Promise<typeof import('@tonejs/midi')> {
  if (!midiModuleLoad) midiModuleLoad = import('@tonejs/midi')
  return midiModuleLoad
}

/**
 * 修复轨名编码：xmlToMidi 按 SMF 惯例写 UTF-8 字节，而 @tonejs/midi 把
 * meta 文本当 Latin-1 逐字节读（「右手」会变成 å³æ）。能按合法 UTF-8
 * 解回就解回，否则保留原始串（真实 Latin-1 名字如 café 会校验失败而原样保留）。
 */
function decodeTrackName(raw: string): string {
  if (!raw) return raw
  const bytes = Uint8Array.from([...raw].map((c) => c.charCodeAt(0) & 0xff))
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return raw
  }
}

export async function parseMidiBytes(bytes: Uint8Array, name = 'Untitled'): Promise<ParsedMidi> {
  const { Midi } = await loadMidiModule()
  const midi = new Midi(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
  const tracks = midi.tracks
    .filter((t) => t.notes.length > 0)
    .map((t, i) => {
      const notes: MidiNote[] = t.notes.map((n) => ({
        pitch: n.midi,
        time: n.time,
        duration: Math.max(n.duration, 0.05), // 最小可视时长
        velocity: n.velocity,
      }))
      notes.sort((a, b) => a.time - b.time) // 升序不变量（调度二分依赖）
      const rawName = decodeTrackName(t.name ?? t.instrument?.name ?? '')
      const family = t.instrument?.family ?? ''
      // 归类顺序：轨名关键词（最具体）→ GM 音色号（弦乐/提琴/铜管等不再误挂钢琴）→ 钢琴兜底
      let matched = matchInstrumentName(rawName || family) ?? gmProgramToInstrumentId(t.instrument?.number)
      // 「右手 / 左手」是钢琴大谱表的声部名：归入钢琴组（音色也是钢琴）
      if (!matched && /(右手|左手|\bright\b|\bleft\b|\br\s*h\b|\bl\s*h\b)/i.test(rawName)) {
        matched = 'piano'
      }
      const instrumentId: InstrumentId = family && /drum|perc|鼓|打击/i.test(family)
        ? 'drums'
        : matched ?? 'piano' // 未识别 → 音色自动回退钢琴
      // 在线音色：MIDI program change 优先（作者指定），轨名关键词兜底
      const sfName = resolveSoundfontName(
        typeof t.instrument?.number === 'number' ? t.instrument.number : null,
        family,
        rawName,
      )
      return {
        id: `track-${i}`,
        name: rawName,
        instrumentId,
        sfName: instrumentId === 'drums' ? null : sfName,
        instrumentKnown: matched !== null,
        channel: i,
        notes,
      }
    })
  if (!tracks.length) throw new Error('MIDI contains no playable notes.')
  const bpm = midi.header.tempos[0]?.bpm ?? 120
  const ts = midi.header.timeSignatures[0]?.timeSignature ?? [4, 4]
  return {
    name: name.replace(/\.mid[i]?$/i, ''),
    duration: midi.duration,
    bpm,
    timeSignature: [ts[0] ?? 4, ts[1] ?? 4],
    tracks,
  }
}

// 把乐器出口接到每轨 Gain：原生节点（smplr）与 Tone 节点混用，
// 任何连接异常都不允许向上抛（接不上最坏只是该轨无声，不能拖死播放）
function safeConnectOutput(inst: InstrumentRuntime, gain: Gain): void {
  try {
    inst.output.connect(gain)
  } catch {
    try {
      const ng = (gain as unknown as { _gainNode?: AudioNode })._gainNode
      if (ng) inst.output.connect(ng)
    } catch { /* 放弃接线，保证不抛 */ }
  }
}

// 并发受限的 map：最多同时跑 limit 个任务，结果与 Promise.allSettled 同构。
// 大总谱同时建 20 条音色会把网络/解码/主线程一起打满，这是卡顿与进度停滞的主因。
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      try {
        results[i] = { status: 'fulfilled', value: await fn(items[i]!, i) }
      } catch (reason) {
        results[i] = { status: 'rejected', reason }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

// ── 播放器（Part 单入口 + latest-wins 守卫） ─────────────────────────
interface TrackRuntime {
  inst: InstrumentRuntime
  gain: Gain
  volume: number // 0-1.5（用户音量，100% 默认 = 1.0）
  muted: boolean
  source?: SoundSourceKind
}

function safeDisposeRuntime(inst: InstrumentRuntime): void {
  try { inst.dispose() } catch { /* noop */ }
}

export class ScorePlayer {
  private midi: ParsedMidi | null = null
  private trackMap = new Map<string, TrackRuntime>()
  private master: Gain | null = null
  private limiter: Limiter | null = null
  private masterVol = 1.0
  private callbacks: PlayerCallbacks
  private state: PlayerState = 'idle'
  // 播放进度（MusicTime）一律来自唯一播放头 playbackEngine（单播放头原则），
  // 本类只做「音频执行器」：把 lookahead 窗口内的未来音符按 (事件秒 / speed) 投递到
  // AudioContext 时间轴，不在画面侧二次变速。
  private offset = 0 // seek 落点（非播放态回显；播放中实际进度读引擎）
  private playGeneration = 0
  private rafId: number | null = null
  private ended = false
  // 增量调度状态：每轨「下一个待调度音符」索引（notes 升序不变量）+ 兜底定时器。
  // 不能一次性调度全曲：pause/seek 后已排队的未来音符无法取消（smplr 内部
  // Scheduler 队列 stop() 不清、Tone 合成器 release 只作用于已发声 voice），
  // 会表现为暂停后音乐继续响、seek 后新旧两套音符叠加。lookahead 窗口取
  // 0.18s < smplr 内部 lookahead(200ms)，音符总是立即建 voice，releaseAll
  // 能把窗口内全部取消（Sampler 路径 source.stop(t<start) 天然取消）。
  private schedIdx: number[] = []
  private schedTimer: number | null = null
  // 音色状态（每轨当前生效音源 / 加载进度 / 用户选择），面板订阅刷新
  private soundState = new Map<string, TrackSoundState>()
  private soundListeners = new Set<(trackIds: string[]) => void>()
  /** 每轨独立的音色请求调度器（latest-wins；纯逻辑见 sound-tasks.ts） */
  private soundRunner = new SoundTaskRunner()
  /** 热替换退场的旧音色：先 releaseAll 让余音自然衰减，延迟 dispose 防咔哒声 */
  private retired = new Map<InstrumentRuntime, number>()
  /** load/dispose 代数：热切换异步完成后校验，防止把旧结果接进新谱 */
  private loadGen = 0
  /** 音轨偏好键用的曲名（与工程包 / 第三页路径同口径的 sessionStorage 曲名） */
  private prefsName = 'score'

  constructor(cb: PlayerCallbacks) {
    this.callbacks = cb
    // 资源面板「使用中」= 某轨显式选用了该在线音色；
    // 自动兜底拉取不算，避免「刚下载完还没选就显示使用中」
    setSoundfontInUseProvider((sfName) => this.isSoundfontAssigned(sfName))
  }

  /** 该在线音色是否被某轨显式选用且已生效（音轨面板下拉指定） */
  private isSoundfontAssigned(sfName: string): boolean {
    for (const st of this.soundState.values()) {
      if (st.source === 'online' && st.target.kind === 'online' && st.target.sfName === sfName) return true
    }
    return false
  }

  get duration(): number { return this.midi?.duration ?? 0 }
  get playing(): boolean { return this.state === 'playing' }
  get tracks(): MidiTrack[] { return this.midi?.tracks ?? [] }
  get currentTime(): number { return playbackEngine.now() }

  private setState(s: PlayerState): void {
    this.state = s
    this.callbacks.onState(s)
  }

  /**
   * 加载 MIDI 并立即准备好可播放状态（非阻塞音色）：先为每轨装本地合成器兜底并
   * setState('ready')，乐谱渲染/下一步不再干等在线音色下载与解码；在线音色/采样
   * 在后台按每轨独立代数热替换，完成后通过 onTrackSound 通知面板与发声链。
   */
  async load(bytes: Uint8Array, name?: string, onProgress?: (frac: number, label?: string) => void): Promise<void> {
    this.stop()
    this.loadGen++
    const gen = this.loadGen
    this.soundState.clear()
    this.soundRunner.cancelAll()
    this.setState('loading')
    this.prefsName = name ?? sessionStorage.getItem('lumiscore.name') ?? 'score'
    const trackPrefs = readTrackPrefs(this.prefsName)
    try {
      const parsed = await parseMidiBytes(bytes, name)
      if (gen !== this.loadGen) return
      this.midi = parsed
      this.disposeTracks()
      if (!this.master) {
        this.limiter = new Limiter(-1)
        this.limiter.toDestination()
        this.master = new Gain(this.masterVol).connect(this.limiter)
      }
      const perTrackGain = 1.0
      const trackList = this.midi.tracks
      // 占位音色立即并行建好（纯本地 synth，零网络/零采样解码）
      const placeholders = await Promise.all(trackList.map(async (tr) => {
        const inst = await createInstrument(tr.instrumentId, null, { force: 'synth' })
        const gain = new Gain(perTrackGain).connect(this.master!)
        safeConnectOutput(inst, gain)
        return { tr, inst, gain }
      }))
      if (gen !== this.loadGen) {
        for (const p of placeholders) { safeDisposeRuntime(p.inst); try { p.gain.dispose() } catch { /* noop */ } }
        return
      }
      for (const { tr, inst, gain } of placeholders) {
        const pref: TrackPref | undefined = trackPrefs[`t${tr.channel}`]
        const rt: TrackRuntime = { inst, gain, volume: 1.0, muted: false, source: 'synth' }
        if (pref?.volume !== undefined) rt.volume = Math.max(0, Math.min(1.5, pref.volume))
        if (pref?.muted !== undefined) rt.muted = pref.muted
        rt.gain.gain.value = rt.muted ? 0 : rt.volume
        this.trackMap.set(tr.id, rt)
        const target: SoundTarget = pref?.sound ? prefToTarget(pref.sound) : { kind: 'auto' }
        this.soundState.set(tr.id, { source: 'synth', progress: target.kind === 'synth' ? null : 0, target, loading: target.kind !== 'synth', phase: target.kind === 'synth' ? null : 'download', phaseRatio: 0 })
      }
      this.offset = 0
      this.ended = false
      playbackEngine.setDuration(this.midi.duration)
      playbackEngine.stop()
      this.setState('ready')
      onProgress?.(1, '')

      // 后台异步构建目标音色：同 sfName 底层共享同一个下载/解码任务，不阻塞 ready。
      // 限制 4 个外部流程并发推进，避免多轨同时读 IndexedDB/解析文本尖峰。
      void mapLimit(trackList, 4, async (tr) => {
        if (gen !== this.loadGen) return
        const target = this.soundState.get(tr.id)?.target ?? { kind: 'auto' as const }
        if (target.kind === 'synth') {
          // 占位本身就是 synth，直接标记已生效
          this.soundState.set(tr.id, { source: 'synth', progress: null, target, loading: false, phase: null, phaseRatio: null, error: null })
          this.emitSound([tr.id])
          return
        }
        await this.runSoundTask(tr, target, gen, false)
      })
    } catch (e) {
      if (gen === this.loadGen) this.setState('idle')
      throw e
    }
  }

  /** 当前谱面动态偏好键：用户改过曲名时把旧曲名偏好迁到新曲名，避免跨页/刷新后“音色丢失”。 */
  private effectivePrefsName(): string {
    try {
      const ssName = sessionStorage.getItem('lumiscore.name')?.trim()
      if (ssName && ssName !== this.prefsName) this.prefsName = migrateTrackPrefsName(this.prefsName, ssName)
    } catch { /* noop */ }
    return this.prefsName
  }

  private retireRuntime(inst: InstrumentRuntime): void {
    try { inst.releaseAll() } catch { /* noop */ }
    const timer = window.setTimeout(() => {
      this.retired.delete(inst)
      safeDisposeRuntime(inst)
    }, 1600)
    this.retired.set(inst, timer)
  }

  /** 构建一轨目标音色（纯构建，不做热替换决策） */
  private async buildInstrumentDetailed(
    tr: MidiTrack,
    target: SoundTarget,
    onDetail: (d: SoundLoadDetail) => void,
  ): Promise<{ inst: InstrumentRuntime; source: SoundSourceKind }> {
    let source: SoundSourceKind = 'synth'
    const buildOpts: CreateInstrumentOptions = {
      onDetail,
      onSource: (src: SoundSourceKind) => { source = src },
    }
    if (target.kind === 'pianoSample' || target.kind === 'synth' || target.kind === 'online') buildOpts.force = target.kind
    const sfName = target.kind === 'online' ? target.sfName : target.kind === 'auto' ? tr.sfName : null
    const inst = await createInstrument(tr.instrumentId, sfName, buildOpts)
    return { inst, source }
  }

  /** 单轨音色任务（latest-wins）：成功原子热替换，失败保留当前发声音色并记录原因 */
  private runSoundTask(tr: MidiTrack, target: SoundTarget, gen: number, persist: boolean): Promise<void> {
    if (persist) {
      const name = this.effectivePrefsName()
      patchTrackPref(name, tr.channel, { sound: targetToPref(target) })
    }
    const prev = this.soundState.get(tr.id)
    return this.soundRunner.run<InstrumentRuntime, { target: SoundTarget; source: SoundSourceKind | 'loading' }>({
      key: tr.id,
      meta: { target, source: prev?.source ?? 'synth' },
      initialPhase: target.kind === 'synth' ? null : 'download',
      isAlive: () => this.loadGen === gen && this.trackMap.has(tr.id),
      onUpdate: (st) => {
        this.soundState.set(tr.id, {
          source: st.meta.source,
          target: st.meta.target,
          loading: st.loading,
          progress: st.progress,
          phase: st.phase ?? null,
          phaseRatio: st.phaseRatio ?? null,
          phaseLoaded: st.phaseLoaded ?? 0,
          phaseTotal: st.phaseTotal ?? 0,
          error: st.error ?? null,
        })
        this.emitSound([tr.id])
      },
      build: async (_isCurrent, onDetail) => {
        const { inst, source } = await this.buildInstrumentDetailed(tr, target, onDetail)
        return { value: inst, meta: { target, source } }
      },
      commit: (inst) => {
        const rt = this.trackMap.get(tr.id)
        if (!rt) return false
        safeConnectOutput(inst, rt.gain)
        this.retireRuntime(rt.inst)
        this.trackMap.set(tr.id, { inst, gain: rt.gain, volume: rt.volume, muted: rt.muted })
        return true
      },
      releaseOld: () => undefined, // 旧实例已在 commit 中 retireRuntime
      dispose: safeDisposeRuntime,
    })
  }

  /** 读取每轨音色状态（当前实际发声音源 / 加载进度 / 用户目标 / 错误） */
  getTrackSoundState(trackId: string): TrackSoundState | null {
    return this.soundState.get(trackId) ?? null
  }

  /** 订阅音色状态变化（进度/落点/手动切换）；返回取消函数 */
  onTrackSound(cb: (trackIds: string[]) => void): () => void {
    this.soundListeners.add(cb)
    return () => this.soundListeners.delete(cb)
  }

  private emitSound(ids: string[]): void {
    for (const fn of this.soundListeners) {
      try { fn(ids) } catch { /* 面板回调异常不拖播放 */ }
    }
  }

  /**
   * 手动切换一组轨的音色：立即持久化目标并把面板置为加载态，后台就绪后热替换
   * （gain/音量/静音保留，播放中可切）；同一轨多次切换只认最后一次，失败保留原音色并提示。
   */
  setTrackSound(trackIds: string[], target: SoundTarget): void {
    if (!this.midi) return
    const gen = this.loadGen
    for (const id of trackIds) {
      const tr = this.midi.tracks.find((t) => t.id === id)
      if (!tr) continue
      void this.runSoundTask(tr, target, gen, true)
    }
  }

  /** 失败后按当前目标重试该轨音色 */
  retryTrackSound(trackId: string): void {
    const target = this.soundState.get(trackId)?.target
    if (target) this.setTrackSound([trackId], target)
  }

  /** 主音量（0-1.5，100% 默认），播放条音量滑杆。上限由主链 limiter 固定 */
  setMasterVolume(v: number): void {
    this.masterVol = Math.max(0, Math.min(1.5, v))
    this.master?.gain.rampTo(this.masterVol, 0.05)
  }

  /** 每轨音量（0-1.5 线性，100% 默认，平滑过渡） */
  setTrackVolume(trackId: string, v: number): void {
    const tr = this.trackMap.get(trackId)
    if (!tr) return
    tr.volume = Math.max(0, Math.min(1.5, v))
    if (!tr.muted) tr.gain.gain.rampTo(tr.volume, 0.05)
    const midi = this.midi?.tracks.find((t) => t.id === trackId)
    if (midi) patchTrackPref(this.effectivePrefsName(), midi.channel, { volume: tr.volume })
  }

  /** 读取每轨当前音量（0-1.5；不存在返回默认 1.0），供音量滑杆回显 */
  getTrackVolume(trackId: string): number {
    return this.trackMap.get(trackId)?.volume ?? 1.0
  }

  /** 每轨静音开关（播放控制） */
  setTrackMute(trackId: string, muted: boolean): void {
    const tr = this.trackMap.get(trackId)
    if (!tr) return
    tr.muted = muted
    tr.gain.gain.rampTo(muted ? 0 : tr.volume, 0.05)
    const midi = this.midi?.tracks.find((t) => t.id === trackId)
    if (midi) patchTrackPref(this.effectivePrefsName(), midi.channel, { muted })
  }

  /** 读取每轨静音状态（面板回显以播放器真实状态为准，换谱后不再脱节） */
  getTrackMute(trackId: string): boolean {
    return this.trackMap.get(trackId)?.muted ?? false
  }

  async play(fromTime?: number): Promise<void> {
    if (!this.midi) return
    const gen = ++this.playGeneration
    // 允许负 startFrom（lead-in 留白）：播放头在留白段静默推进，音乐 0 时刻才响
    const startFrom = fromTime ?? (this.ended ? 0 : playbackEngine.now())
    await toneStart()
    if (gen !== this.playGeneration) return // 期间被 pause/stop/seek 打断

    // 增量调度：只初始化各轨起始索引，音符由 scheduleUpcoming() 按 lookahead
    // 窗口逐帧投递（见字段注释——全量调度会让 pause/seek 留下无法取消的队列）。
    this.releaseAll()
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId) // 播放中 seek/变速：旧 tick 链作废，只留新链
      this.rafId = null
    }
    // 显式起点与播放头不一致（如从 -axisLead 起播）→ 先锚定播放头
    if (fromTime !== undefined && Math.abs(playbackEngine.now() - startFrom) > 1e-6) {
      playbackEngine.seek(startFrom)
    }
    this.schedIdx = this.midi.tracks.map((tr) => {
      const notes = tr.notes
      let lo = 0, hi = notes.length
      while (lo < hi) { const mid = (lo + hi) >>> 1; if (notes[mid]!.time < startFrom - 1e-6) lo = mid + 1; else hi = mid }
      return lo
    })
    this.offset = startFrom
    this.ended = false
    playbackEngine.play() // 播放头锚定当前音频钟：MusicTime 从此按 speed 连续前进
    this.setState('playing')
    this.startSchedTimer()
    this.scheduleUpcoming()
    this.tick()
  }

  /** 音频秒 lookahead：窗口内音符提前投递到 AudioContext 时间轴 */
  private static SCHEDULE_AHEAD = 0.18

  /** 把 (musicNow, musicNow + ahead] 窗口内的音符投递出去（幂等：schedIdx 单调推进） */
  private scheduleUpcoming(): void {
    if (!this.midi || this.state !== 'playing') return
    const spd = playbackEngine.speed
    const ctxNow = getContext().currentTime
    const musicNow = playbackEngine.now()
    const horizon = musicNow + ScorePlayer.SCHEDULE_AHEAD * spd // 音乐秒
    for (let ti = 0; ti < this.midi.tracks.length; ti++) {
      const track = this.midi.tracks[ti]!
      const inst = this.trackMap.get(track.id)?.inst
      if (!inst) continue
      const notes = track.notes
      let i = this.schedIdx[ti] ?? 0
      while (i < notes.length && notes[i]!.time < horizon) {
        const n = notes[i]!
        const at = ctxNow + Math.max(0, n.time - musicNow) / spd
        inst.triggerAttackRelease(
          midiToNoteName(n.pitch),
          Math.max(0.02, n.duration / spd),
          at,
          Math.min(1, Math.max(0.001, n.velocity)),
        )
        i++
      }
      this.schedIdx[ti] = i
    }
  }

  /** 调度兜底定时器：rAF 被节流/卡顿时保证音符照常投递（幂等，与 tick 并存安全） */
  private startSchedTimer(): void {
    this.stopSchedTimer()
    this.schedTimer = window.setInterval(() => this.scheduleUpcoming(), 120)
  }
  private stopSchedTimer(): void {
    if (this.schedTimer !== null) {
      window.clearInterval(this.schedTimer)
      this.schedTimer = null
    }
  }

  pause(): void {
    if (this.state !== 'playing') return
    this.playGeneration++
    this.stopSchedTimer()
    playbackEngine.pause()
    this.offset = playbackEngine.now()
    this.releaseAll()
    this.setState('ready')
  }

  stop(): void {
    this.playGeneration++
    this.stopSchedTimer()
    this.ended = false
    playbackEngine.stop()
    this.offset = 0
    this.releaseAll()
    this.setState('idle')
    this.callbacks.onProgress(0)
  }

  seek(t: number): void {
    const wasPlaying = this.state === 'playing'
    if (wasPlaying) this.pause()
    this.playGeneration++
    // 允许负目标（lead-in 留白）：第五页从 -axisLead 起播——留白段播放头静默推进，
    // 0 时刻音乐才开始响（球正好从起点线落到首个符头）。下限放宽到 -1000s。
    const target = Math.max(-1e3, Math.min(t, this.duration))
    playbackEngine.seek(target)
    this.offset = target
    this.releaseAll()
    if (this.ended && this.offset < this.duration - 0.01) this.ended = false
    if (wasPlaying) void this.play(this.offset)
    else this.callbacks.onProgress(this.offset)
  }

  setSpeed(s: number): void {
    const ns = s > 0 ? s : 1
    if (ns === playbackEngine.speed) return
    const wasPlaying = this.state === 'playing'
    playbackEngine.setSpeed(ns) // 旧速下取样当前 MusicTime，新速从同一点继续（不跳变）
    if (wasPlaying && this.midi) {
      this.playGeneration++
      this.stopSchedTimer()
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId)
        this.rafId = null
      }
      // 以新速重算余下音符的音频时间并重投递（offset 已在引擎内锚定）
      const pos = playbackEngine.now()
      this.offset = pos
      this.releaseAll()
      void this.play(pos)
    }
  }

  private releaseAll(): void {
    for (const tr of this.trackMap.values()) {
      try { tr.inst.releaseAll() } catch { /* noop */ }
    }
  }

  private disposeTracks(): void {
    for (const timer of this.retired.values()) window.clearTimeout(timer)
    for (const inst of this.retired.keys()) safeDisposeRuntime(inst)
    this.retired.clear()
    for (const tr of this.trackMap.values()) {
      try { tr.inst.dispose(); tr.gain.dispose() } catch { /* noop */ }
    }
    this.trackMap.clear()
  }

  private tick = (): void => {
    if (this.state !== 'playing') return
    this.scheduleUpcoming() // 帧级增量投递（与 120ms 兜底定时器双保险，幂等）
    const t = playbackEngine.now()
    if (t >= this.duration && this.duration > 0) {
      this.playGeneration++
      this.stopSchedTimer()
      playbackEngine.end()
      this.releaseAll()
      this.offset = this.duration
      this.ended = true
      this.setState('ready')
      this.callbacks.onProgress(this.duration)
      this.callbacks.onEnd()
      return
    }
    this.callbacks.onProgress(t)
    this.rafId = requestAnimationFrame(this.tick)
  }

  dispose(): void {
    this.playGeneration++
    this.loadGen++
    this.soundRunner.cancelAll()
    this.stopSchedTimer()
    playbackEngine.stop()
    this.releaseAll()
    if (this.rafId !== null) cancelAnimationFrame(this.rafId)
    this.disposeTracks()
    this.soundState.clear()
    this.soundListeners.clear()
    try { this.master?.dispose() } catch { /* noop */ }
    this.master = null
    try { this.limiter?.dispose() } catch { /* noop */ }
    this.limiter = null
    this.setState('idle')
  }
}

// 音名转换（midiNoteName）
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
export function midiToNoteName(pitch: number): string {
  const octave = Math.floor(pitch / 12) - 1
  return `${NOTE_NAMES[pitch % 12]}${octave}`
}

export function fmtTime(t: number): string {
  const s = Math.max(0, Math.floor(t))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// 默认导出 AudioContext 引用保持（树摇优化提示）
export { getDestination as _dest }
