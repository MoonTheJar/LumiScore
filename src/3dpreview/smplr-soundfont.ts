// ── 在线 GM 音色（midi-js-soundfonts · FluidR3_GM，CC-BY 3.0） ───────
// 这是【可视化工具】：音色只影响听感，绝不能拖死播放。
// 下载一律走资源管理器（requestResource）：登记 / 进度 / 持久化 / 清理同一口径，
// 运行时不再另开直连镜像的下载路径。已下载整包从 IndexedDB 激活到内存，
// smplr 只消费缓存文本；整体超时或失败 → 上层兜底链（钢琴采样 / 合成器）。
import { getContext } from 'tone'
import { Instrument, getSoundfontNames, soundfontToPreset, type SmplrPreset } from 'smplr'
import { getState, getStored, registerCategory, requestResource, subscribe as subscribeRes } from '../shared/resource-manager'
import { SOUND_BASES, wholeUrl } from '../shared/soundfont-urls'
import { getAutoPoll, getDownloadMirror } from '../shared/audio-prefs'
import { t } from '../shell/i18n'

/** 播放器需要的最小乐器接口（Tone 合成器与 smplr 共同实现） */
export interface InstrumentRuntime {
  triggerAttackRelease(note: string, duration: number, time: number, velocity: number): void
  releaseAll(): void
  dispose(): void
  /** 音色出口（播放器再链到每轨 Gain） */
  output: { connect(dest: unknown): void }
}

/** 镜像源显示名（供下载资源页下拉展示） */
export const soundBaseLabels = (): string[] => [
  t('cache.mirror.official'),
  t('cache.mirror.author'),
  t('cache.mirror.fastly'),
  t('cache.mirror.cdn'),
]

/** 兜底镜像（SOUND_BASES 至少有一个元素，这里取首个；类型安全起见给字面量兜底） */
const FALLBACK_BASE = SOUND_BASES[0] ?? 'https://gleitz.github.io/midi-js-soundfonts/FluidR3_GM/'

/**
 * 「使用中」判定：由播放器注入——只有轨道显式选用该音色（下拉指定）时才算使用中。
 * 自动兜底拉取的音色不算，避免「刚下载完还没选就显示使用中」。
 * 未注入（非播放页）时一律视为闲置。
 */
let inUseProvider: ((sfName: string) => boolean) | null = null
export function setSoundfontInUseProvider(fn: ((sfName: string) => boolean) | null): void {
  inUseProvider = fn
}



// ── 镜像轮询：整包 .js 文本下载（资源管理器 download 驱动共用） ──────
function rewriteToBase(urlPath: string, base: string): string {
  for (const known of SOUND_BASES) {
    if (urlPath.startsWith(known)) return base + urlPath.slice(known.length)
  }
  return urlPath
}
async function fetchTextMirrors(urlPath: string, onProgress?: (p: number) => void): Promise<string> {
  let lastErr: unknown = null
  const bases = getAutoPoll()
    ? SOUND_BASES
    : [SOUND_BASES[getDownloadMirror()] ?? FALLBACK_BASE]
  for (const base of bases) {
    try {
      const res = await fetch(rewriteToBase(urlPath, base))
      if (!res.ok) { lastErr = new Error(`HTTP ${res.status}`); continue }
      const total = Number(res.headers.get('Content-Length')) || 0
      // 流式读取 body，按已接收字节 / Content-Length 上报进度；
      // 无 body 流或无 Content-Length 时回退到整包 text()。
      if (!res.body || !total) {
        const text = await res.text()
        onProgress?.(100)
        return text
      }
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let received = 0
      let text = ''
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        received += value.length
        text += decoder.decode(value, { stream: true })
        onProgress?.(Math.min(100, Math.round((received / total) * 100)))
      }
      text += decoder.decode()
      onProgress?.(100)
      return text
    } catch (e) { lastErr = e }
  }
  throw lastErr ?? new Error('所有音色镜像不可用')
}


