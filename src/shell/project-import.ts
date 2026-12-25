import { unzipSync } from 'fflate'
import {
  applyProjectState,
  PROJECT_FILE,
  PROJECT_VERSION,
  type ProjectState,
} from './project-state'
import {
  buildProjectIdMap,
  computeSvgBinding,
  validateProjectIdMap,
  type SvgBinding,
  type ProjectIdMap,
} from '../shared/id-map'
import {
  bytesToBase64,
  verifyProjectManifest,
} from '../shared/project-integrity'
import { storeCustomResource } from '../shared/resource-manager'

export interface ProjectImportResult {
  step: number
  name: string
}

export interface ProjectInspection {
  legacy: boolean
  state: ProjectState
  core: {
    xml: string
    midiB64: string
    linksRaw: string | null
    origMidiB64: string | null
  }
  idMap: ProjectIdMap | null
  errors: string[]
  warnings: string[]
  hasPreferences: boolean
  /** 包内音色文件本体（soundfonts/<id>-mp3.js），导入时还原入库 */
  soundfonts: Record<string, Uint8Array>
  /** 包内冻结谱面 SVG 原文；是否采用由 scoreSvgStatus / 兼容选择决定 */
  scoreSvg: string | null
  /**
   * bound = 绑定对账通过；unbound = 无绑定、一致性未校验（默认丢弃，可单次兼容采用）；
   * mismatch = 已声明绑定但对不上，始终阻断导入；none = 包内没有可用 SVG。
   */
  scoreSvgStatus: 'none' | 'bound' | 'unbound' | 'mismatch'
}

function safeZipFiles(buf: Uint8Array): Record<string, Uint8Array> {
  const files = unzipSync(buf)
  for (const path of Object.keys(files)) {
    if (!path || path.startsWith('/') || path.includes('\\') || path.split('/').includes('..'))
      throw new Error(`工程包包含不安全路径：${path}`)
  }
  return files
}

function parseProjectState(raw: Uint8Array): ProjectState {
  const state = JSON.parse(new TextDecoder().decode(raw)) as ProjectState
  if (!state || typeof state !== 'object' || !state.session || typeof state.session !== 'object')
    throw new Error('project.json 缺少有效的 session 数据')
  if (Number(state.version) > PROJECT_VERSION)
    throw new Error(`工程版本 ${state.version} 高于当前支持的 ${PROJECT_VERSION}`)
  if (state.prefs !== undefined && (typeof state.prefs !== 'object' || state.prefs === null))
    throw new Error('project.json prefs 格式无效')
  if (state.resources !== undefined && !Array.isArray(state.resources))
    throw new Error('project.json resources 格式无效')
  if (!Number.isInteger(state.step) || state.step < 1 || state.step > 5)
    throw new Error('project.json step 必须是 1–5 的整数')
  for (const [key, value] of Object.entries(state.session)) {
    if (typeof value !== 'string') throw new Error(`session.${key} 必须是字符串`)
  }
  for (const [key, value] of Object.entries(state.prefs ?? {})) {
    if (typeof value !== 'string') throw new Error(`prefs.${key} 必须是字符串`)
  }
  if (state.trackPrefs !== undefined && state.trackPrefs !== null) {
    if (typeof state.trackPrefs !== 'object' || Array.isArray(state.trackPrefs))
      throw new Error('project.json trackPrefs 格式无效')
    for (const [key, value] of Object.entries(state.trackPrefs)) {
      if (!/^t\d+$/.test(key) || !value || typeof value !== 'object')
        throw new Error(`trackPrefs.${key} 格式无效`)
    }
  }
  return state
}

