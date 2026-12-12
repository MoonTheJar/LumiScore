// ── 引擎加载（webmscore）────────────────────────────────────────────
//
// 导入页的「转换引擎」加载走这条链，任何一步失败都要能立刻说清原因：
//
//   1. 等静态资源根自纠完成（宿主吐无尾斜杠 URL 时 PUB_ROOT 可能被少算一级）。
//   2. 按用户偏好排列来源：本地包 → jsDelivr → Fastly → unpkg。
//   3. 逐来源探测三个文件（HEAD，服务器不支持时退化为 Range GET）。
//   4. 探测通过后真正初始化 glue；初始化失败（断流 / wasm 编译失败 / 超时）
//      自动尝试下一个来源，而不是停在一个坏掉的 CDN 上。
//   5. 所有来源都失败才抛 EngineLoadError，携带每个来源的探测与加载原因。
//
// 手动下载到 IndexedDB 的三份字节会优先注入 glue，使「离线下载」真正生效；
// 没有离线副本时才走对应来源的网络请求。

import { t } from '../shell/i18n'
import { PUB_ROOT, pubRootReady } from './pub-root'
import { getStored } from './resource-manager'
import { ENGINE_RESOURCE_ID, engineFilesFromStored } from './engine-stored'
import {
  ENGINE_FILES,
  engineSourceById,
  engineSourceOrder,
  probeEngineSource,
  type EngineFile,
  type EngineProbeResult,
  type EngineSource,
} from './engine-source'
import type { WebmscoreGlueModule } from 'webmscore/webmscore.lib.js'

/** 引擎加载阶段（供 UI 显示当前在做什么） */
export type EnginePhase = 'idle' | 'probing' | 'loading' | 'ready' | 'failed'

export interface EngineAttempt {
  source: EngineSource
  /** probe = 文件探测；load = glue 初始化 */
  stage: 'probe' | 'load'
  ok: boolean
  reason?: string
}

export interface EngineStatus {
  phase: EnginePhase
  /** 当前正在用的来源（探测通过后确定） */
  source: EngineSource | null
  /** 失败原因（用户可读，含具体文件与状态码） */
  error: string | null
  /** 各来源的探测结果（失败时逐条展示原因） */
  probes: EngineProbeResult[]
  /** 探测/加载的逐来源明细 */
  attempts: EngineAttempt[]
  /** 正在尝试第几个来源（从 1 开始）与总数 */
  attemptIndex: number
  attemptTotal: number
  /** 是否使用了资源管理器下载的离线副本 */
  offline: boolean
}

export interface EngineScore {
  saveXml(): Promise<string>
  saveMidi(midiExpandRepeats?: boolean): Promise<Uint8Array>
  destroy?(soft?: boolean): void
}

export interface EngineModule {
  ready: Promise<void>
  load(
    fmt: string,
    data: Uint8Array,
    fonts?: Uint8Array[],
    doLayout?: boolean,
  ): Promise<EngineScore>
}

type StatusListener = (s: EngineStatus) => void

const initialStatus = (): EngineStatus => ({
  phase: 'idle',
  source: null,
  error: null,
  probes: [],
  attempts: [],
  attemptIndex: 0,
  attemptTotal: ENGINE_FILES.length + 1,
  offline: false,
})

let status: EngineStatus = initialStatus()
const listeners = new Set<StatusListener>()

function setStatus(next: Partial<EngineStatus>): void {
  status = { ...status, ...next }
  for (const l of listeners) l(status)
}

export function subscribeEngine(cb: StatusListener): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function engineStatus(): EngineStatus {
  return status
}

// ── 用户偏好 ─────────────────────────────────────────────────────

let preferredSourceId: string | null = null
export function setPreferredEngineSource(id: string | null): void {
  if (preferredSourceId === id) return
  preferredSourceId = id
  // 已就绪的旧实例仍可继续用；下一次 loadEngineModule 会按新偏好重建。
  if (status.phase === 'ready') loading = null
}
export function preferredEngineSource(): string | null {
  return preferredSourceId
}

// ── 离线副本 ─────────────────────────────────────────────────────

