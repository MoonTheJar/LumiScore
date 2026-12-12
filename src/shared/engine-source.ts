// ── 引擎（webmscore）资源来源与探测 ─────────────────────────────────
//
// 导入页的「转换引擎」= webmscore（MuseScore 的 wasm 内核）。它由三个文件组成：
//
//   webmscore.lib.wasm      引擎本体（代码段）
//   webmscore.lib.mem.wasm  内存初始化镜像（wasm 不自带线性内存，静态数据靠它铺进堆）
//   webmscore.lib.data      preload 包（虚拟文件系统资源：字体等）
//
// 三者缺一不可，缺任何一个引擎都起不来。
//
// 【命名陷阱】上游 webmscore@1.2.1 的 npm 包只发布 `webmscore.lib.mem.wasm`，
// 但 `webmscore/src/index.js` 依赖的 glue（`webmscore/webmscore.lib.js`）里
// 写死的是**旧名** `webmscore.lib.js.mem`。仓库曾复制一份 4MB 别名兜住，
// 但 `.mem` 后缀不在 B站 TOY 后缀白名单 → CDN 丢弃 → 引擎报
// "could not load memory initializer"。现在由 vite-plugin-webmscore-mem.ts
// 在构建/开发期把 glue 里的旧名改写成新名，不再保留别名副本。

import { t } from '../shell/i18n'

/** 引擎的三个组成部分（相对来源根目录的文件名） */
export const ENGINE_FILES = [
  'webmscore.lib.wasm',
  'webmscore.lib.mem.wasm',
  'webmscore.lib.data',
] as const

export type EngineFile = (typeof ENGINE_FILES)[number]

/**
 * 引擎来源。`local` 是包内自带（离线可用），其余是外链镜像。
 * 顺序即自动降级顺序：本地优先，不可用时逐个试外链。
 */
export interface EngineSource {
  id: string
  /** 展示名（i18n key，由调用方翻译） */
  labelKey: string
  /** 来源根目录；local 为 null（用包内 webmscore/ 目录） */
  base: string | null
}

export const ENGINE_SOURCES: EngineSource[] = [
  { id: 'local', labelKey: 'engine.src.local', base: null },
  { id: 'jsdelivr', labelKey: 'engine.src.jsdelivr', base: 'https://cdn.jsdelivr.net/npm/webmscore@1.2.1/' },
  { id: 'fastly', labelKey: 'engine.src.fastly', base: 'https://fastly.jsdelivr.net/npm/webmscore@1.2.1/' },
  { id: 'unpkg', labelKey: 'engine.src.unpkg', base: 'https://unpkg.com/webmscore@1.2.1/' },
]

export function engineSourceById(id: string | null | undefined): EngineSource | undefined {
  if (!id) return undefined
  return ENGINE_SOURCES.find((s) => s.id === id)
}

/** 自动降级顺序；用户手动指定的来源提到队首，其余顺序不变。 */
export function engineSourceOrder(preferredId?: string | null): EngineSource[] {
  const order = [...ENGINE_SOURCES]
  const i = preferredId ? order.findIndex((s) => s.id === preferredId) : -1
  if (i > 0) order.unshift(...order.splice(i, 1))
  return order
}

/** 某个来源下的三个文件的完整 URL（local 走包根） */
export function engineFileUrls(source: EngineSource, root: string): Record<EngineFile, string> {
  const base = source.base ?? `${root}webmscore/`
  const out = {} as Record<EngineFile, string>
  for (const f of ENGINE_FILES) out[f] = `${base}${f}`
  return out
}

// ── 来源探测（404 等检测）────────────────────────────────────────
//
// 「加载不上」要能立刻说清是「哪个文件、哪个来源、什么状态码」，而不是让用户
// 看着进度条空转到超时。这里对每个来源的三个文件各发一次 HEAD：
//   - 200 → 该文件可用
//   - 404 → 后缀被平台过滤 / 文件没部署（TOY 上 .js.mem 就是这么 404 的）
//   - 405/501 → 静态服务器不支持 HEAD，改用带 Range 的 GET，拿到响应头即取消
//   - 其它 → 网络或服务端问题
// 用 HEAD 而非 GET，避免为探测白白拉 17MB。