function validateConfig(state: ProjectState, idMap: ProjectIdMap | null, linksRaw: string | null): string[] {
  const errors: string[] = []
  const parseJson = (key: string): Record<string, unknown> | null => {
    const raw = state.session[key]
    if (!raw) return null
    try {
      const value = JSON.parse(raw) as unknown
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('必须是对象')
      return value as Record<string, unknown>
    } catch (err) {
      errors.push(`${key} 参数语法错误：${(err as Error)?.message || String(err)}`)
      return null
    }
  }

  const layout = parseJson('lumiscore.layout')
  if (layout) {
    for (const key of ['spacingLinear', 'spacingSystem', 'spacingStaff']) {
      if (layout[key] !== undefined && (typeof layout[key] !== 'number' || !Number.isFinite(layout[key])))
        errors.push(`lumiscore.layout.${key} 必须是有限数字`)
    }
  }
  parseJson('lumiscore.symbolEdits')
  parseJson('lumiscore.trajShape')

  const pathSvg = state.session['lumiscore.pathSvg']
  if (pathSvg) {
    try {
      const doc = new DOMParser().parseFromString(pathSvg, 'image/svg+xml')
      if (doc.querySelector('parsererror')) errors.push('lumiscore.pathSvg 不是合法 SVG/XML')
    } catch (err) {
      errors.push(`lumiscore.pathSvg 无法解析：${(err as Error)?.message || String(err)}`)
    }
  }

  if (linksRaw && idMap) {
    try {
      const links = JSON.parse(linksRaw) as {
        v?: unknown
        offStart?: unknown
        offEnd?: unknown
        termStartGap?: unknown
        termEndGap?: unknown
        paths?: Array<{ id?: unknown; auto?: unknown; manual?: unknown }>
        selected?: unknown
      }
      if (links.v !== 5) errors.push('lumiscore.links.json 版本必须是 5')
      for (const key of ['offStart', 'offEnd'] as const) {
        const value = Number(links[key])
        if (!Number.isFinite(value) || value < 0 || value > 5) errors.push(`lumiscore.links.json.${key} 超出 0–5`)
      }
      for (const key of ['termStartGap', 'termEndGap'] as const) {
        const value = Number(links[key])
        if (!Number.isFinite(value) || value < 12 || value > 600) errors.push(`lumiscore.links.json.${key} 超出 12–600`)
      }
      const pathIds = new Set<string>()
      for (const path of links.paths ?? []) {
        if (typeof path.id !== 'string' || !path.id) {
          errors.push('lumiscore.links.json 包含缺少 ID 的路径')
          continue
        }
        if (pathIds.has(path.id)) errors.push(`lumiscore.links.json 路径 ID 重复：${path.id}`)
        pathIds.add(path.id)
      }
      if (links.selected !== undefined && typeof links.selected !== 'string')
        errors.push('lumiscore.links.json.selected 必须是字符串')
      if (typeof links.selected === 'string' && links.selected && !pathIds.has(links.selected))
        errors.push(`lumiscore.links.json.selected 指向不存在的路径：${links.selected}`)
    } catch (err) {
      errors.push(`lumiscore.links.json 参数语法错误：${(err as Error)?.message || String(err)}`)
    }
  }

  if (state.time) {
    for (const key of ['offStart', 'offEnd', 'avOffsetSec'] as const) {
      const value = state.time[key]
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value)))
        errors.push(`project.json time.${key} 必须是有限数字`)
    }
  }
  return errors
}