interface StoredEngineFiles {
  source: string
  blobs: Blob[]
  downloadedAt?: number
}

let storedPromise: Promise<StoredEngineFiles | null> | null = null

/** 读取资源管理器下载的引擎；只在本次页面会话内缓存，删除后通过 clear 失效。 */
function readStoredEngine(): Promise<StoredEngineFiles | null> {
  if (!storedPromise) {
    storedPromise = getStored(ENGINE_RESOURCE_ID)
      .then((value) => {
        const blobs = engineFilesFromStored(value)
        if (!blobs) return null
        const source = (value as { source?: unknown }).source
        return {
          source: typeof source === 'string' ? source : 'manual',
          blobs,
        }
      })
      .catch(() => null)
  }
  return storedPromise
}

/** 下载/删除离线包后让缓存失效。 */
export function invalidateStoredEngine(): void {
  storedPromise = null
}

function bytesOf(blob: Blob): Promise<Uint8Array> {
  return blob.arrayBuffer().then((buf) => new Uint8Array(buf))
}

// ── glue 适配 ────────────────────────────────────────────────────

/**
 * 把 Emscripten Module 包成 webmscore 的静态接口。
 * 不直接 import `webmscore/src/helper.js`：那个模块在 import 时立刻创建并
 * 缓存唯一实例，失败后无法换源重建。这里等每个工厂自己的 ready，再实现
 * index.js 中本项目实际用到的 load / setLogLevel / 指针辅助函数。
 */
class GlueEngineModule implements EngineModule {
  readonly ready: Promise<void>
  private constructor(private readonly mod: WebmscoreGlueModule) {
    this.ready = Promise.resolve()
  }

  static async create(
    factory: (options: Record<string, unknown>) => Promise<WebmscoreGlueModule>,
    options: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<GlueEngineModule> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(t('engine.err.initTimeout'))), timeoutMs)
    })
    try {
      // glue 工厂返回的就是 Module.ready；成功后 Module 已挂好 ccall / HEAP。
      const mod = await Promise.race([factory(options), timeout])
      mod.ccall('init', null, [], [])
      mod.ccall('setLogLevel', null, ['number'], [0])
      return new GlueEngineModule(mod)
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  async load(
    fmt: string,
    data: Uint8Array,
    _fonts: Uint8Array[] = [],
    doLayout = true,
  ): Promise<EngineScore> {
    const m = this.mod
    const strBytes = new TextEncoder().encode(`${fmt}\0`).byteLength
    const strPtr = m._malloc(strBytes)
    const dataPtr = m._malloc(data.byteLength)
    try {
      m.stringToUTF8(fmt, strPtr, strBytes)
      m.HEAPU8.set(data, dataPtr)
      const resPtr = m.ccall(
        'load',
        'number',
        ['number', 'number', 'number', 'boolean'],
        [strPtr, dataPtr, data.byteLength, doLayout],
      ) as number
      const scorePtr = this.readScorePtr(resPtr)
      return new GlueScore(m, scorePtr)
    } finally {
      m._free(strPtr)
      m._free(dataPtr)
    }
  }

  /** WasmRes：返回值指针指向 [错误码 u32, 数据长度 u32, 内联数据...]。 */
  private resultView(resPtr: number): { length: number; dataPtr: number } {
    const m = this.mod
    const view = new DataView(m.HEAPU8.buffer, resPtr, 8)
    const code = view.getUint32(0, true)
    if (code !== 0) {
      // 错误信息同样内联在 resPtr + 8，不是二级指针。
      const msg = m.UTF8ToString(resPtr + 8)
      m._free(resPtr)
      throw new Error(`WebMscore Err${msg}`)
    }
    return { length: view.getUint32(4, true), dataPtr: resPtr + 8 }
  }

  /** load 的返回值是一个数字（score 指针），同样位于内联数据区。 */
  private readScorePtr(resPtr: number): number {
    const { dataPtr } = this.resultView(resPtr)
    const scorePtr = new DataView(this.mod.HEAPU8.buffer, dataPtr, 4).getUint32(0, true)
    this.mod._free(resPtr)
    return scorePtr
  }
}

