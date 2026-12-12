// 导入流水线（导入闸门）：
//   任意文件 → 识别并校验实际类型 → 非 XML 转 XML（XML 原样进入）
//   → 结构校验 / 自动矫正 / 反复展开 / Verovio 终检
//   → 由 webmscore（MuseScore 引擎）从最终 XML 导出标准 MIDI
//   → 写入 sessionStorage（原 MIDI 与标准 MIDI 各存一份）
//
// 关键约定：用户直接导入的 .mid 可在设置里选为「播放原 MIDI」，但绝不参与计算
// （量化成 XML 再转回会拉伸演奏事件）；计算一律使用 XML 经 MuseScore 导出的标准 MIDI。

// verovio 是 8MB 级的 wasm 包装，这里故意不做静态 import：ESM 要先把整张依赖图
// 下载并求值完才跑第一行代码，静态引它就等于让首页首屏白等几百毫秒（字和框都
// 还没长出来）。改成用到时动态引入，外壳/文案先到位，下载由导入弹窗的阶段列表显示。
import { midiToXml } from './midi-xml'
import {
  checkXmlStructure,
  autocorrectXml,
  expandRepeatsXml,
  verifyWithVerovio,
} from './score-preprocess'
import type { ImportLogs, ImportModalHandle } from './import-modal'
import { acceptGateReview, applyGateAction, validateGate } from './score-gate'
import type { GateLocation } from './score-gate'
import { isEngineError } from './engine-loader'
import { t } from '../shell/i18n'

export type Fmt =
  | 'mid' | 'kar' | 'xml' | 'mxl' | 'mscz' | 'mscx'
  | 'gp' | 'gp3' | 'gp4' | 'gp5' | 'gpx' | 'gtp' | 'ptb' | 'unknown'

const GP_EXTS: Fmt[] = ['gp', 'gp3', 'gp4', 'gp5', 'gpx', 'gtp', 'ptb']

function ascii(buf: Uint8Array, off: number, len: number): string {
  let s = ''
  const end = Math.min(buf.length, off + len)
  for (let i = off; i < end; i++) s += String.fromCharCode(buf[i]!)
  return s
}
function readU16(buf: Uint8Array, off: number): number {
  return ((buf[off]! | (buf[off + 1]! << 8)) >>> 0)
}
function readU32(buf: Uint8Array, off: number): number {
  return ((buf[off]! | (buf[off + 1]! << 8) | (buf[off + 2]! << 16) | (buf[off + 3]! << 24)) >>> 0)
}
function zipEntryNames(buf: Uint8Array): string[] {
  const names: string[] = []
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      let p = readU32(buf, i + 16)
      while (p + 46 <= buf.length) {
        if (!(buf[p] === 0x50 && buf[p + 1] === 0x4b && buf[p + 2] === 0x01 && buf[p + 3] === 0x02)) break
        const nLen = readU16(buf, p + 28)
        const eLen = readU16(buf, p + 30)
        const mLen = readU16(buf, p + 32)
        names.push(ascii(buf, p + 46, nLen))
        p += 46 + nLen + eLen + mLen
      }
      break
    }
  }
  return names
}

export function detectFormat(buf: Uint8Array, ext: string): Fmt {
  const extL = ext.toLowerCase()
  if (buf[0] === 0x50 && buf[1] === 0x4b) {
    const names = zipEntryNames(buf)
    if (names.some((n) => /\.mscx$/i.test(n))) return 'mscz'
    if (names.some((n) => /\.(musicxml|xml)$/i.test(n))) return 'mxl'
    if (extL === 'gpx') return 'gpx'
    if (extL === 'mscz') return 'mscz'
    if (extL === 'mxl') return 'mxl'
    return 'unknown'
  }
  if (ascii(buf, 0, 4) === 'MThd') return extL === 'kar' ? 'kar' : 'mid'
  const head = ascii(buf, 0, 8000).replace(/\0/g, '').trimStart()
  if (head.startsWith('<?xml') || head.startsWith('<!DOCTYPE')) {
    const low = head.toLowerCase()
    if (low.includes('<score-partwise') || low.includes('<score-timewise')) return 'xml'
    if (low.includes('<musescore')) return 'mscx'
    if (low.includes('musicxml')) return 'xml'
    return 'mscx'
  }
  if (/fichier guitar pro|guitar pro|^gp\d|created with gp/i.test(ascii(buf, 0, 120))) {
    return GP_EXTS.includes(extL as Fmt) ? (extL as Fmt) : 'gp'
  }
  if (extL === 'xml' || extL === 'musicxml') return 'xml'
  if (extL === 'mid' || extL === 'midi' || extL === 'kar') return 'mid'
  if (GP_EXTS.includes(extL as Fmt)) return extL as Fmt
  return 'unknown'
}