export async function inspectProjectZip(buf: Uint8Array): Promise<ProjectInspection | null> {
  if (!(buf[0] === 0x50 && buf[1] === 0x4b)) return null
  let files: Record<string, Uint8Array>
  try {
    files = safeZipFiles(buf)
  } catch {
    return null
  }
  const projectRaw = files[PROJECT_FILE]
  if (!projectRaw) return null

  const errors: string[] = []
  const warnings: string[] = []
  let state: ProjectState
  try {
    state = parseProjectState(projectRaw)
  } catch (err) {
    errors.push((err as Error)?.message || String(err))
    state = {
      version: PROJECT_VERSION,
      app: 'LumiScore',
      exportedAt: '',
      step: 2,
      name: 'score',
      session: {},
      prefs: {},
      surf: null,
      cam: null,
      time: null,
      resources: [],
    }
  }

  const legacy = !files['manifest.json']
  let xml = ''
  let midiB64 = ''
  let linksRaw: string | null = null
  let origMidiB64: string | null = null
  let idMap: ProjectIdMap | null = null
  let scoreSvg: string | null = null
  // 只有「id-map 声明了绑定且本次重算/对账无错」才算已校验。无绑定的 SVG
  // 默认丢弃；用户可在导入弹窗单次选择兼容采用，但不能静默进入第五页。
  let scoreSvgStatus: ProjectInspection['scoreSvgStatus'] = 'none'

  if (legacy) {
    warnings.push('旧版工程包没有 SHA-256 清单，只能做参数与 ID 校验')
    xml = state.session['lumiscore.xml'] ?? ''
    midiB64 = state.session['lumiscore.midi'] ?? ''
    linksRaw = state.session['lumiscore.links'] ?? null
    origMidiB64 = state.session['lumiscore.midiOrig'] ?? null
    const legacySvg = state.session['lumiscore.pathSvg']
    if (legacySvg) {
      scoreSvg = legacySvg
      scoreSvgStatus = 'unbound'
      warnings.push('旧版工程包内嵌了未绑定的冻结谱面：默认不采用并重新渲染；如手动选择兼容采用，该谱面未做符头一致性校验')
    }
    if (!xml || !midiB64) errors.push('旧版工程包缺少 XML 或标准 MIDI')
    else {
      try {
        idMap = buildProjectIdMap(xml, midiB64, linksRaw)
        const checked = validateProjectIdMap(JSON.stringify(idMap), xml, midiB64, linksRaw)
        errors.push(...checked.errors)
        warnings.push(...checked.warnings)
      } catch (err) {
        errors.push(`旧版工程包 ID 映射无法重建：${(err as Error)?.message || String(err)}`)
      }
    }
  } else {
    if (state.version !== PROJECT_VERSION) errors.push(`ZIP v2 的 project.json 版本必须是 ${PROJECT_VERSION}`)
    const manifest = await verifyProjectManifest(files, files['manifest.json']!)
    errors.push(...manifest.errors)
    warnings.push(...manifest.warnings)
    const xmlBytes = files['lumiscore.xml']
    const midiBytes = files['lumiscore.midi']
    const mapBytes = files['id-map.json']
    if (!xmlBytes || !midiBytes || !mapBytes) {
      errors.push('ZIP v2 缺少 lumiscore.xml / lumiscore.midi / id-map.json 核心文件')
    } else {
      xml = new TextDecoder().decode(xmlBytes)
      midiB64 = bytesToBase64(midiBytes)
      const linksBytes = files['lumiscore.links.json']
      linksRaw = linksBytes ? new TextDecoder().decode(linksBytes) : null
      origMidiB64 = files['lumiscore.orig.mid'] ? bytesToBase64(files['lumiscore.orig.mid']!) : null
      // 冻结谱面：先算符头绑定，交给 ID 映射对账；绑定不符 = 谱面被改或配错谱，按核心不一致拒绝导入
      let svgBinding: SvgBinding | null = null
      const svgBytes = files['score.svg']
      if (svgBytes) {
        scoreSvg = new TextDecoder().decode(svgBytes)
        try {
          svgBinding = await computeSvgBinding(scoreSvg)
        } catch (err) {
          scoreSvg = null
          errors.push(`score.svg 无法解析：${(err as Error)?.message || String(err)}`)
        }
      }
      const checked = validateProjectIdMap(new TextDecoder().decode(mapBytes), xml, midiB64, linksRaw, svgBinding)
      errors.push(...checked.errors)
      warnings.push(...checked.warnings)
      idMap = checked.map
      if (scoreSvg && svgBinding) {
        if (idMap?.svg && idMap.svg.h === svgBinding.h && idMap.svg.n === svgBinding.n)
          scoreSvgStatus = 'bound'
        else if (idMap?.svg) scoreSvgStatus = 'mismatch'
        else scoreSvgStatus = 'unbound'
      }
    }
    // 核心数据不允许在 project.json 重复内嵌。pathSvg 若出现，只能是旧版
    // 导出遗留的未绑定副本（新版一律独立为 score.svg）：不得静默采用；
    // 有独立 score.svg 时则按独立文件校验，内嵌副本直接视为冲突。
    for (const key of ['lumiscore.xml', 'lumiscore.midi', 'lumiscore.midiOrig', 'lumiscore.links']) {
      if (state.session[key]) errors.push(`ZIP v2 的 project.json 不应重复内嵌 ${key}`)
    }
    const embeddedSvg = state.session['lumiscore.pathSvg']
    if (embeddedSvg) {
      if (scoreSvg) {
        errors.push('ZIP v2 的 project.json 不应重复内嵌 lumiscore.pathSvg（应只使用独立 score.svg）')
      } else {
        scoreSvg = embeddedSvg
        scoreSvgStatus = 'unbound'
        warnings.push('project.json 内嵌了旧版未绑定的冻结谱面：默认不采用并重新渲染；手动选择兼容采用前请确认画面与当前乐谱一致')
      }
    }
  }

  if (idMap || legacy) errors.push(...validateConfig(state, idMap, linksRaw))
  const hasPreferences = !!(
    state.prefs &&
    (Object.keys(state.prefs).length || state.surf || state.cam || state.time?.avOffsetSec !== undefined)
  )
  // 音色文件本体：只认 soundfonts/<合法乐器名>-mp3.js，其余路径忽略
  const soundfonts: Record<string, Uint8Array> = {}
  for (const [path, data] of Object.entries(files)) {
    const m = /^soundfonts\/([a-z0-9_]+)-mp3\.js$/.exec(path)
    if (m) soundfonts[m[1]!] = data
  }
  return { legacy, state, core: { xml, midiB64, linksRaw, origMidiB64 }, idMap, errors, warnings, hasPreferences, soundfonts, scoreSvg, scoreSvgStatus }
}