class GlueScore implements EngineScore {
  constructor(
    private readonly mod: WebmscoreGlueModule,
    private readonly ptr: number,
  ) {}

  private callString(method: string): string {
    const resPtr = this.mod.ccall(
      method,
      'number',
      ['number', 'number'],
      [this.ptr, -1],
    ) as number
    return readResultText(this.mod, resPtr)
  }

  private callBytes(method: string, midiExpandRepeats?: boolean): Uint8Array {
    const args: unknown[] = midiExpandRepeats === undefined
      ? [this.ptr, -1]
      : [this.ptr, !!midiExpandRepeats, true, -1]
    const types = midiExpandRepeats === undefined
      ? ['number', 'number']
      : ['number', 'boolean', 'boolean', 'number']
    const resPtr = this.mod.ccall(method, 'number', types, args) as number
    return readResultBytes(this.mod, resPtr)
  }

  saveXml(): Promise<string> {
    try { return Promise.resolve(this.callString('saveXml')) } catch (e) { return Promise.reject(e) }
  }

  saveMidi(midiExpandRepeats = true): Promise<Uint8Array> {
    try { return Promise.resolve(this.callBytes('saveMidi', midiExpandRepeats)) } catch (e) { return Promise.reject(e) }
  }

  destroy(): void {
    this.mod.ccall('destroy', 'void', ['number'], [this.ptr])
    this.mod._free(this.ptr)
  }
}

/** 读取 WasmRes：[错误码 u32, 数据长度 u32, 内联数据...]。 */
function resultView(mod: WebmscoreGlueModule, resPtr: number): { length: number; dataPtr: number } {
  const view = new DataView(mod.HEAPU8.buffer, resPtr, 8)
  const code = view.getUint32(0, true)
  if (code !== 0) {
    const msg = mod.UTF8ToString(resPtr + 8)
    mod._free(resPtr)
    throw new Error(`WebMscore Err${msg}`)
  }
  return { length: view.getUint32(4, true), dataPtr: resPtr + 8 }
}

function readResultText(mod: WebmscoreGlueModule, resPtr: number): string {
  const { dataPtr } = resultView(mod, resPtr)
  const text = mod.UTF8ToString(dataPtr)
  mod._free(resPtr)
  return text
}

function readResultBytes(mod: WebmscoreGlueModule, resPtr: number): Uint8Array {
  const { length, dataPtr } = resultView(mod, resPtr)
  const out = mod.HEAPU8.slice(dataPtr, dataPtr + length)
  mod._free(resPtr)
  return out
}

// ── 加载 ─────────────────────────────────────────────────────────

let loading: Promise<EngineModule> | null = null

const LOAD_TIMEOUT_MS = 45_000

function sourceBase(source: EngineSource): string {
  return source.base ?? `${PUB_ROOT}webmscore/`
}

function describeError(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}

