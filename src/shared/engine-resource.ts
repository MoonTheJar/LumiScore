// ── 引擎资源分类（注册到资源管理器）────────────────────────────────
//
// 引擎（webmscore 的三个文件）也进资源管理器，让用户能：
//   - 看到引擎当前是否就绪、正在尝试哪个来源、失败的具体原因
//   - 手动指定来源（本地包 / 三个镜像）
//   - 手动下载（逐文件进度），指定来源失败后继续尝试其它镜像
//   - 下载的离线包供 engine-loader 直接注入 glue，而不只是备份
//
// 引擎本身由 engine-loader 负责加载（探测 → 降级 → 初始化），这里只补上
// 「资源管理器里的可见性与手动操作」这一层。

import { registerCategory, type ResDef } from './resource-manager'
import {
  downloadEngineFiles,
  setPreferredEngineSource,
  preferredEngineSource,
  engineStatus,
  subscribeEngine,
  invalidateStoredEngine,
  loadEngineModule,
} from './engine-loader'
import {
  ENGINE_SOURCES,
  engineSourceById,
  probeEngineSource,
  type EngineProbeResult,
  type EngineSource,
} from './engine-source'
import { t } from '../shell/i18n'
import { PUB_ROOT, pubRootReady } from './pub-root'
import { ENGINE_RESOURCE_ID } from './engine-stored'

/** 用户选定的来源（存 localStorage，跨会话保留） */
const SOURCE_KEY = 'lumiscore.engineSource'

function readStoredSource(): string | null {
  try { return localStorage.getItem(SOURCE_KEY) } catch { return null }
}
function writeStoredSource(id: string | null): void {
  try {
    if (id) localStorage.setItem(SOURCE_KEY, id)
    else localStorage.removeItem(SOURCE_KEY)
  } catch { /* 隐私模式下写不进去，用内存态即可 */ }
}

function sourceOrderForDownload(): EngineSource[] {
  const preferred = preferredEngineSource()
  if (!preferred) return [...ENGINE_SOURCES]
  const first = engineSourceById(preferred)
  return first
    ? [first, ...ENGINE_SOURCES.filter((s) => s.id !== first.id)]
    : [...ENGINE_SOURCES]
}

/** 把多个来源的下载失败原因合并成一份可展示的报告。 */
function aggregateDownloadError(failures: { source: EngineSource; reason: string }[]): Error {
  const lines = failures.map(({ source, reason }) => `${t(source.labelKey)}：${reason}`)
  return new Error(`${t('engine.dl.allFailed')}\n${lines.join('\n')}`)
}

/** 注册「引擎」分类。整个引擎算一个资源条目（三个文件一起下载、一起成功/失败）。 */
export function registerEngineResource(): void {
  setPreferredEngineSource(readStoredSource())

  const catalog: ResDef[] = [
    {
      id: ENGINE_RESOURCE_ID,
      name: 'webmscore',
      label: t('engine.name'),
      group: t('engine.group'),
      groupEn: 'Engine',
    },
  ]

  registerCategory('engine', {
    catalog,
    downloadable: true,
    download: async (_id, onProgress) => {
      // 手动下载：用户指定的来源优先；它失败时仍按镜像顺序兜底，
      // 每个来源都从头上报自己的进度，失败原因全部保留。
      const failures: { source: EngineSource; reason: string }[] = []
      for (const source of sourceOrderForDownload()) {
        try {
          const result = await downloadEngineFiles(source, onProgress)
          invalidateStoredEngine()
          return result
        } catch (e) {
          failures.push({
            source,
            reason: e instanceof Error ? e.message : String(e),
          })
        }
      }
      throw aggregateDownloadError(failures)
    },
    activate: () => {
      // runDownload 成功后会调用；让下次加载重新读取新写入的 Blob。
      invalidateStoredEngine()
    },
    deactivate: () => {
      // 删除离线包后清除会话内缓存；已在内存中的引擎仍可继续使用到本页关闭。
      invalidateStoredEngine()
    },
    inUse: () => engineStatus().phase === 'ready',
  })
}

/** 切换用户指定的引擎来源（并持久化；下载与下一次加载立即采用）。 */
export function selectEngineSource(id: string | null): void {
  setPreferredEngineSource(id)
  writeStoredSource(id)
}

/** 探测某个来源是否可用（供 UI 显示「可用 / 不可用 + 原因」）。 */
export async function checkEngineSource(id: string): Promise<{ ok: boolean; reason?: string }> {
  await pubRootReady
  const source = engineSourceById(id)
  if (!source) return { ok: false, reason: t('engine.err.unknownSource') }
  const r = await probeEngineSource(source, PUB_ROOT)
  return r.ok ? { ok: true } : { ok: false, ...(r.reason ? { reason: r.reason } : {}) }
}

/** 同时检测全部来源；用户点一次就能看到每个镜像的状态与失败文件。 */
export async function checkAllEngineSources(): Promise<EngineProbeResult[]> {
  await pubRootReady
  return Promise.all(ENGINE_SOURCES.map((source) => probeEngineSource(source, PUB_ROOT)))
}

/** 手动重试引擎加载（失败后不必刷新页面）。 */
export async function retryEngineLoad(): Promise<void> {
  await loadEngineModule()
}

/** 引擎当前状态订阅（面板刷新用） */
export { subscribeEngine, engineStatus, preferredEngineSource }
export { ENGINE_RESOURCE_ID }