export function applyInspectedProject(inspection: ProjectInspection, opts: { allowUnboundSvg?: boolean } = {}): number {
  if (inspection.errors.length || inspection.scoreSvgStatus === 'mismatch')
    throw new Error(inspection.errors[0] ?? 'score.svg 与 ID 映射的符头绑定不一致')
  const { state, core } = inspection
  const step = applyProjectState(state, { preferences: 'keep' })
  sessionStorage.setItem('lumiscore.xml', core.xml)
  sessionStorage.setItem('lumiscore.midi', core.midiB64)
  if (core.linksRaw) {
    // ZIP 中的连线是用户导出时的明确结果。旧包没有迁移标记时补为已完成，
    // 否则下次进入第三页会把包内刻意删除的倚音边再次自动补回。
    try {
      const links = JSON.parse(core.linksRaw) as {
        paths?: Array<{ graceEdgesMigrated?: unknown }>
      }
      if (Array.isArray(links.paths)) {
        for (const path of links.paths) {
          if (path && path.graceEdgesMigrated !== true) path.graceEdgesMigrated = true
        }
      }
      sessionStorage.setItem('lumiscore.links', JSON.stringify(links))
    } catch {
      // 后续校验/第三页会报告非法 JSON；这里保持原样，不静默伪造数据。
      sessionStorage.setItem('lumiscore.links', core.linksRaw)
    }
  } else sessionStorage.removeItem('lumiscore.links')
  if (core.origMidiB64) sessionStorage.setItem('lumiscore.midiOrig', core.origMidiB64)
  else sessionStorage.removeItem('lumiscore.midiOrig')
  // 只有绑定通过，或用户在本次导入明确选择兼容采用未绑定 SVG 时才回填。
  // applyProjectState 已清除旧 pathSvg，因此这里不写就一定走重新渲染。
  const useSvg = inspection.scoreSvg
    && (inspection.scoreSvgStatus === 'bound'
      || (inspection.scoreSvgStatus === 'unbound' && opts.allowUnboundSvg === true))
  if (useSvg && inspection.scoreSvg) sessionStorage.setItem('lumiscore.pathSvg', inspection.scoreSvg)
  else sessionStorage.removeItem('lumiscore.pathSvg')
  // 包内音色文件本体 → 直接入库（与手动下载同一份登记），无需重下
  for (const [id, data] of Object.entries(inspection.soundfonts)) {
    const text = new TextDecoder().decode(data)
    void storeCustomResource(id, 'soundfont', id, text, data.byteLength).catch(() => { /* 存储不可用时按链接重下 */ })
  }
  return step
}

/** 兼容旧调用：严格校验后直接应用，不弹偏好询问。新导入流程应使用 inspectProjectZip。 */
export async function tryImportProjectZip(buf: Uint8Array): Promise<ProjectImportResult | null> {
  const inspection = await inspectProjectZip(buf)
  if (!inspection) return null
  const step = applyInspectedProject(inspection)
  return { step, name: inspection.state.name || 'score' }
}
