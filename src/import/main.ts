// ── 导入页（第 1 步）──
// 统一导入闸门：任意文件 → 流水线（识别 → 转 XML → 校验/矫正 → 反复展开
// → 标准 MIDI）→ 弹窗透明展示每一步与分级日志 → 进入第 2 步。
//
// 本地完成，文件不上传。推荐导入 MusicXML；也支持 MIDI（仅播放保留原声）。

import '../shared/preference-profiles'
import { unzipSync } from 'fflate'
import { applyI18n, onLocaleChange, t } from '../shell/i18n'
import { goStep, mountShell } from '../shell/shell'
import { openImportProcess } from '../shared/import-modal'
import { createRenderProgress } from '../shared/render-progress'
import { runImportPipeline, stageNames } from '../shared/import-pipeline'
import type { Fmt } from '../shared/import-pipeline'
import { getStored } from '../shared/resource-manager'
import { getDevicePolicy } from '../shared/device-capabilities'
import { storeScoreFile } from '../shared/score-library'
import { applyInspectedProject, inspectProjectZip } from '../shell/project-import'
import { openProjectImportModal } from '../shell/project-import-modal'
import { AV_KEY, CAM_KEY, SURF_KEY } from '../shell/project-state'
import {
  activatePreferenceProfile,
  clearImportedProfiles,
  createImportedProfile,
  shouldAutoClearImported,
} from '../shared/preference-profiles'
import { PUB_ROOT } from '../shared/pub-root'
import { engineStatus, loadEngineModule, subscribeEngine } from '../shared/engine-loader'

const statusEl = document.getElementById('status')!
const drop = document.getElementById('drop')!
const fileInput = document.getElementById('file')! as HTMLInputElement
const pickBtn = document.getElementById('pickBtn')!

const shell = mountShell({
  step: 1,
  // 导入首页不在顶栏放「下一步」：导入成功会自动进入第 2 步；从后续步骤退回时，
  // 顶栏的步骤胶囊 / 页码菜单仍可跳回，避免首页出现多余出口。
})

// 取消后后台流水线仍会跑完（转换/校验是异步的），其 setStatus 不该再覆盖
// 「已取消导入」。这个闸门只拦后续消息，取消当口的提示用 writeStatus 直写。
let statusSuppressed = false

function writeStatus(msg: string, kind: '' | 'ok' | 'err' = ''): void {
  statusEl.removeAttribute('data-i18n')
  statusEl.textContent = msg
  statusEl.className = 'sh-status p1-status' + (kind === 'ok' ? ' is-ok' : kind === 'err' ? ' is-err' : '')
  // 状态行默认隐藏，只有真正出现处理消息（嗅探/转换/取消/错误/完成）时才占位显示
  statusEl.hidden = false
}

function setStatus(msg: string, kind: '' | 'ok' | 'err' = ''): void {
  if (statusSuppressed) return
  writeStatus(msg, kind)
}

// ── 外部转换器：webmscore（MuseScore 引擎）+ MXL 解压 ─────────
// 显式子路径 import 'webmscore/src/index.js' 绕开 package.json 的 browser 字段
// （否则会解析到 webmscore.cdn.mjs，其 wasm/data 被硬编码为 jsdelivr CDN）。
// src 构建的 locateFile 用 MSCORE_SCRIPT_URL 定位，指向包内 public/webmscore/。
interface WmsScore {
  saveXml(): Promise<string>
  saveMidi(midiExpandRepeats?: boolean): Promise<Uint8Array>
}
interface WmsModule {
  ready: Promise<void>
  load(
    fmt: string,
    data: Uint8Array,
    fonts?: Uint8Array[],
    doLayout?: boolean,
  ): Promise<WmsScore>
}
type StageFn = (frac: number, msg: string) => void

/**
 * 取引擎模块。加载链路在 engine-loader 里：
 * 先探测来源（本地包 → 三个镜像，逐个降级），选中的来源写进 MSCORE_SCRIPT_URL，
 * 再 import 引擎并等它自检完成。任一环节失败都会抛出带原因的 EngineLoadError。
 *
 * 这里只负责把阶段进度报出去；探测 / 降级 / 错误分类都在 engine-loader。
 */