// ── GM 程序号（0-127）→ midi-js-soundfonts 音色名 ─────────────────
export const GM_PROGRAM_NAMES = [
  'acoustic_grand_piano', 'bright_acoustic_piano', 'electric_grand_piano', 'honky_tonk_piano',
  'electric_piano_1', 'electric_piano_2', 'harpsichord', 'clavinet',
  'celesta', 'glockenspiel', 'music_box', 'vibraphone', 'marimba', 'xylophone', 'tubular_bells', 'dulcimer',
  'drawbar_organ', 'percussive_organ', 'rock_organ', 'church_organ', 'reed_organ', 'accordion', 'harmonica', 'tango_accordion',
  'acoustic_guitar_nylon', 'acoustic_guitar_steel', 'electric_guitar_jazz', 'electric_guitar_clean',
  'electric_guitar_muted', 'overdriven_guitar', 'distortion_guitar', 'guitar_harmonics',
  'acoustic_bass', 'electric_bass_finger', 'electric_bass_pick', 'fretless_bass', 'slap_bass_1', 'slap_bass_2', 'synth_bass_1', 'synth_bass_2',
  'violin', 'viola', 'cello', 'contrabass', 'tremolo_strings', 'pizzicato_strings', 'orchestral_harp', 'timpani',
  'string_ensemble_1', 'string_ensemble_2', 'synth_strings_1', 'synth_strings_2', 'choir_aahs', 'voice_oohs', 'synth_voice', 'orchestra_hit',
  'trumpet', 'trombone', 'tuba', 'muted_trumpet', 'french_horn', 'brass_section', 'synth_brass_1', 'synth_brass_2',
  'soprano_sax', 'alto_sax', 'tenor_sax', 'baritone_sax', 'oboe', 'english_horn', 'bassoon', 'clarinet',
  'piccolo', 'flute', 'recorder', 'pan_flute', 'blown_bottle', 'shakuhachi', 'whistle', 'ocarina',
  'lead_1_square', 'lead_2_sawtooth', 'lead_3_calliope', 'lead_4_chiff', 'lead_5_charang', 'lead_6_voice', 'lead_7_fifths', 'lead_8_bass__lead',
  'pad_1_new_age', 'pad_2_warm', 'pad_3_polysynth', 'pad_4_choir', 'pad_5_bowed', 'pad_6_metallic', 'pad_7_halo', 'pad_8_sweep',
  'fx_1_rain', 'fx_2_soundtrack', 'fx_3_crystal', 'fx_4_atmosphere', 'fx_5_brightness', 'fx_6_goblins', 'fx_7_echoes', 'fx_8_scifi',
  'sitar', 'banjo', 'shamisen', 'koto', 'kalimba', 'bagpipe', 'fiddle', 'shanai',
  'tinkle_bell', 'agogo', 'steel_drums', 'woodblock', 'taiko_drum', 'melodic_tom', 'synth_drum', 'reverse_cymbal',
  'guitar_fret_noise', 'breath_noise', 'seashore', 'bird_tweet', 'telephone_ring', 'helicopter', 'applause', 'gunshot',
] as const