export interface ExternalConverter {
  /** MXL 手动解压失败时也走这里；返回 MuseScore/webmscore 转出的 XML（其 MIDI 丢弃） */
  convert(fmt: Fmt, buf: Uint8Array): Promise<string>
  /** MXL 内嵌 MusicXML 解压（fflate）；失败返回 null */
  extractMxl(buf: Uint8Array): string | null
  /** 由最终 XML 经 MuseScore 引擎导出标准 MIDI（计算真源） */
  xmlToMidi(xml: string): Promise<Uint8Array>
  /** 可选：导入开始前确认引擎可用；onDetail 实时回报正在尝试的来源 */
  ensureEngine?: (onDetail: (detail: string) => void) => Promise<unknown>
}

export interface PipelineResult {
  outcome: 'perfect' | 'confirm' | 'fatal' | 'unsupported'
  logs: ImportLogs
}

export const stageNames = (): string[] => [
  t('imp.stage.detect'),
  t('imp.stage.convert'),
  t('imp.stage.validate'),
  t('imp.stage.repeat'),
  t('imp.stage.midi'),
]

/**
 * 运行导入流水线。
 * @param modal 弹窗句柄（openImportProcess 已创建）
 * @param onApproved 允许进入下一步时回调：perfect 自动延时触发，confirm 由用户点“继续”触发
 */