/** 探测并加载；返回首个真正初始化成功的来源。 */
async function loadFromSources(): Promise<{ mod: EngineModule; source: EngineSource; offline: boolean }> {
  // 必须等根自纠：否则无尾斜杠 URL 下会把错误根写进 locateFile。
  await pubRootReady
  const stored = await readStoredEngine()
  const order = engineSourceOrder(preferredSourceId)
  const attempts: EngineAttempt[] = []
  const probes: EngineProbeResult[] = []
  setStatus({
    phase: 'probing',
    source: null,
    error: null,
    attempts,
    probes,
    attemptIndex: 0,
    attemptTotal: order.length,
    offline: false,
  })

  // 离线副本完整时无需先做网络探测；自动模式优先用它。
  // 用户手动指定来源时尊重其选择，先走指定来源，失败后再把离线副本作为兜底。
  if (stored && !preferredSourceId) {
    const localSource = engineSourceById(stored.source) ?? order[0]!
    setStatus({ phase: 'loading', source: localSource, attemptIndex: 1, attemptTotal: order.length + 1 })
    try {
      const [wasmBinary, mem, data] = await Promise.all(stored.blobs.map(bytesOf))
      if (!wasmBinary || !mem || !data) throw new Error(t('engine.err.missing', { file: 'blob' }))
      const memBlobUrl = URL.createObjectURL(new Blob([mem.slice().buffer], { type: 'application/wasm' }))
      try {
        const factory = await import('webmscore/webmscore.lib.js').then((m) => m.default)
        const options = {
          locateFile(path: string) {
            return new URL(path, sourceBase(localSource)).href
          },
          lumiEngineBytes: {
            wasmBinary,
            memBlobUrl,
            data: data.buffer,
          },
        }
        const mod = await GlueEngineModule.create(factory, options, LOAD_TIMEOUT_MS)
        attempts.push({ source: localSource, stage: 'load', ok: true })
        return { mod, source: localSource, offline: true }
      } finally {
        // glue 已把内存镜像拷进堆后不再需要 Blob URL；延迟回收避免初始化竞态。
        setTimeout(() => URL.revokeObjectURL(memBlobUrl), 60_000)
      }
    } catch (e) {
      const reason = describeError(e)
      attempts.push({ source: localSource, stage: 'load', ok: false, reason })
    }
  }

  for (const [i, source] of order.entries()) {
    setStatus({ phase: 'probing', source, attemptIndex: i + 1, attemptTotal: order.length })
    const probe = await probeEngineSource(source, PUB_ROOT)
    probes.push(probe)
    setStatus({ probes: [...probes] })
    if (!probe.ok) {
      attempts.push({
        source,
        stage: 'probe',
        ok: false,
        ...(probe.reason ? { reason: probe.reason } : {}),
      })
      setStatus({ attempts: [...attempts] })
      continue
    }

    setStatus({ phase: 'loading', source, attemptIndex: i + 1, attemptTotal: order.length })
    try {
      const factory = await import('webmscore/webmscore.lib.js').then((m) => m.default)
      const base = sourceBase(source)
      const mod = await GlueEngineModule.create(
        factory,
        {
          locateFile(path: string) {
            return new URL(path, base).href
          },
        },
        LOAD_TIMEOUT_MS,
      )
      attempts.push({ source, stage: 'load', ok: true })
      setStatus({ attempts: [...attempts] })
      return { mod, source, offline: false }
    } catch (e) {
      const reason = describeError(e)
      attempts.push({ source, stage: 'load', ok: false, reason })
      setStatus({ attempts: [...attempts] })
    }
  }

  // 手动指定的来源及后续镜像都失败后，最后再试一次离线副本（不依赖网络）。
  if (stored && preferredSourceId) {
    const offlineSource = engineSourceById(stored.source) ?? order[0]!
    try {
      const [wasmBinary, mem, data] = await Promise.all(stored.blobs.map(bytesOf))
      if (!wasmBinary || !mem || !data) throw new Error(t('engine.err.missing', { file: 'blob' }))
      const memBlobUrl = URL.createObjectURL(new Blob([mem.slice().buffer], { type: 'application/wasm' }))
      try {
        const factory = await import('webmscore/webmscore.lib.js').then((m) => m.default)
        const mod = await GlueEngineModule.create(factory, {
          locateFile(path: string) { return new URL(path, sourceBase(offlineSource)).href },
          lumiEngineBytes: { wasmBinary, memBlobUrl, data: data.buffer },
        }, LOAD_TIMEOUT_MS)
        attempts.push({ source: offlineSource, stage: 'load', ok: true })
        return { mod, source: offlineSource, offline: true }
      } finally {
        setTimeout(() => URL.revokeObjectURL(memBlobUrl), 60_000)
      }
    } catch (e) {
      attempts.push({ source: offlineSource, stage: 'load', ok: false, reason: describeError(e) })
    }
  }

  const detail = describeAttemptFailures(attempts, probes)
  throw new EngineLoadError(detail, probes, attempts)
}