// GM1 十六族分组名（中文）
export const GM_FAMILY_NAMES: string[] = [
  '钢琴', '色彩打击', '风琴', '吉他', '贝斯', '弦乐', '合奏', '铜管',
  '簧管', '管乐', '合成主音', '合成铺底', '合成效果', '民族', '打击', '音效',
]
export const GM_FAMILY_NAMES_EN: string[] = [
  'Piano', 'Chromatic percussion', 'Organ', 'Guitar', 'Bass', 'Strings', 'Ensemble', 'Brass',
  'Reed', 'Pipe', 'Synth lead', 'Synth pad', 'Synth effects', 'Ethnic', 'Percussive', 'Sound effects',
]
// GM 128 乐器中文名（与 GM_PROGRAM_NAMES 一一对应）
export const GM_CHINESE_NAMES: string[] = [
  '大钢琴', '明亮钢琴', '电钢琴', '酒吧钢琴', '电钢琴 1', '电钢琴 2', '拨弦古钢琴', '击弦古钢琴',
  '钢片琴', '钟琴', '八音盒', '颤音琴', '马林巴', '木琴', '管钟', '扬琴',
  '拉杆风琴', '打击风琴', '摇滚风琴', '教堂风琴', '簧风琴', '手风琴', '口琴', '探戈手风琴',
  '尼龙吉他', '钢弦吉他', '爵士吉他', '清音吉他', '闷音吉他', '过载吉他', '失真吉他', '吉他和音',
  '原声贝斯', '指弹贝斯', '拨片贝斯', '无品贝斯', '拍弦贝斯 1', '拍弦贝斯 2', '合成贝斯 1', '合成贝斯 2',
  '小提琴', '中提琴', '大提琴', '低音提琴', '颤弓弦乐', '拨弦弦乐', '竖琴', '定音鼓',
  '弦乐合奏 1', '弦乐合奏 2', '合成弦乐 1', '合成弦乐 2', '人声「啊」', '人声「嘟」', '合成人声', '乐队齐奏',
  '小号', '长号', '大号', '弱音小号', '圆号', '铜管组', '合成铜管 1', '合成铜管 2',
  '高音萨克斯', '中音萨克斯', '次中音萨克斯', '上低音萨克斯', '双簧管', '英国管', '大管', '单簧管',
  '长笛', '短笛', '竖笛', '排箫', '吹瓶', '尺八', '哨笛', '陶笛',
  '方波主音', '锯齿波主音', '汽笛风琴', '吹管主音', '查兰格', '人声主音', '五度主音', '贝斯主音',
  '新世纪铺底', '温暖铺底', '复音铺底', '合唱铺底', '弓弦铺底', '金属铺底', '光环铺底', '风声铺底',
  '雨声', '配乐', '水晶', '气氛', '明亮', '鬼怪', '回声', '科幻',
  '西塔尔', '班卓琴', '三味线', '古筝', '卡林巴', '风笛', '古提琴', '唢呐',
  '叮当铃', '阿哥哥鼓', '钢鼓', '木鱼', '太鼓', '旋律嗵鼓', '合成鼓', '反转钹',
  '吉他换把', '呼吸声', '海浪', '鸟鸣', '电话铃', '直升机', '掌声', '枪声',
]

let sfNameSet: Set<string> | null = null
function normalizeSfName(name: string | null | undefined): string | null {
  if (!name) return null
  const n = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  if (!n) return null
  if (!sfNameSet) {
    try { sfNameSet = new Set(getSoundfontNames()) } catch { sfNameSet = new Set(GM_PROGRAM_NAMES as unknown as string[]) }
  }
  return sfNameSet.has(n) ? n : null
}