async function getWmscore(onStage?: StageFn): Promise<WmsModule> {
  onStage?.(0.05, t('p1.prog.probing'))
  const mod = await loadEngineModule()
  onStage?.(0.95, t('p1.prog.selfTest'))
  return mod as unknown as WmsModule
}

// 首次进入：进门就把预热进度摊开显示（小进度卡 pointer-events:none，不挡操作）。
// 导入区全程可用——真到导入时引擎通常已就绪，还没好也能继续等它报阶段。
const prog = createRenderProgress()
const warmupPolicy = getDevicePolicy()
const startWarmup = (): void => {
  prog.show(t('p1.prog.prepEngine'))
  getWmscore((frac, msg) => prog.set(frac, msg))
    .then(() => prog.done(t('p1.prog.ready')))
    .catch(() => prog.done(t('p1.prog.warmupLate')))
}
if (warmupPolicy.warmup === 'immediate') startWarmup()
else if (warmupPolicy.warmup === 'idle') window.setTimeout(startWarmup, 1200)

// 预热/导入共用同一个引擎 Promise；这里把「正在探测哪个来源 / 加载哪个镜像」
// 实时写进小进度卡，避免某个 CDN 卡住时用户只看到静止的「准备引擎」。
subscribeEngine((st) => {
  if (st.phase === 'probing') {
    const source = st.source ? t(st.source.labelKey) : ''
    prog.set(
      0.08 + 0.2 * (st.attemptTotal ? st.attemptIndex / st.attemptTotal : 0),
      st.attemptTotal > 1
        ? t('p1.prog.probingSource', { source, i: st.attemptIndex, n: st.attemptTotal })
        : t('p1.prog.probing'),
    )
  } else if (st.phase === 'loading') {
    prog.set(0.45, t('p1.prog.loadingSource', { source: st.source ? t(st.source.labelKey) : '' }))
  }
})
const WMS_LOAD_FMT: Record<string, string> = {
  mscz: 'mscz', mscx: 'mscx', mxl: 'mxl',
  gp: 'gp', gp3: 'gp3', gp4: 'gp4', gp5: 'gp5', gpx: 'gpx', gtp: 'gtp', ptb: 'ptb',
}

const externalConverter: import('../shared/import-pipeline').ExternalConverter = {
  // 导入管线在识别格式后、进入耗时校验前先 await 它；引擎故障直接终止导入。
  ensureEngine: (onDetail) => {
    const report = (): void => {
      const st = engineStatus()
      const source = st.source ? t(st.source.labelKey) : ''
      if (st.phase === 'probing') {
        onDetail(st.attemptTotal > 1
          ? t('imp.engine.trying', { source, i: st.attemptIndex, n: st.attemptTotal })
          : t('imp.engine.checking'))
      } else if (st.phase === 'loading') {
        onDetail(t('imp.engine.loading', { source }))
      }
    }
    report()
    const off = subscribeEngine(report)
    return loadEngineModule().finally(off)
  },
  extractMxl(buf: Uint8Array): string | null {
    try {
      const files = unzipSync(buf)
      let xmlName = ''
      const container = files['META-INF/container.xml']
      if (container) {
        const m = /full-path="([^"]+)"/.exec(new TextDecoder().decode(container))
        if (m) xmlName = m[1]!
      }
      if (!xmlName) xmlName = Object.keys(files).find((n) => /\.(musicxml|xml)$/i.test(n)) ?? ''
      const data = files[xmlName]
      return data ? new TextDecoder().decode(data) : null
    } catch {
      return null
    }
  },
  async convert(fmt: Fmt, buf: Uint8Array): Promise<string> {
    setStatus(t('p1.status.musescore'))
    const W = await getWmscore()
    const m = await W.load(WMS_LOAD_FMT[fmt]!, buf)
    return m.saveXml()
  },
  async xmlToMidi(xml: string): Promise<Uint8Array> {
    const W = await getWmscore()
    // doLayout=false：只要 MIDI，跳过排版（官方称快约 3 倍）；第 1 参让引擎再做一次反复展开双保险
    const bytes = new TextEncoder().encode(xml)
    const m = await W.load('xml', bytes, undefined, false)
    return m.saveMidi(true)
  },
}