function describeAttemptFailures(attempts: EngineAttempt[], probes: EngineProbeResult[]): string {
  if (!attempts.length) return t('engine.err.noSource')
  const lines = attempts
    .filter((a) => !a.ok)
    .map((a) => {
      const label = t(a.source.labelKey)
      const stage = a.stage === 'probe' ? t('engine.stage.probe') : t('engine.stage.load')
      return `${label}（${stage}）：${a.reason ?? t('engine.err.probeFailed')}`
    })
  // 兼容旧字段：probes 为空时也至少给出总失败说明。
  void probes
  return `${t('engine.err.allFailed')}\n${lines.join('\n')}`
}

/**
 * 加载引擎模块。已在加载/已就绪时复用同一个 Promise；失败后清空缓存允许重试。
 */
export function loadEngineModule(): Promise<EngineModule> {
  if (loading) return loading
  loading = (async () => {
    try {
      const { mod, source, offline } = await loadFromSources()
      setStatus({
        phase: 'ready',
        source,
        error: null,
        offline,
        attemptIndex: status.attemptTotal,
      })
      return mod
    } catch (e) {
      // 动态 import 失败、监听器异常等非 EngineLoadError 也统一包装，
      // 保证调用方能用 isEngineError 识别并停止导入。
      const wrapped = e instanceof EngineLoadError
        ? e
        : new EngineLoadError(
            t('engine.err.loadFailed', { err: describeError(e) }),
            status.probes,
            status.attempts,
          )
      setStatus({ phase: 'failed', error: wrapped.message })
      throw wrapped
    }
  })().catch((e) => {
    loading = null
    throw e
  })
  return loading
}

/** 引擎加载失败（带逐来源探测/加载明细） */
export class EngineLoadError extends Error {
  readonly probes: EngineProbeResult[]
  readonly attempts: EngineAttempt[]
  constructor(message: string, probes: EngineProbeResult[], attempts: EngineAttempt[] = []) {
    super(message)
    this.name = 'EngineLoadError'
    this.probes = probes
    this.attempts = attempts
  }
}

/** 判断错误是不是「引擎加载失败」（用于导入流程区分引擎故障与文件错误） */
export function isEngineError(err: unknown): err is EngineLoadError {
  return err instanceof EngineLoadError ||
    (err instanceof Error && err.name === 'EngineLoadError') ||
    (err instanceof Error && /could not load memory initializer|failed to load wasm|WebAssembly/i.test(err.message))
}

// ── 给「引擎资源」分类用的下载实现 ─────────────────────────────────

/**
 * 下载某个来源的三个文件，逐文件进度与总进度合并：
 * 每个文件内部按 0-100 上报，总进度 = (已完成文件 + 当前文件比例) / 3。
 */
export async function downloadEngineFiles(
  source: EngineSource,
  onProgress: (p: number) => void,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 60_000,
): Promise<{ value: unknown; bytes: number }> {
  await pubRootReady
  const base = sourceBase(source)
  const blobs: Blob[] = []
  let bytes = 0
  for (const [i, file] of ENGINE_FILES.entries()) {
    const url = `${base}${file}`
    let res: Response
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        res = await fetchImpl(url, { signal: controller.signal })
      } finally {
        clearTimeout(timer)
      }
    } catch (e) {
      throw new Error(`${file}：${describeError(e)}`)
    }
    if (!res.ok) throw new Error(`${file}：HTTP ${res.status}`)

    const total = Number(res.headers.get('content-length') || 0)
    let buf: Uint8Array
    if (res.body && total > 0) {
      const reader = res.body.getReader()
      const chunks: Uint8Array[] = []
      let received = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value) {
          chunks.push(value)
          received += value.byteLength
          onProgress(Math.round(((i + Math.min(1, received / total)) / ENGINE_FILES.length) * 100))
        }
      }
      buf = new Uint8Array(received)
      let offset = 0
      for (const c of chunks) { buf.set(c, offset); offset += c.byteLength }
    } else {
      buf = new Uint8Array(await res.arrayBuffer())
    }
    bytes += buf.byteLength
    blobs.push(new Blob([buf.slice().buffer]))
    onProgress(Math.round(((i + 1) / ENGINE_FILES.length) * 100))
  }
  return {
    value: { source: source.id, blobs, downloadedAt: Date.now() },
    bytes,
  }
}

export { ENGINE_FILES }
export type { EngineFile }