/** MIDI 程序号（优先）/轨道名 → 可用 soundfont 音色名；鼓组或无法判定返回 null */
export function resolveSoundfontName(program: number | null | undefined, family: string | null | undefined, trackName: string | null | undefined): string | null {
  if (family && /drum|perc|鼓|打击/i.test(family)) return null
  if (typeof program === 'number' && program >= 0 && program <= 127) {
    const n = normalizeSfName(GM_PROGRAM_NAMES[program])
    if (n) return n
  }
  // 轨道名兜底：程序号缺失/为默认钢琴时，按名字猜更具体的音色。
  // 顺序 = 优先级，具体乐器在族类之前；中英文缩写都覆盖。
  const rules: [RegExp, string][] = [
    [/harpsichord|大键琴/, 'harpsichord'],
    [/piano|grand|upright|钢琴|pno\b/, 'acoustic_grand_piano'],
    [/rhodes/, 'electric_piano_2'],
    [/electric|digital|电钢/, 'electric_piano_1'],
    [/violin|小提琴|vln\b/, 'violin'],
    [/viola|中提/, 'viola'],
    [/cello|大提/, 'cello'],
    [/contrabass|double\s*bass|低音提琴/, 'contrabass'],
    [/fiddle|古提琴/, 'fiddle'],
    [/strings|弦乐|tremolo|pizzicato/, 'string_ensemble_1'],
    [/piccolo|短笛/, 'piccolo'],
    [/flute|长笛|wind|吹管|recorder|竖笛|shakuhachi|尺八|ocarina|陶笛|排箫|pan\s*flute/, 'flute'],
    [/oboe|双簧/, 'oboe'],
    [/english\s*horn|英国管/, 'english_horn'],
    [/clarinet|单簧/, 'clarinet'],
    [/bassoon|大管|巴松/, 'bassoon'],
    [/trumpet|小号|tpt\b|cornet/, 'trumpet'],
    [/trombone|长号|tbn\b/, 'trombone'],
    [/tuba|大号/, 'tuba'],
    [/french\s*horn|圆号|horn\b/, 'french_horn'],
    [/brass|铜管/, 'brass_section'],
    [/soprano\s*sax/, 'soprano_sax'],
    [/tenor\s*sax/, 'tenor_sax'],
    [/baritone\s*sax/, 'baritone_sax'],
    [/sax|萨克/, 'alto_sax'],
    [/guitar|吉他|ukulele|尤克里里|mandolin|曼陀林/, 'acoustic_guitar_steel'],
    [/bass|贝斯/, 'acoustic_bass'],
    [/harp|竖琴|koto|古筝|guzheng/, 'orchestral_harp'],
    [/sitar|西塔尔/, 'sitar'],
    [/timpani|定音鼓/, 'timpani'],
    [/xylophone|木琴/, 'xylophone'],
    [/marimba|马林巴/, 'marimba'],
    [/vibraphone|颤音琴/, 'vibraphone'],
    [/glock|钟琴/, 'glockenspiel'],
    [/celesta|钢片琴/, 'celesta'],
    [/music\s*box|八音盒/, 'music_box'],
    [/bell|铃|tubular|管钟|chime/, 'tubular_bells'],
    [/choir|合唱|人声|vocal|aahs/, 'choir_aahs'],
    [/voice|oohs/, 'voice_oohs'],
    [/organ|风琴|harmonica|口琴/, 'drawbar_organ'],
    [/accordion|手风琴|bandoneon/, 'accordion'],
    [/pad|氛围/, 'pad_2_warm'],
    [/pluck|拨弦/, 'pizzicato_strings'],
    [/drum|perc|鼓|打击/, 'synth_drum'],
  ]
  const n0 = (trackName ?? '').toLowerCase()
  for (const [re, sf] of rules) {
    if (re.test(n0)) {
      const n = normalizeSfName(sf)
      if (n) return n
    }
  }
  return null
}

// ── 在线方案 A：smplr 整包（带跨轨/跨页解码缓存 + 分阶段进度） ──────────
/** 音色加载阶段明细：download=网络下载（未下载时），decode=采样解码/缓存重建，activate=挂接发声实例 */
export interface SoundLoadDetail {
  phase: 'download' | 'decode' | 'activate'
  /** 当前阶段 0–1 */
  ratio: number
  loaded: number
  total: number
  cached: boolean
}

interface PcmPack {
  sampleRate: number
  notes: Map<string, Float32Array<ArrayBufferLike>[]>
  bytes: number
}
interface SharedPcmCache {
  packs: Map<string, PcmPack>
  totalBytes: number
}

/** 本页 AudioBuffer 缓存：同一 iframe 内多轨/反复切换同音色零解码复用 */
const audioBufferCache = new Map<string, Map<string, AudioBuffer>>()
/** 本地窗口兜底缓存（跨源外层不可写时仍在本页内共享） */
const localPcmCache: SharedPcmCache = { packs: new Map(), totalBytes: 0 }
const SHARED_PCM_KEY = '__lumiSfPcmSharedV1__'
/** PCM 共享上限（约 256MB，LRU 淘汰最久未使用的乐器） */
const PCM_LIMIT_BYTES = 256 * 1024 * 1024

function sharedPcmCache(): SharedPcmCache {
  try {
    const w = (window.top ?? window) as unknown as Record<string, unknown>
    void w.document // 触发跨源安全检查：不可访问会抛 SecurityError
    let c = w[SHARED_PCM_KEY] as SharedPcmCache | undefined
    if (!c || !(c.packs instanceof Map)) {
      c = { packs: new Map(), totalBytes: 0 }
      w[SHARED_PCM_KEY] = c
    }
    return c
  } catch {
    return localPcmCache
  }
}

function touchSharedPack(cache: SharedPcmCache, sfName: string, pack: PcmPack): void {
  if (cache.packs.has(sfName)) cache.packs.delete(sfName)
  cache.packs.set(sfName, pack)
}