export async function runImportPipeline(
  file: File,
  modal: ImportModalHandle,
  conv: ExternalConverter,
  onApproved: () => void,
  displayName?: string,
  onOpenEngine?: () => void,
): Promise<PipelineResult> {
  const logs: ImportLogs = { fatal: [], auto: [], repeat: [], ok: [] }
  const push = (k: keyof ImportLogs, msg: string): void => {
    logs[k].push(msg)
    modal.setLogs({ fatal: [...logs.fatal], auto: [...logs.auto], repeat: [...logs.repeat], ok: [...logs.ok] })
  }
  const setStage = (i: number, state: 'wait' | 'run' | 'done' | 'error', note?: string): void =>
    modal.setStage(i, state, note)
  const finish = (outcome: PipelineResult['outcome']): PipelineResult => ({ outcome, logs: { ...logs } })

  // ── 阶段 1：识别 ──
  setStage(0, 'run')
  const buf = new Uint8Array(await file.arrayBuffer())
  const ext = file.name.split('.').pop() ?? ''
  const fmt = detectFormat(buf, ext)
  if (fmt === 'unknown') {
    setStage(0, 'error')
    modal.finish('unsupported', {
      hint: t('imp.err.unsupported', { name: file.name }),
    })
    return finish('unsupported')
  }
  setStage(0, 'done', fmt.toUpperCase())
  const name = displayName?.trim() || file.name.replace(/\.[^.]+$/, '')

  // ── 引擎预检：任何格式最终都要由 MuseScore 导出标准 MIDI ──
  // 放在 XML 解析、ScoreGate 与 Verovio 之前：引擎加载不上时继续跑这些
  // 只会让用户白等十几秒，最后仍在 MIDI 阶段失败。
  if (conv.ensureEngine) {
    setStage(1, 'run', t('imp.engine.checking'))
    try {
      await conv.ensureEngine((detail) => {
        if (!modal.isClosed()) setStage(1, 'run', detail)
      })
    } catch (err) {
      if (modal.isClosed()) return finish('fatal')
      // ensureEngine 只负责加载引擎，因此它的任何拒绝都意味着「引擎不可用」。
      // 这里必须阻断：放行后仍会在转换或 MIDI 阶段再次失败，只是让用户白等。
      setStage(1, 'error')
      push('fatal', t('imp.log.engineFail', {
        err: (err instanceof Error ? err.message : String(err)).slice(0, 600),
      }))
      modal.finish('fatal', {
        hint: t('imp.err.engine'),
        ...(onOpenEngine ? { onOpenEngine } : {}),
      })
      return finish('fatal')
    }
    if (modal.isClosed()) return finish('fatal')
  }

  // ── 阶段 2：转 XML ──
  setStage(1, 'run')
  let xml: string
  let midiOrig: Uint8Array | null = null
  try {
    if (fmt === 'xml') {
      xml = new TextDecoder().decode(buf)
      push('ok', t('imp.log.xmlDirect'))
    } else if (fmt === 'mid' || fmt === 'kar') {
      midiOrig = buf
      xml = midiToXml(buf, name)
      push('auto', t('imp.log.midiToXml'))
    } else if (fmt === 'mxl') {
      xml = conv.extractMxl(buf) ?? (await conv.convert('mxl', buf))
      push('ok', t('imp.log.mxlUnpack'))
    } else {
      xml = await conv.convert(fmt, buf)
      push('auto', t('imp.log.convert', { ext: ext.toUpperCase() }))
    }
  } catch (err) {
    setStage(1, 'error')
    // 引擎加载失败要与「文件转不动」区分开：前者是环境问题（网络 / 文件缺失），
    // 用户该去资源管理器处理来源，而不是改文件重试。
    if (isEngineError(err)) {
      push('fatal', t('imp.log.engineFail', { err: err.message.slice(0, 200) }))
      modal.finish('fatal', {
        hint: t('imp.err.engine'),
        ...(onOpenEngine ? { onOpenEngine } : {}),
      })
      return finish('fatal')
    }
    push('fatal', t('imp.err.convert', { err: String(err).slice(0, 200) }))
    modal.finish('fatal')
    return finish('fatal')
  }
  setStage(1, 'done')

  // ── 阶段 3：结构校验 + 自动矫正 ──
  setStage(2, 'run')
  const structErr = checkXmlStructure(xml)
  if (structErr.length) {
    for (const e of structErr) push('fatal', e)
    setStage(2, 'error')
    modal.finish('fatal')
    return finish('fatal')
  }
  push('ok', t('imp.log.structOk'))
  const ac = autocorrectXml(xml)
  if (ac.fatal.length) {
    for (const e of ac.fatal) push('fatal', e)
    setStage(2, 'error')
    modal.finish('fatal')
    return finish('fatal')
  }
  for (const m of ac.auto) push('auto', m)
  for (const m of ac.ok) push('ok', m)
  xml = ac.xml

  // ── 阶段 3 补充：时值校验闸门（ScoreGate 内核，逐条经用户确认）──
  // 结构校验与 autocorrect 已完成（note id / type / dot 已就位），这里用纯校验模式
  // （autoSafeFixes/assignNoteIds 关闭，避免与上面重复劳动与重复日志）。
  // blocked 但带修复动作、或 needs-consent 的每一项，都逐条弹给用户确认：
  // 同意才应用（内核每次返回完整重校验的新报告），拒绝即中止导入、不落盘。
  const gateAutoSnapshot = logs.auto.length
  const gateLocText = (loc: Partial<GateLocation>): string => {
    const bits: string[] = []
    if (loc.partIndex !== undefined) bits.push(t('imp.gate.loc.part', { n: loc.partIndex + 1 }))
    if (loc.measureNumber) bits.push(t('imp.gate.loc.measure', { n: loc.measureNumber }))
    if (loc.voice) bits.push(t('imp.gate.loc.voice', { n: loc.voice }))
    return bits.length ? `（${bits.join(' · ')}）` : ''
  }
  const abortGate = (): PipelineResult => {
    setStage(2, 'error')
    modal.finish('fatal')
    return finish('fatal')
  }
  let gateReport = await validateGate(xml, {
    autoSafeFixes: false,
    assignNoteIds: false,
    expandRepeats: false,
  })
  for (let guard = 0; gateReport.status !== 'ready' && guard < 64; guard++) {
    if (modal.isClosed()) return finish('fatal')
    const action = gateReport.actions[0]
    if (action) {
      const agreed = await modal.requestConsent({
        title: t(`imp.gate.kind.${action.kind}`),
        detail: action.description + gateLocText(action.location),
      })
      if (!agreed || modal.isClosed()) {
        push('fatal', t('imp.gate.declined'))
        return abortGate()
      }
      try {
        gateReport = await applyGateAction(gateReport, action.id)
      } catch (err) {
        push('fatal', t('imp.gate.applyFail', { err: String(err).slice(0, 160) }))
        return abortGate()
      }
      push('auto', t('imp.gate.applied', { label: t(`imp.gate.kind.${action.kind}`) }))
      continue
    }
    const review = gateReport.reviews[0]
    if (review) {
      const agreed = await modal.requestConsent({
        title: review.message,
        detail: t('imp.gate.reviewHint') + gateLocText(review),
      })
      if (!agreed || modal.isClosed()) {
        push('fatal', t('imp.gate.declined'))
        return abortGate()
      }
      gateReport = acceptGateReview(gateReport, review.code)
      push('ok', t('imp.gate.reviewAccepted', { label: review.message }))
      continue
    }
    break // 没有任何可处理项：交给下面的 blocked 分支
  }
  if (gateReport.status !== 'ready') {
    for (const b of gateReport.blockers) push('fatal', b.message)
    return abortGate()
  }
  {
    // gate 输出经 DOM 序列化（无 XML 声明头）；只有内容真被改过才采用，
    // 干净谱保持原字符串，后续日志计数与存储字节都最小化变动。
    const stripDecl = (s: string): string => s.replace(/^<\?xml[^>]*\?>\s*/, '')
    if (stripDecl(gateReport.xml) !== stripDecl(xml)) {
      xml = gateReport.xml
      // gate 修复动作（如补休止）产生的新音符没有 id；静默重打一次，
      // 不重复入日志（id 唯一性是第三页按 id 绑 MIDI 时间的前提）。
      const reid = autocorrectXml(xml)
      if (!reid.fatal.length) xml = reid.xml
    }
  }
  setStage(2, 'done')

  // ── 阶段 4：反复展开 ──
  setStage(3, 'run')
  const ep = expandRepeatsXml(xml)
  for (const m of ep.repeat) push('repeat', m)
  if (!ep.repeat.length) push('ok', t('imp.log.noRepeat'))
  xml = ep.xml
  if (ep.repeat.length) {
    // expandRepeats 克隆小节会复制音符 id，第三页按 id 绑 MIDI 时间时，重复段的音符会
    // 拿到错误时间、圆滑线/连音线点亮错乱；展开后重打一次 id，保证全局唯一。
    const reidentified = autocorrectXml(xml)
    if (reidentified.fatal.length) {
      for (const e of reidentified.fatal) push('fatal', e)
      setStage(3, 'error')
      modal.finish('fatal')
      return finish('fatal')
    }
    for (const m of reidentified.auto) push('auto', m)
    // 第二次 ok 日志使用展开后的实际音符数，避免沿用展开前计数。
    for (const m of reidentified.ok) push('ok', m)
    xml = reidentified.xml
  }

  setStage(3, 'done')

  // ── Verovio 终检（渲染闸门） ──
  let tk: { loadData(x: string): boolean } | null = null
  try {
    // 用到才拉：这 8MB 不该压在首屏前面（见文件头的说明）
    const { default: createVerovioModule } = await import('verovio/wasm')
    const { VerovioToolkit: VrvToolkitClass } = await import('verovio/esm')
    const mod = await createVerovioModule()
    tk = new VrvToolkitClass(mod as never) as unknown as { loadData(x: string): boolean }
  } catch (err) {
    push('fatal', t('imp.err.verovioInit', { err: String(err).slice(0, 120) }))
    modal.finish('fatal')
    return finish('fatal')
  }
  const vErr = verifyWithVerovio(tk, xml)
  if (vErr) {
    push('fatal', vErr)
    modal.finish('fatal')
    return finish('fatal')
  }
  push('ok', t('imp.log.verovioOk'))

  // ── 阶段 5：标准 MIDI（计算真源，由 MuseScore 引擎导出） ──
  setStage(4, 'run')
  let stdMidi: Uint8Array
  try {
    // 我们已在阶段 4 自行线性化反复记号；这里仍让引擎展开（midiExpandRepeats=true）双保险
    stdMidi = await conv.xmlToMidi(xml)
    push(
      'ok',
      midiOrig
        ? t('imp.log.midiOrig')
        : t('imp.log.midiShared'),
    )
  } catch (err) {
    // 引擎不可用：任何格式都要靠引擎导出标准 MIDI，这里失败同样是「引擎故障」。
    if (isEngineError(err)) {
      push('fatal', t('imp.log.engineFail', { err: err.message.slice(0, 200) }))
      setStage(4, 'error')
      modal.finish('fatal', {
        hint: t('imp.err.engine'),
        ...(onOpenEngine ? { onOpenEngine } : {}),
      })
      return finish('fatal')
    }
    push('fatal', t('imp.err.midi', { err: String(err).slice(0, 160) }))
    setStage(4, 'error')
    modal.finish('fatal')
    return finish('fatal')
  }
  setStage(4, 'done')

  // ── 落盘延迟到用户批准（perfect 自动 / confirm 点“继续”）之后：
  //    用户在报告窗点取消 = 完全放弃，不覆盖当前会话数据 ──
  const toB64 = (bytes: Uint8Array): string => {
    let bin = ''
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
    return btoa(bin)
  }
  const commit = (): void => {
    // 先算好全部载荷再写：toB64 本身可能因为超大文件耗很久，但不会抛配额错，
    // 放 try 外面可以避免把「编码慢」误报成「存储失败」
    const midiB64 = toB64(stdMidi)
    const origB64 = midiOrig ? toB64(midiOrig) : null
    try {
      sessionStorage.setItem('lumiscore.name', name)
      sessionStorage.setItem('lumiscore.xml', xml)
      sessionStorage.setItem('lumiscore.midi', midiB64)
      if (origB64) sessionStorage.setItem('lumiscore.midiOrig', origB64)
      else sessionStorage.removeItem('lumiscore.midiOrig')
    } catch (err) {
      // 大谱常见：sessionStorage 一般只有 5MB，超了会抛 QuotaExceededError。
      // 写一半 = 给下游留下「新 XML 配旧 MIDI」的错配谱面，整套撤掉重头来更安全。
      for (const k of ['lumiscore.name', 'lumiscore.xml', 'lumiscore.midi', 'lumiscore.midiOrig']) {
        try {
          sessionStorage.removeItem(k)
        } catch {
          /* 连删都删不掉就只能放弃 */
        }
      }
      push(
        'fatal',
        t('imp.err.storage', { err: String(err).slice(0, 120) }),
      )
      setStage(4, 'error')
      modal.finish('fatal')
      return
    }
    // 新谱：清掉旧谱的视觉修改 / 排版 / 连线 / 冻结 path 谱面（防跳页读到旧谱）
    sessionStorage.removeItem('lumiscore.symbolEdits')
    sessionStorage.removeItem('lumiscore.layout')
    sessionStorage.removeItem('lumiscore.links')
    sessionStorage.removeItem('lumiscore.pathSvg')
    onApproved()
  }

  // gate 逐条修复已由用户单独确认过，不再触发整批 confirm：
  // hasChanges 只统计 gate 之外（结构自动矫正 + 反复展开）的改动。
  const gateAutoCount = Math.max(0, logs.auto.length - gateAutoSnapshot)
  const hasChanges = logs.auto.length - gateAutoCount > 0 || logs.repeat.length > 0
  modal.finish(hasChanges ? 'confirm' : 'perfect', { onContinue: commit })
  return finish(hasChanges ? 'confirm' : 'perfect')
}