async function handleFile(f: File, displayName?: string, sourceId?: string): Promise<void> {
  // 工程 zip（含 project.json）：直接还原工程并跳回导出步骤，不走单文件导入流水线。
  // 仅对 zip 容器（PK 头）尝试；不是工程包则交回流水线（mxl/mscz/gpx 同为 zip）。
  const head = new Uint8Array(await f.slice(0, 2).arrayBuffer())
  if (head[0] === 0x50 && head[1] === 0x4b) {
    let inspection: Awaited<ReturnType<typeof inspectProjectZip>> = null
    try {
      inspection = await inspectProjectZip(new Uint8Array(await f.arrayBuffer()))
    } catch (err) {
      setStatus(t('p1.status.projectFail', { err: String(err) }), 'err')
      return
    }
    if (inspection) {
      openProjectImportModal(inspection, ({ usePreferences, allowUnboundSvg }) => {
        void (async () => {
          if (usePreferences && inspection.hasPreferences) {
            try {
              const values: Record<string, string> = { ...inspection.state.prefs }
              if (inspection.state.surf) values[SURF_KEY] = JSON.stringify(inspection.state.surf)
              if (inspection.state.cam) values[CAM_KEY] = JSON.stringify(inspection.state.cam)
              if (inspection.state.time?.avOffsetSec !== undefined)
                values[AV_KEY] = String(inspection.state.time.avOffsetSec)
              const profile = await createImportedProfile('', values)
              await activatePreferenceProfile(profile.id)
            } catch (err) {
              console.warn('导入偏好创建失败，保留当前偏好配置', err)
            }
          }
          const target = applyInspectedProject(inspection, { allowUnboundSvg })
          setStatus(t('p1.status.projectRestored', { name: inspection.state.name }), 'ok')
          setTimeout(() => goStep(target as 1 | 2 | 3 | 4 | 5), 350)
        })().catch((err) => {
          setStatus(t('p1.status.projectFail', { err: String(err) }), 'err')
        })
      })
      return
    }
  }
  statusSuppressed = false
  setStatus(t('p1.status.sniff'))
  const modal = openImportProcess(stageNames(), () => {
    statusSuppressed = true
    writeStatus(t('p1.status.cancelled'), '')
  })
  const goNext = (): void => {
    setStatus(t('p1.status.done'), 'ok')
    if (shouldAutoClearImported())
      void clearImportedProfiles().catch(() => { /* 清理失败不阻断新谱导入 */ })
    void storeScoreFile(f, sourceId).then((id) => {
      sessionStorage.setItem('lumiscore.scoreSource', id)
    }).catch(() => {
      // 资源库写入失败不阻断本次会话导入，后续仍可重试。
    }).finally(() => {
      setTimeout(() => goStep(2), 200)
    })
  }
  try {
    const result = await runImportPipeline(
      f,
      modal,
      externalConverter,
      goNext,
      displayName,
      () => shell.openCache('engine'),
    )
    if (result.outcome === 'fatal' || result.outcome === 'unsupported') {
      setStatus(t('p1.status.incomplete'), 'err')
    }
  } catch (err) {
    modal.close()
    setStatus(t('p1.status.failed', { err: String(err) }), 'err')
  }
}