function saveSharedPack(cache: SharedPcmCache, sfName: string, pack: PcmPack): void {
  const prev = cache.packs.get(sfName)
  if (prev) cache.totalBytes = Math.max(0, cache.totalBytes - prev.bytes)
  cache.packs.delete(sfName)
  cache.packs.set(sfName, pack)
  cache.totalBytes += pack.bytes
  // LRU 淘汰：保留刚写入的当前音色，其余按最久未使用顺序释放
  for (const key of [...cache.packs.keys()]) {
    if (cache.totalBytes <= PCM_LIMIT_BYTES) break
    if (key === sfName) continue
    const old = cache.packs.get(key)
    if (!old) continue
    cache.packs.delete(key)
    cache.totalBytes = Math.max(0, cache.totalBytes - old.bytes)
  }
}

function dropCachedSoundfont(sfName: string): void {
  audioBufferCache.delete(sfName)
  soundfontPresetCache.delete(sfName)
  for (const cache of new Set([localPcmCache, sharedPcmCache()])) {
    const pack = cache.packs.get(sfName)
    if (pack) {
      cache.packs.delete(sfName)
      cache.totalBytes = Math.max(0, cache.totalBytes - pack.bytes)
    }
  }
}

function midiJsToJson(source: string): Record<string, string> {
  const header = source.indexOf('MIDI.Soundfont.')
  if (header < 0) throw new Error('Invalid MIDI.js Soundfont format')
  const start = source.indexOf('=', header) + 2
  const end = source.lastIndexOf(',')
  return JSON.parse(source.slice(start, end) + '}') as Record<string, string>
}
function removeBase64Prefix(s: string): string {
  return s.slice(s.indexOf(',') + 1)
}
function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes.buffer
}

async function mapPool<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      await fn(items[i]!)
    }
  })
  await Promise.all(workers)
}

/** 从 PCM 共享缓存重建本页 AudioBuffer（跨 iframe 切页后无需再 decodeAudioData） */
function rebuildFromPcm(ctx: BaseAudioContext, pack: PcmPack): Map<string, AudioBuffer> {
  const out = new Map<string, AudioBuffer>()
  for (const [name, chans] of pack.notes) {
    if (!chans.length || !chans[0]!.length) continue
    const buf = ctx.createBuffer(chans.length, chans[0]!.length, pack.sampleRate)
    for (let ch = 0; ch < chans.length; ch++) buf.copyToChannel(chans[ch]! as Float32Array<ArrayBuffer>, ch)
    out.set(name, buf)
  }
  return out
}

function packFromBuffers(buffers: Map<string, AudioBuffer>): PcmPack {
  const notes = new Map<string, Float32Array<ArrayBufferLike>[]>()
  let bytes = 0
  let sampleRate = 44100
  for (const [name, buf] of buffers) {
    sampleRate = buf.sampleRate || sampleRate
    const chans: Float32Array<ArrayBufferLike>[] = []
    for (let ch = 0; ch < buf.numberOfChannels; ch++) {
      const data = buf.getChannelData(ch)
      chans.push(data)
      bytes += data.byteLength
    }
    notes.set(name, chans)
  }
  return { sampleRate, notes, bytes }
}

function presetSampleNames(preset: SmplrPreset): string[] {
  const names = new Set<string>()
  for (const g of preset.groups) for (const r of g.regions) names.add(r.sample)
  return [...names]
}

/** 共享解码任务：同一 sfName 并发请求只下载/解码一次，各调用方分别收到进度回调 */
interface DecodeJob {
  promise: Promise<{ preset: SmplrPreset; buffers: Map<string, AudioBuffer> }>
  listeners: Set<(d: SoundLoadDetail) => void>
}
const decodeJobs = new Map<string, DecodeJob>()