export interface EngineFileProbe {
  file: EngineFile
  ok: boolean
  status: number
  /** 人类可读的原因（失败时用，已按当前语言生成） */
  reason?: string
}

export interface EngineProbeResult {
  source: EngineSource
  ok: boolean
  files: EngineFileProbe[]
  /** 整体失败原因（首个失败文件的原因） */
  reason?: string
}

export const ENGINE_PROBE_TIMEOUT_MS = 8000

interface ProbeResponse {
  ok: boolean
  status: number
  reason?: string
}

function httpReason(status: number): string {
  return status === 404
    ? t('engine.err.notFound')
    : t('engine.err.httpStatus', { status })
}

/** 单次请求；timeout 由 AbortController 控制。 */
async function requestOnce(
  url: string,
  method: 'HEAD' | 'GET',
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetchImpl(url, {
      method,
      signal: controller.signal,
      ...(method === 'GET' ? { headers: { Range: 'bytes=0-0' } } : {}),
    })
  } finally {
    clearTimeout(timer)
  }
}

async function probeUrl(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<ProbeResponse> {
  let head: Response
  try {
    head = await requestOnce(url, 'HEAD', fetchImpl, timeoutMs)
  } catch (e) {
    const aborted = e instanceof DOMException
      ? e.name === 'AbortError'
      : e instanceof Error && e.name === 'AbortError'
    return {
      ok: false,
      status: 0,
      reason: aborted ? t('engine.err.timeout') : (e instanceof Error ? e.message : String(e)),
    }
  }

  if (head.ok) return { ok: true, status: head.status }

  // 部分静态服务器/CDN 不允许 HEAD（405/501）。用 Range GET 再确认一次，
  // fetch 在响应头到达时即 resolve，随后立刻取消 body，不会下载整个文件。
  if (head.status === 405 || head.status === 501) {
    try {
      const get = await requestOnce(url, 'GET', fetchImpl, timeoutMs)
      if (get.ok || get.status === 206) {
        try { await get.body?.cancel() } catch { /* 已读完/不可取消 */ }
        return { ok: true, status: get.status }
      }
      return { ok: false, status: get.status, reason: httpReason(get.status) }
    } catch (e) {
      return {
        ok: false,
        status: head.status,
        reason: e instanceof Error ? e.message : String(e),
      }
    }
  }

  return { ok: false, status: head.status, reason: httpReason(head.status) }
}

/**
 * 探测单个来源的三个文件是否都可用。任一文件不可用即判该来源不可用。
 * 三个文件并发探测，缩短等待。
 */
export async function probeEngineSource(
  source: EngineSource,
  root: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = ENGINE_PROBE_TIMEOUT_MS,
): Promise<EngineProbeResult> {
  const urls = engineFileUrls(source, root)
  const files = await Promise.all(
    ENGINE_FILES.map(async (file): Promise<EngineFileProbe> => {
      const r = await probeUrl(urls[file], fetchImpl, timeoutMs)
      return {
        file,
        ok: r.ok,
        status: r.status,
        ...(r.reason ? { reason: r.reason } : {}),
      }
    }),
  )
  const bad = files.find((f) => !f.ok)
  return {
    source,
    ok: !bad,
    files,
    ...(bad?.reason ? { reason: `${bad.file}：${bad.reason}` } : {}),
  }
}

/**
 * 按自动降级顺序探测所有来源，返回第一个完全可用的来源。
 * 全部不可用时返回已尝试的全部结果（供 UI 逐条展示原因）。
 */
export async function probeEngineSources(
  root: string,
  preferredId?: string | null,
  fetchImpl: typeof fetch = fetch,
  onSource?: (source: EngineSource, index: number, total: number) => void,
): Promise<{ found: EngineSource | null; results: EngineProbeResult[] }> {
  const order = engineSourceOrder(preferredId)
  const results: EngineProbeResult[] = []
  for (const [i, source] of order.entries()) {
    onSource?.(source, i, order.length)
    const r = await probeEngineSource(source, root, fetchImpl)
    results.push(r)
    if (r.ok) return { found: source, results }
  }
  return { found: null, results }
}