// ── 拖拽 / 点选 / 键盘：三种方式都打开文件选择或接收拖入 ──
drop.addEventListener('dragover', (e) => {
  e.preventDefault()
  drop.classList.add('is-over')
})
drop.addEventListener('dragleave', (e) => {
  // 拖进内部子元素（图标/文字）也会触发 dragleave，只有真正离开才撤高亮
  if (!drop.contains(e.relatedTarget as Node | null)) drop.classList.remove('is-over')
})
drop.addEventListener('drop', (e) => {
  e.preventDefault()
  drop.classList.remove('is-over')
  const f = (e as DragEvent).dataTransfer?.files?.[0]
  if (f) void handleFile(f)
})
drop.addEventListener('click', () => fileInput.click())
drop.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    fileInput.click()
  }
})
// 「或试试网络乐谱」：打开下载资源窗口并定位到「乐谱」分类。
// 注意别接到下方三张卡片上——那是内置示例乐谱，不是网络乐谱。
// 该按钮在新版导入卡内部，事件必须拦在卡片（#drop）的打开文件框之前。
pickBtn.addEventListener('click', (e) => {
  e.stopPropagation()
  shell.openCache('score')
})
pickBtn.addEventListener('keydown', (e) => {
  // Enter/Space 不冒泡给 #drop 的键盘处理，否则会同时弹文件框
  e.stopPropagation()
})
// 三个示例卡片：数据包为 samples/<id>.md（内容是 MusicXML 文本，绕开 .mid/.xml 后缀限制）
const SAMPLE_TITLE_KEYS: Record<string, string> = {
  'bach-prelude-c.md': 'p1.sample.bachPreludeC.full',
  'bach-minuet-g.md': 'p1.sample.bachMinuetG.full',
  'chopin-prelude-e-minor.md': 'p1.sample.chopinPreludeEm.full',
}
document.querySelectorAll<HTMLButtonElement>('.p1-sample[data-sample]').forEach((btn) => {
  btn.addEventListener('click', () => void loadPackedSample(btn))
})
async function loadPackedSample(btn: HTMLButtonElement): Promise<void> {
  const fileId = btn.dataset.sample!
  // 标题已由 applyI18n 写成当前语言，直接取它当载入提示里的曲名（中英适配）
  const showName = btn.querySelector('.p1-sample__title')?.textContent?.trim() || fileId
  setStatus(t('p1.status.sample', { name: showName }))
  try {
    const res = await fetch(`${PUB_ROOT}samples/${fileId}`)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    let xmlText = await res.text()
    const titleKey = SAMPLE_TITLE_KEYS[fileId]
    if (titleKey) {
      const fullTitle = t(titleKey).replace(/[&<>"']/g, (c) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
      } as Record<string, string>)[c]!)
      xmlText = xmlText
        .replace(/<work-title>[\s\S]*?<\/work-title>/, `<work-title>${fullTitle}</work-title>`)
        .replace(/<movement-title>[\s\S]*?<\/movement-title>/, `<movement-title>${fullTitle}</movement-title>`)
    }
    const file = new File([xmlText], `${showName}.musicxml`, {
      type: 'application/vnd.recordare.musicxml+xml',
    })
    await handleFile(file)
  } catch (err) {
    setStatus(t('p1.status.sampleFail', { err: String(err) }), 'err')
  }
}
fileInput.addEventListener('change', () => {
  const f = fileInput.files?.[0]
  if (f) void handleFile(f)
  fileInput.value = ''
})

applyI18n(document.body)
onLocaleChange(() => applyI18n(document.body))

// 资源管理「使用」：优先按 IndexedDB 资源引用还原 File；兼容旧版 pendingImport.base64。
// 只有明确的「使用这首」入口才自动往下走；本页不做「有谱就自动跳第 2 步」，
// 否则从第 2/3/5 步回退到本页、或在地址栏输入本页 URL 时都会被弹走。
void (async () => {
  const raw = sessionStorage.getItem('lumiscore.pendingImport')
  if (raw) {
    sessionStorage.removeItem('lumiscore.pendingImport')
    try {
      const pending = JSON.parse(raw) as {
        name: string
        fileName?: string
        mime?: string
        id?: string
        b64?: string
      }
      let bytes: ArrayBuffer | null = null
      if (pending.id) {
        const stored = await getStored(pending.id)
        if (stored instanceof ArrayBuffer) bytes = stored
      } else if (pending.b64) {
        const bin = atob(pending.b64)
        const copied = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) copied[i] = bin.charCodeAt(i)
        bytes = copied.buffer
      }
      if (bytes) {
        const file = new File([bytes], pending.fileName || pending.name, { type: pending.mime ?? 'application/octet-stream' })
        await handleFile(file, pending.name, pending.id)
        return
      }
    } catch {
      /* 无效的待导入数据：忽略 */
    }
  }
})()

// 装配完成上报：模块顶层求值到此全部走完。中途抛错时这两行不会执行，
// index.html 里的内联看门狗据此把「本页控件没装上」显式报出来（横幅 + 修复页签自检项），
// 而不是留下「页面看着正常、下拉全没了」的静默半初始化状态。
const reportAssembled = (
  window as unknown as { __lumiReady?: () => void }
).__lumiReady
reportAssembled?.()