async function ensureSoundfontText(sfName: string, notify: (d: SoundLoadDetail) => void): Promise<string> {
  const pre = await getStored(sfName).catch(() => undefined)
  if (typeof pre === 'string' && pre) return pre
  // 未下载：统一走资源管理器，保证下载进度/落盘/登记同口径；已在下载的会共享进度与完成 Promise
  let lastRatio = -1
  const unsub = subscribeRes(() => {
    const st = getState(sfName)
    if (!st) return
    if (st.status === 'downloading') {
      const r = Math.max(0, Math.min(1, st.progress / 100))
      if (r !== lastRatio) { lastRatio = r; notify({ phase: 'download', ratio: r, loaded: Math.round(r * 100), total: 100, cached: false }) }
    } else if (st.status === 'queued') {
      notify({ phase: 'download', ratio: 0, loaded: 0, total: 100, cached: false })
    }
  })
  try {
    const st = await requestResource(sfName)
    if (st.status !== 'done') throw new Error(st.error || `音色下载未完成（${st.status}）`)
  } finally {
    unsub()
  }
  const stored = await getStored(sfName).catch(() => undefined)
  if (typeof stored === 'string' && stored) return stored
  throw new Error(`音色下载后不可读：${sfName}`)
}

function loadDecodedPack(
  ctx: BaseAudioContext,
  sfName: string,
  onDetail?: (d: SoundLoadDetail) => void,
): Promise<{ preset: SmplrPreset; buffers: Map<string, AudioBuffer> }> {
  const cachedBufs = audioBufferCache.get(sfName)
  const cachedPreset = soundfontPresetCache.get(sfName)
  if (cachedBufs && cachedBufs.size > 0 && cachedPreset) {
    // 命中本页解码缓存：下一微任务回调完成，保持异步语义一致
    queueMicrotask(() => onDetail?.({ phase: 'activate', ratio: 1, loaded: 1, total: 1, cached: true }))
    return Promise.resolve({ preset: cachedPreset, buffers: cachedBufs })
  }
  const existing = decodeJobs.get(sfName)
  if (existing) {
    if (onDetail) {
      existing.listeners.add(onDetail)
      existing.promise.then(
        () => existing.listeners.delete(onDetail!),
        () => existing.listeners.delete(onDetail!),
      )
    }
    return existing.promise
  }

  const job: DecodeJob = {
    listeners: new Set(onDetail ? [onDetail] : []),
    promise: Promise.resolve(null as unknown as { preset: SmplrPreset; buffers: Map<string, AudioBuffer> }),
  }
  const notify = (d: SoundLoadDetail): void => {
    for (const fn of job.listeners) {
      try { fn(d) } catch { /* 单个面板回调异常不影响加载 */ }
    }
  }
  job.promise = (async () => {
    const shared = sharedPcmCache()
    // 先查跨页共享 PCM：有就直接重建 AudioBuffer，完全跳过读几 MB 文本和 decodeAudioData
    const hitPcm = shared.packs.get(sfName) ?? localPcmCache.packs.get(sfName)
    if (hitPcm && hitPcm.notes.size > 0) {
      const total = Math.max(1, hitPcm.notes.size)
      notify({ phase: 'decode', ratio: 0.5, loaded: Math.floor(total / 2), total, cached: true })
      const buffers = rebuildFromPcm(ctx, hitPcm)
      touchSharedPack(shared, sfName, hitPcm)
      if (buffers.size > 0) {
        const preset = soundfontToPreset([...hitPcm.notes.keys()])
        audioBufferCache.set(sfName, buffers)
        soundfontPresetCache.set(sfName, preset)
        notify({ phase: 'activate', ratio: 1, loaded: total, total, cached: true })
        return { preset, buffers }
      }
    }

    const source = await ensureSoundfontText(sfName, notify)
    const json = midiJsToJson(source)
    const preset = soundfontToPreset(Object.keys(json))
    const names = presetSampleNames(preset)
    const total = Math.max(1, names.length)
    const buffers = new Map<string, AudioBuffer>()
    let loaded = 0
    notify({ phase: 'decode', ratio: 0, loaded: 0, total, cached: false })
    await mapPool(names, 6, async (name) => {
      const data = json[name]
      if (!data) { loaded++; return }
      try {
        const buf = await ctx.decodeAudioData(base64ToArrayBuffer(removeBase64Prefix(data)))
        buffers.set(name, buf)
      } catch { /* 单个坏采样不拖死整个音色，smplr 会按可用采样发音 */ }
      loaded++
      notify({ phase: 'decode', ratio: loaded / total, loaded, total, cached: false })
    })
    if (buffers.size === 0) throw new Error(`音色没有可用采样：${sfName}`)
    audioBufferCache.set(sfName, buffers)
    soundfontPresetCache.set(sfName, preset)
    const pack = packFromBuffers(buffers)
    saveSharedPack(shared, sfName, pack)
    notify({ phase: 'activate', ratio: 1, loaded: total, total, cached: true })
    return { preset, buffers }
  })().finally(() => {
    decodeJobs.delete(sfName)
  })
  decodeJobs.set(sfName, job)
  return job.promise
}
const soundfontPresetCache = new Map<string, SmplrPreset>()

/** 用官方 Instrument 插件接口挂接预解码的 buffers；每个实例仍有独立的输出、调度器与 gain */
const CachedSoundfont = Instrument<{ preset: SmplrPreset; buffers: Map<string, AudioBuffer> }>(
  (_ctx, options, smplr) => smplr.loadInstrument(options.preset, options.buffers),
)

function loadWhole(sfName: string, onDetail?: (d: SoundLoadDetail) => void): Promise<InstrumentRuntime> {
  const ctx = getContext().rawContext as AudioContext
  const bus = ctx.createGain()
  bus.gain.value = 0.8
  return loadDecodedPack(ctx, sfName, onDetail).then(async ({ preset, buffers }) => {
    const sf = CachedSoundfont(ctx, { preset, buffers, destination: bus })
    await sf.ready
    return {
      triggerAttackRelease: (note, duration, time, velocity) => {
        sf.start({ note, duration, time, velocity: Math.max(1, Math.round(velocity * 127)) })
      },
      releaseAll: () => sf.stop(),
      dispose: () => sf.dispose(),
      // bus 是原生 GainNode（rawContext 创建）。直连 Tone 节点包装对象时，
      // standardized-audio-context 的包装表在并发 dispose 竞态下会抛错；统一连原生入口。
      output: {
        connect(dest: unknown): void {
          const d = dest as { input?: unknown; _gainNode?: AudioNode } | null
          const target = (d?.input ?? d?._gainNode ?? dest) as AudioNode
          bus.connect(target)
        },
      },
    }
  })
}

/**
 * 加载在线音色：已下载读 IndexedDB 并复用解码缓存；未下载进资源管理器队列并实时上报
 * 下载/解码进度。不再用 15 秒硬超时把慢下载永久判死为兜底音色——下载完成后总能切回
 * 用户目标音色；真正下载失败才向上抛错，由调用方决定回退与提示。
 */
export async function createSoundfontRuntime(
  sfName: string,
  onProgress?: (loaded: number, total: number) => void,
  onDetail?: (detail: SoundLoadDetail) => void,
): Promise<InstrumentRuntime> {
  const rt = await loadWhole(sfName, (d) => {
    onDetail?.(d)
    onProgress?.(Math.round(d.ratio * 100), 100)
  })
  onProgress?.(1, 1)
  return rt
}

// ── 资源管理器：GM 128 乐器可手动下载，全站共用 ───────────────────
registerCategory('soundfont', {
  catalog: GM_PROGRAM_NAMES.map((n, i) => ({
    id: n,
    name: n,
    label: GM_CHINESE_NAMES[i] ?? n,
    group: GM_FAMILY_NAMES[Math.floor(i / 8)] ?? '其他',
    groupEn: GM_FAMILY_NAMES_EN[Math.floor(i / 8)] ?? 'Other',
  })),
  downloadable: true,
  download: async (id, onProgress) => {
    onProgress(3)
    // fetchTextMirrors 内部流式上报 0-100，映射到整体 3-100（预留 3% 给请求建立）
    const text = await fetchTextMirrors(wholeUrl(id), (p) => onProgress(3 + Math.round(p * 0.97)))
    onProgress(100)
    return { value: text, bytes: text.length * 2 }
  },
  activate: (id) => {
    // 重新下载/导入后让旧解码缓存失效，下次取用新数据
    dropCachedSoundfont(id)
  },
  deactivate: (id) => {
    dropCachedSoundfont(id)
  },
  inUse: (id) => inUseProvider?.(id) ?? false,
})

