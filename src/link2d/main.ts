// ── 第 3 步：连线检查与手动精修 ──────────────────────────────────
// 自动连线算法：3 范围策略(voice/voiceStable/staff) ×
// 2 后继时机(onset/release)，见 shared/auto-links.ts。
//
// 产品规则：
//   ① 加载时按策略自动连线一次，立即清理「首尾同刻」的错误边；
//   ② 此后完全由用户操作（增删边、增删路径、跨轨串连均可），系统不拦截只标红；
//      唯一前端硬拦截 = 同刻端点之间禁止连线；
//   ③ 下一步统一判定：每路径从起点线到终点线单向不倒流、首尾相接、中间无断即可；
//      漏音（端点完全没人连）只标注，不阻断。
//   tie 续接音不产生端点、不触发演奏。

// 黑底白谱（两 2D 页共享 sessionStorage，仅深色模式生效）
paintDark2d()

import '../shared/preference-profiles'
import createVerovioModule from 'verovio/wasm'
import { VerovioToolkit as VrvToolkitClass } from 'verovio/esm'
import { Midi } from '@tonejs/midi'
import { confirmDialog, getAccent, goStep, isDarkTheme, mountShell, paintDark2d } from '../shell/shell'
import { ATLAS_BY_ID, ATLAS_DEFAULT, themeRamp } from '../shared/theme-atlas'
import { getDevicePolicy } from '../shared/device-capabilities'
import { openProjectExportDialog } from '../shell/project-export'
import { applyI18n, onLocaleChange, t } from '../shell/i18n'
import { getEffectiveLayout } from '../shell/layout-mode'
import { createSelect, isSelectUI } from '../shell/select'
import { createPlayerBar, type PlayerBarHandle } from '../shell/playerbar'
import { createTrackPanel, type TrackPanelHandle } from '../shell/tracks'
import { createScrollRail } from '../shell/scrollrail'
import { parseMidiEvents } from '../score/midiEvents'
import { alignHeadsToEvents, audioAtVis, corrAt, measureCorrectionAnchors, type CorrAnchor } from '../score/midiAlign'
import { ScorePlayer, playbackMidiB64 } from '../3dpreview/player'
import { createColorPicker } from '../3dpreview/colorPicker'
import { hexString, parseHex } from '../shared/color-hsv'
import { createUiSurface, hideUiSurface, showUiSurface } from '../shell/ui-mode'
import { bringToFront } from '../shell/layer'
import {
  LINK_AI_FORMAT,
  LINK_AI_VERSION,
  linkAiMarkdown,
  parseLinkAiText,
  scoreFingerprint,
  validateLinkAiPatch,
  type LinkAiData,
  type LinkAiPath,
} from '../shared/link-ai'
import {
  parseXmlHeads,
  computeAutoGraph,
  loadAutoPolicy,
  saveAutoPolicy,
  pairEq,
  DEFAULT_AUTO_POLICY,
  isAllowedSameOnsetEdge,
  isBlockedSameOnsetEdge,
  isLinkableHead,
  migrateLegacyGraceEdges,
  normalizeGraceTimes,
  type AutoPolicy,
  type AutoScope,
  type AutoSucc,
  type XmlHead,
} from '../shared/auto-links'
import {
  applySymbolEdits,
  convertSvgTextsToPaths,
  ensurePathFonts,
  loadSymbolEdits,
  preloadTextFonts,
} from '../shared/symbol-text'
import { ensureNoteTypes } from '../shared/score-preprocess'
import { createRenderProgress } from '../shared/render-progress'

const SCALE = 45
// ── 排版（第二页写入 lumiscore.layout，本页必须同参渲染，否则宽高对不上） ──
const LAYOUT_KEY = 'lumiscore.layout'
const SPACING_LINEAR_DEF = 0.25; const SPACING_LINEAR_MIN = 0.00; const SPACING_LINEAR_MAX = 1.00
const SPACING_SYSTEM_DEF = 4;    const SPACING_SYSTEM_MIN = 0;     const SPACING_SYSTEM_MAX = 48
const SPACING_STAFF_DEF = 12;    const SPACING_STAFF_MIN = 0;     const SPACING_STAFF_MAX = 48

function clampV(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}

/** 与第二页 loadLayout 完全一致：v2 直取 Verovio 值，旧版宽度百分比迁移 */
function loadLayout(): { spacingLinear: number; spacingSystem: number; spacingStaff: number } {
  const fallback = {
    spacingLinear: SPACING_LINEAR_DEF,
    spacingSystem: SPACING_SYSTEM_DEF,
    spacingStaff: SPACING_STAFF_DEF,
  }
  try {
    const raw = sessionStorage.getItem(LAYOUT_KEY)
    if (!raw) return fallback
    const p = JSON.parse(raw) as { v?: number; spacingLinear?: number; spacingSystem?: number; spacingStaff?: number; heightPct?: number; widthPct?: number; lengthPct?: number }
    if (p.v === 2 && typeof p.spacingLinear === 'number' && typeof p.spacingSystem === 'number' && typeof p.spacingStaff === 'number') {
      return {
        spacingLinear: clampV(p.spacingLinear, SPACING_LINEAR_MIN, SPACING_LINEAR_MAX),
        spacingSystem: clampV(p.spacingSystem, SPACING_SYSTEM_MIN, SPACING_SYSTEM_MAX),
        spacingStaff: clampV(p.spacingStaff, SPACING_STAFF_MIN, SPACING_STAFF_MAX),
      }
    }
    const oldW = clampV(p.widthPct ?? p.lengthPct ?? 100, 60, 180)
    return {
      spacingLinear: clampV(0.25 * oldW / 100, SPACING_LINEAR_MIN, SPACING_LINEAR_MAX),
      spacingSystem: SPACING_SYSTEM_DEF,
      spacingStaff: SPACING_STAFF_DEF,
    }
  } catch {
    return fallback
  }
}
const SVG_NS = 'http://www.w3.org/2000/svg'
const LINKS_KEY = 'lumiscore.links'
const TERM_MARGIN = 90 // 起终点竖线距首尾符头的默认留白（SVG 用户单位）
const TERM_GAP_MIN = 12 // 竖线可拖到的最近/最远距离：第五页「远离乐谱距离」滑轨同区间
const TERM_GAP_MAX = 600
/** 第三页默认路径色 = 当前主题的同色相色阶（与第五页 themeRamp 同一公式）。
 *  旧的十二色彩虹板已废弃；用户手动选过的颜色仍原样保留。 */
function themePathPalette(count: number, idOverride?: string, modeOverride?: 'light' | 'dark'): string[] {
  const accent = idOverride ?? getAccent()
  const id = ATLAS_BY_ID[accent] ? accent : ATLAS_DEFAULT
  const mode = modeOverride ?? (isDarkTheme() ? 'dark' : 'light')
  // 不足 6 条也取测试台调好的 6 段，保证前几条与视觉验收一致；超过 6 条按公式扩展
  return themeRamp(id, mode, Math.max(6, count)).map(
    (n) => `#${n.toString(16).padStart(6, '0')}`,
  )
}
const normHex = (hex: string): string => hex.trim().replace(/^#/, '').toLowerCase()
/** 当前主题色阶里的颜色 = 用户没有手动改过色；切主题时只替换这些路径。 */
function isThemeDefaultPathColor(hex: string, ramp: string[]): boolean {
  const key = normHex(hex)
  return ramp.some((c) => normHex(c) === key) || isLegacyPathColor(hex)
}
/** 旧彩虹板的特征值：仅用于识别「从未手动改色」的路径并迁移到当前主题色阶。 */
const LEGACY_PALETTE_SET = new Set([
  '2266ff', 'e11d48', '16a34a', 'ea580c', '7c3aed', '0891b2',
  'ca8a04', 'be185d', '15803d', '4f46e5', '9333ea', '0d9488',
])
function isLegacyPathColor(hex: string): boolean {
  return LEGACY_PALETTE_SET.has(normHex(hex))
}

interface ToolkitLike {
  setOptions(o: Record<string, unknown>): void
  loadData(x: string): boolean
  renderToSVG(page?: number): string
  renderToTimemap(): { on?: string[]; tstamp?: number }[]
}

// ── DOM / 外壳 ────────────────────────────────────────────────
const scoreEl = document.getElementById('score')!
const innerEl = document.getElementById('score')!.querySelector<HTMLElement>('#scoreInner')!
const hintEl = document.getElementById('hint')!
const emptyEl = document.getElementById('empty')!
document.getElementById('emptyNext')?.addEventListener('click', () => { goStep(1) })

let shell: ReturnType<typeof mountShell>
let bar: PlayerBarHandle | null = null

// ── 数据模型 ──────────────────────────────────────────────────
type Pair = [string, string]
type AnchorWhich = 'start' | 'end'
type AnchorMode = 'focus' | 'parallel'
interface PathData {
  id: string
  color: string
  /** 用户自定义路径名（可选；未设置时回退到 trackLabel(trackKey)） */
  name?: string
  /** 归属键：有原始 MIDI 时为 't0'/'t1'…（原曲轨道，默认路径数=轨道数）；XML 直导时为 lane 键 */
  trackKey: string
  /** 自动边（重算策略时整体替换；受 removed 全局抑制） */
  auto: Pair[]
  /** 人工新增边（跨轨允许；重算策略时保留） */
  manual: Pair[]
  /** 起点/终点线上锚点的 y 列表（自动策略恰好 1 个；手动可多个起点/终点）。
   *  v5 原字段保留：第五页继续直接读取 ayStart/ayEnd，不升版本。 */
  ayStart: number[]
  ayEnd: number[]
  /** 与 ayStart/ayEnd 平行的稳定锚点 id；旧存档首次加载时补齐。 */
  anchorIdsStart?: string[]
  anchorIdsEnd?: string[]
  /** noteId → 锚点 id：显式记录哪个头/尾接哪个锚点。缺失表示该头/尾漏接。 */
  startLinks?: Record<string, string>
  endLinks?: Record<string, string>
  /** 0.2.0 之前被同拍位规则漏掉的倚音边是否已做过一次性迁移。 */
  graceEdgesMigrated?: boolean
  /** 用户明确暂不处理的半连接音（noteId）；仅作可选抑制，不影响 unlit 的确认语义。 */
  missingDismissed?: string[]
  /** 旧存档的 nearestAnchor 显式连接是否已在完整谱面铺开后迁移完成。 */
  linksMigrated?: boolean
  /** 旧版统一锚点策略；缺省 focus。新存档以 start/end 两个字段为准。 */
  anchorMode?: AnchorMode
  anchorModeStart?: AnchorMode
  anchorModeEnd?: AnchorMode
  /** 兼容旧存档的全局手动标记；新逻辑分别看 anchorsManualStart/End。 */
  anchorsManual: boolean
  anchorsManualStart?: boolean
  anchorsManualEnd?: boolean
}
interface LinksStore {
  v: 5
  policy: AutoPolicy
  offStart: number
  offEnd: number
  /** 起点线离谱面（最左符头）的距离，SVG 用户单位；默认 TERM_MARGIN，可横向拖拽 */
  termStartGap: number
  /** 终点线离谱面（最右符头）的距离，同上 */
  termEndGap: number
  paths: PathData[]
  selected: string
  /** 用户从自动结果里删掉的边（重算后继续抑制） */
  removed: Pair[]
  /** 屏幕像素；SVG 用户单位 = px / svgScale。缺省 2 / .8 / .8。 */
  strokeWidth?: number
  edgeOpacity?: number
  nodeOpacity?: number
  /** 已确认在第五页不点亮的漏音 noteId；仅第三页下一步确认后写入。 */
  unlit?: string[]
}

const DEFAULT_STROKE_WIDTH = 2
const DEFAULT_EDGE_OPACITY = 0.8
const DEFAULT_NODE_OPACITY = 0.8
let anchorSeq = 0
const anchorIdsInUse = new Set<string>()
function allocateAnchorId(preferred?: string): string {
  let id = preferred && !anchorIdsInUse.has(preferred) ? preferred : ''
  while (!id || anchorIdsInUse.has(id)) id = `a${++anchorSeq}`
  anchorIdsInUse.add(id)
  return id
}
/** 旧存档原本没有 startLinks/endLinks：在对应端点量到坐标后，按旧 nearestAnchor 推断一次。 */
const legacyLinkInference = new Set<string>()

interface Endpoint {
  id: string
  x: number; y: number
  time: number // 秒（Verovio timemap tstamp）
  midi: number
  lane: string
  /** 归属键：'t0'…=原始 MIDI 轨道；'lane:…'=XML 直导按声部 */
  trackKey: string
  nodeIdx: number
  head: XmlHead
}

let heads: XmlHead[] = []
let epById = new Map<string, Endpoint>()
let endpoints: Endpoint[] = []
let svg: SVGSVGElement | null = null
let edgeLayer: SVGGElement | null = null
let nodeLayer: SVGGElement | null = null
let termLayer: SVGGElement | null = null
let ballLayer: SVGGElement | null = null
let startX = 0
let endX = 0
/** 端点 x 的最左/最右（竖线拖拽按「离符头的距离」记账，第五页同口径映射） */
let notesLo = 0
let notesHi = 0
let musicDur = 0
let store: LinksStore
let pathSeq = 0
/** 只有用户在漏音确认框点“继续”后才记录；修复后从集合与 store.unlit 同步移除。 */
let confirmedUnlit = new Set<string>()

function emptyStore(policy: AutoPolicy): LinksStore {
  return {
    v: 5, policy, offStart: 0.7, offEnd: 0.7,
    termStartGap: TERM_MARGIN, termEndGap: TERM_MARGIN,
    paths: [], selected: '', removed: [],
    strokeWidth: DEFAULT_STROKE_WIDTH,
    edgeOpacity: DEFAULT_EDGE_OPACITY,
    nodeOpacity: DEFAULT_NODE_OPACITY,
    unlit: [],
  }
}
const clampOpacity = (v: unknown, fallback: number): number => {
  const n = Number(v)
  return Number.isFinite(n) ? clamp(n, 0.2, 1) : fallback
}
const clampStrokeWidth = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) ? clamp(n, 1, 6) : DEFAULT_STROKE_WIDTH
}
/** 起/终点线留白的合法区间：太近会压到符头，太远第五页球轨飞出画面 */
const clampGap = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) ? clamp(n, TERM_GAP_MIN, TERM_GAP_MAX) : TERM_MARGIN
}
// 留白允许 0（用户主动设零），不能用 `Number(v) || 0.7`——那会把 0 吞成默认值。
const clampOff = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) ? clamp(n, 0, 5) : 0.7
}
function loadStore(): LinksStore {
  const name = sessionStorage.getItem('lumiscore.name') ?? 'untitled'
  const policy = loadAutoPolicy(name)
  try {
    const raw = sessionStorage.getItem(LINKS_KEY)
    if (raw) {
      const o = JSON.parse(raw) as Partial<LinksStore>
      if (o && o.v === 5 && Array.isArray(o.paths) && o.paths.every((p) => typeof p.trackKey === 'string' && Array.isArray(p.ayStart) && Array.isArray(p.ayEnd) && Array.isArray(p.auto) && Array.isArray(p.manual) && typeof p.anchorsManual === 'boolean')) {
        const paths = o.paths
        anchorIdsInUse.clear()
        for (const p of paths) normalizePathAnchors(p)
        const normalized: LinksStore = {
          v: 5,
          policy: o.policy ?? policy,
          offStart: clampOff(o.offStart),
          offEnd: clampOff(o.offEnd),
          termStartGap: clampGap(o.termStartGap),
          termEndGap: clampGap(o.termEndGap),
          paths,
          selected: o.selected ?? '',
          removed: Array.isArray(o.removed) ? o.removed : [],
          strokeWidth: clampStrokeWidth(o.strokeWidth),
          edgeOpacity: clampOpacity(o.edgeOpacity, DEFAULT_EDGE_OPACITY),
          nodeOpacity: clampOpacity(o.nodeOpacity, DEFAULT_NODE_OPACITY),
          unlit: Array.isArray(o.unlit) ? o.unlit.filter((id): id is string => typeof id === 'string') : [],
        }
        // 旧版增删边不会把 anchorsManual 置 true。迁移时识别这些手动结果，
        // 防止之后铺开/重算自动锚点时覆盖用户已有连接。
        for (const p of paths) {
          // 无法在加载早期仅凭 removed 判断归属（heads 尚未解析）；保守冻结，
          // 也不让策略重算覆盖任何旧锚点。用户可对指定路径“恢复自动连线”。
          if (p.manual.length || normalized.removed.length) markEdgesManual(p)
        }
        confirmedUnlit = new Set(normalized.unlit)
        return normalized
      }
    }
  } catch { /* 新建 */ }
  return emptyStore(policy)
}
/** 本页改动标记：boot 完成前的自动铺轨 / 默认路径不算「用户改动」 */
let dirty = false
let dirtyWatch = false

function persist(): void {
  if (dirtyWatch) dirty = true
  try { sessionStorage.setItem(LINKS_KEY, JSON.stringify(store)) } catch { /* noop */ }
}
function selectedPath(): PathData | null {
  return store.paths.find((p) => p.id === store.selected) ?? null
}
function pathColor(id: string): string {
  return store.paths.find((p) => p.id === id)?.color ?? '#888'
}

/** 路径当前全部边（auto 去掉全局已删，再并 manual），带来源标记。
 *
 *  原来每条 auto 边都要 store.removed.some(...) 全表扫一遍（O(E×R)），
 *  而 pathEdges 在 validate、renderEdges、ballPositionsAt 里被反复调用——
 *  播放时每帧都跑一遍。这里改成：已删边建一次 Set（pairEq 是无向的，
 *  键按字典序拼），每条路径的边表算好后缓存，renderAll 顶部统一作废。 */
const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`)
let removedKeys: Set<string> | null = null
const edgesCache = new Map<string, { pair: Pair; manual: boolean }[]>()

function invalidateEdgeCache(): void {
  removedKeys = null
  edgesCache.clear()
}
function isRemoved(a: string, b: string): boolean {
  removedKeys ??= new Set(store.removed.map((r) => pairKey(r[0], r[1])))
  return removedKeys.has(pairKey(a, b))
}

function pathEdges(p: PathData): { pair: Pair; manual: boolean }[] {
  const cached = edgesCache.get(p.id)
  if (cached) return cached
  const out: { pair: Pair; manual: boolean }[] = []
  for (const e of p.auto) {
    if (!isRemoved(e[0], e[1])) out.push({ pair: e, manual: false })
  }
  for (const e of p.manual) out.push({ pair: e, manual: true })
  edgesCache.set(p.id, out)
  return out
}
function allPairs(): { path: PathData; pair: Pair; manual: boolean }[] {
  const out: ReturnType<typeof allPairs> = []
  for (const p of store.paths) for (const e of pathEdges(p)) out.push({ path: p, pair: e.pair, manual: e.manual })
  return out
}

// ── 锚点身份 / 显式连接（v5 可选扩展，不升版本） ─────────────────
const anchorKey = (pathId: string, which: AnchorWhich, id: string): string => `${pathId}|${which}|${id}`
function anchorIdsOf(p: PathData, which: AnchorWhich): string[] {
  return which === 'start' ? (p.anchorIdsStart ??= []) : (p.anchorIdsEnd ??= [])
}
function anchorYsOf(p: PathData, which: AnchorWhich): number[] {
  return which === 'start' ? p.ayStart : p.ayEnd
}
function linksOf(p: PathData, which: AnchorWhich): Record<string, string> {
  return which === 'start' ? (p.startLinks ??= {}) : (p.endLinks ??= {})
}
function hasOwn(obj: Record<string, string>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}
function validAnchorId(p: PathData, which: AnchorWhich, id: unknown): id is string {
  return typeof id === 'string' && anchorIdsOf(p, which).includes(id)
}
function linkedAnchorId(p: PathData, which: AnchorWhich, noteId: string): string | null {
  const links = linksOf(p, which)
  if (!hasOwn(links, noteId)) return null
  const id = links[noteId]
  return validAnchorId(p, which, id) ? id : null
}
function anchorYById(p: PathData, which: AnchorWhich, id: string): number | null {
  const ids = anchorIdsOf(p, which)
  const i = ids.indexOf(id)
  if (i < 0) return null
  return anchorYsOf(p, which)[i] ?? null
}
function anchorModeOf(p: PathData, which: AnchorWhich): AnchorMode {
  const mode = which === 'start' ? p.anchorModeStart : p.anchorModeEnd
  return mode === 'parallel' ? 'parallel' : 'focus'
}
function anchorsManualOf(p: PathData, which: AnchorWhich): boolean {
  return which === 'start' ? p.anchorsManualStart === true : p.anchorsManualEnd === true
}
function markAnchorsManual(p: PathData, which: AnchorWhich): void {
  p.anchorsManual = true
  if (which === 'start') p.anchorsManualStart = true
  else p.anchorsManualEnd = true
}
/** note-note 边的改动会改变头/尾集合；旧语义是同时冻结两侧自动锚点，
 *  避免重算时把用户已经摆好的起飞/到达点覆盖。用户仍可在策略里显式恢复某一侧。 */
function markEdgesManual(p: PathData): void {
  markAnchorsManual(p, 'start')
  markAnchorsManual(p, 'end')
}
function addAnchor(p: PathData, which: AnchorWhich, y: number): string {
  const ids = anchorIdsOf(p, which)
  const ys = anchorYsOf(p, which)
  const id = allocateAnchorId()
  ids.push(id)
  ys.push(y)
  markAnchorsManual(p, which)
  return id
}
function removeAnchor(p: PathData, which: AnchorWhich, id: string): void {
  const ids = anchorIdsOf(p, which)
  const ys = anchorYsOf(p, which)
  const i = ids.indexOf(id)
  if (i < 0) return
  ids.splice(i, 1)
  ys.splice(i, 1)
  const links = linksOf(p, which)
  for (const noteId of Object.keys(links)) {
    if (links[noteId] === id) delete links[noteId]
  }
  markAnchorsManual(p, which)
}
function connectNoteToAnchor(p: PathData, which: AnchorWhich, noteId: string, anchorId: string): boolean {
  if (!validAnchorId(p, which, anchorId)) return false
  linksOf(p, which)[noteId] = anchorId
  markAnchorsManual(p, which)
  // unlit 的清理由下一次 renderAll → pruneConfirmedUnlit 统一判定：
  // 必须不再出现在任何头/尾漏音集合中；变成 orphan 不会被误判为已修复。
  return true
}
function disconnectNoteAnchor(p: PathData, which: AnchorWhich, noteId: string): void {
  const links = linksOf(p, which)
  if (hasOwn(links, noteId)) delete links[noteId]
}
function clearAnchors(p: PathData): void {
  p.ayStart = []; p.ayEnd = []
  p.anchorIdsStart = []; p.anchorIdsEnd = []
  p.startLinks = {}; p.endLinks = {}
  markAnchorsManual(p, 'start')
  markAnchorsManual(p, 'end')
}
/** 规整旧/坏存档：数组等长、ID 唯一、连接不指向已删除锚点。
 *  startLinks/endLinks 缺失时先留空并登记，等端点坐标量到后按 nearestAnchor 推断。 */
function normalizePathAnchors(p: PathData): void {
  p.ayStart = Array.isArray(p.ayStart) ? p.ayStart.map((y) => (Number.isFinite(y) ? Number(y) : 0)) : []
  p.ayEnd = Array.isArray(p.ayEnd) ? p.ayEnd.map((y) => (Number.isFinite(y) ? Number(y) : 0)) : []
  const normalizeSide = (which: AnchorWhich): void => {
    const ys = anchorYsOf(p, which)
    const oldIds = which === 'start' ? p.anchorIdsStart : p.anchorIdsEnd
    const oldLinks = which === 'start' ? p.startLinks : p.endLinks
    const idMap = new Map<string, string>()
    const ids: string[] = []
    for (let i = 0; i < ys.length; i++) {
      const oldId = oldIds?.[i]
      const id = allocateAnchorId(oldId)
      if (oldId && oldId !== id) idMap.set(oldId, id)
      ids.push(id)
    }
    if (which === 'start') p.anchorIdsStart = ids
    else p.anchorIdsEnd = ids
    const links = which === 'start' ? (p.startLinks ??= {}) : (p.endLinks ??= {})
    for (const noteId of Object.keys(links)) {
      const stored = links[noteId]
      if (!stored) { delete links[noteId]; continue }
      const id = idMap.get(stored) ?? stored
      if (!validAnchorId(p, which, id)) delete links[noteId]
      else links[noteId] = id
    }
    // 旧档（没有连接表）或明确未完成迁移：登记后只补当前仍缺失的连接，
    // 已有显式连接不会被覆盖。新路径带 linksMigrated=true，用户主动留出的
    // 漏音不会在下次载入时被“迁移”重新接上。
    if (p.linksMigrated === false || !oldLinks) {
      legacyLinkInference.add(`${p.id}|${which}`)
      p.linksMigrated = false
    }
    const manualKey = which === 'start' ? 'anchorsManualStart' : 'anchorsManualEnd'
    if (typeof p[manualKey] !== 'boolean') {
      // 新字段不存在时沿用旧版全局标记；已有单侧标记时不能用全局值覆盖另一侧。
      p[manualKey] = p.anchorsManual === true
    }
    const modeKey = which === 'start' ? 'anchorModeStart' : 'anchorModeEnd'
    const fallbackMode = p.anchorMode === 'parallel' ? 'parallel' : 'focus'
    p[modeKey] = p[modeKey] === 'parallel' ? 'parallel' : fallbackMode
  }
  normalizeSide('start')
  normalizeSide('end')
  p.anchorMode = p.anchorModeStart ?? 'focus'
  p.anchorsManual = p.anchorsManual === true || p.anchorsManualStart === true || p.anchorsManualEnd === true
  p.startLinks ??= {}
  p.endLinks ??= {}
  p.missingDismissed = Array.isArray(p.missingDismissed)
    ? p.missingDismissed.filter((id): id is string => typeof id === 'string')
    : []
}
/** 旧存档的首次迁移：最终头/尾集合已确定，按旧版“最近锚点”行为补全显式连接。 */
function inferLegacyLinks(): void {
  // 未铺完时边表会缺少尚未量到坐标的端点，头尾集合不完整；等最后一节再迁移。
  if (!revealDone || !legacyLinkInference.size) return
  invalidateEdgeCache()
  for (const p of store.paths) {
    const { heads, tails } = pathHeadsTails(p)
    const inferSide = (which: AnchorWhich, noteIds: string[]): void => {
      const key = `${p.id}|${which}`
      if (!legacyLinkInference.has(key)) return
      legacyLinkInference.delete(key)
      const ys = anchorYsOf(p, which)
      if (!ys.length) return
      for (const noteId of noteIds) {
        const e = epById.get(noteId)
        if (!e || linkedAnchorId(p, which, noteId)) continue
        const y = nearestAnchor(ys, e.y)
        const i = ys.indexOf(y)
        const id = anchorIdsOf(p, which)[i]
        if (id) linksOf(p, which)[noteId] = id
      }
    }
    inferSide('start', heads)
    inferSide('end', tails)
  }
  // 流式铺开期间头/尾集合会随新挂载音符变化；直到最后一节到位才落迁移完成标记。
  if (revealDone) {
    for (const p of store.paths) p.linksMigrated = true
    legacyLinkInference.clear()
  }
}
function hasManualWork(): boolean {
  return store.removed.length > 0 || store.paths.some((p) => p.anchorsManual || p.manual.length > 0)
}
/** 自动策略/重算/恢复可能替换结果：有手动工作时先确认，并把确认框抬到所有工具浮层之上。 */
async function confirmAutoRebuild(kind: 'auto' | 'anchor' = 'auto', manual = hasManualWork()): Promise<boolean> {
  if (!manual) return true
  document.documentElement.classList.add('l3-confirming')
  try {
    return await confirmDialog({
      title: t(kind === 'anchor' ? 'l3.anchorModeConfirmTitle' : 'l3.rebuildConfirmTitle'),
      message: t(kind === 'anchor' ? 'l3.anchorModeConfirm' : 'l3.rebuildConfirm'),
      confirmText: t(kind === 'anchor' ? 'l3.anchorModeConfirmOk' : 'l3.rebuildConfirmOk'),
    })
  } finally {
    document.documentElement.classList.remove('l3-confirming')
  }
}

// ── Verovio 流式渲染：骨架先挂，小节逐帧向后铺开（同 2D 页） ───────
let tk: ToolkitLike | null = null
let vbW = 0
let vbH = 0
let revealGen = 0
let revealDone = false
let measureQueue: SVGGElement[] = []
let measureParent: SVGGElement | null = null
let measureAnchor: ChildNode | null = null
let pumpQueued = false
let totalMeasures = 0
const renderProg = createRenderProgress()
const renderPolicy = getDevicePolicy()
const INITIAL_MEASURES = renderPolicy.tier <= 2 ? 2 : 6
const MEASURES_PER_FRAME = renderPolicy.scoreBatch
const REVEAL_CHUNK = Math.max(1, renderPolicy.scoreBatch * 2)
const REVEAL_GUARD = Math.max(4, renderPolicy.scoreBatch * 6)

async function prepareToolkit(xml: string): Promise<boolean> {
  try {
    const mod = await createVerovioModule()
    const inst = new VrvToolkitClass(mod as never) as unknown as ToolkitLike
    const layout = loadLayout()
    inst.setOptions({
      pageWidth: 1200, scale: SCALE,
      spacingLinear: layout.spacingLinear, spacingNonLinear: 0.6,
      spacingSystem: layout.spacingSystem, spacingStaff: layout.spacingStaff,
      breaks: 'none', footer: 'none', header: 'none', font: 'Bravura',
    })
    inst.loadData(ensureNoteTypes(xml)) // 与第五页回退渲染同一份预处理，两页渲染输入完全一致
    tk = inst
    return true
  } catch (err) {
    hintEl.textContent = t('l3.verovioInitFail', { err: String(err) })
    return false
  }
}

/** 流式挂载谱面（要求 heads/时间/轨道/路径已就绪）。
 *  挂载前先完成：第二页文字编辑原样应用 → 全部 <text> 冻结为 <path> 矢量轮廓
 *  （Liberation=Times 文本 / Bravura=SMuFL 字形 / Noto=中文），并把这份纯 path
 *  的完整 SVG 存入 lumiscore.pathSvg——第五页直接消费，进第五页前只处理 path 元素。
 *  返回是否挂载成功：失败时 svg 仍为 null，调用方必须停下。原来 boot 不查返回值，
 *  往下 `svg!.addEventListener` 直接抛 TypeError（boot 用 void 调起，异常只成为
 *  unhandledrejection → 误触首屏看门狗的「异步任务失败」），进度弹窗也永不收尾。 */
async function mountSvgProgressive(): Promise<boolean> {
  const inst = tk!
  // 离屏解析，小节拆下来逐批挂载（避免大谱一次性插入长任务）
  try {
    const parsed = new DOMParser().parseFromString(inst.renderToSVG(1), 'image/svg+xml')
    const srcSvg = parsed.documentElement as unknown as SVGSVGElement
    // ── 第二页编辑（改字/删除/偏移/缩放/加粗/自由文字）原样映射 ──
    // 各步独立降级：任何失败只损失对应增强（编辑/矢量冻结），绝不挡谱面挂载
    const edits = loadSymbolEdits()
    if (edits) {
      try {
        applySymbolEdits(srcSvg, edits)
      } catch (err) {
        console.warn('[连线页] 应用第二页编辑失败（已忽略，按未编辑谱面继续）', err)
      }
    }
    // ── text → path（字体就绪后；失败则保留 text，第五页旧管线兜底） ──
    let fonts: Awaited<ReturnType<typeof ensurePathFonts>> = null
    if (renderPolicy.tier >= 2) {
      try {
        fonts = await ensurePathFonts()
      } catch {
        fonts = null
      }
    }
    if (fonts) {
      try {
        // 第二页指定了网络字体的文字：先把 woff2 分片拉齐再同步转 path
        await preloadTextFonts(srcSvg)
        convertSvgTextsToPaths(srcSvg, fonts)
      } catch (err) {
        console.warn('[连线页] text→path 转换失败（已忽略，保留 text）', err)
      }
    }
    // lumiscore.pathSvg（第五页的提速缓存）不在这里同步序列化了——几 MB 字符串
    // 挡在小节挂载之前是首屏计算的大头。铺开完成后由模块级的 stashPathSvg()
    // 从活动树补写（见其注释）；第五页读不到时会自己渲染+转换，结果一致。
    const measures = Array.from(srcSvg.querySelectorAll<SVGGElement>('g.measure'))
    totalMeasures = measures.length
    measureParent = (measures[0]?.parentNode as SVGGElement | null) ?? null
    const lastM = measures[measures.length - 1] ?? null
    measureAnchor = lastM?.nextSibling ?? null
    measureQueue = measures
    for (const m of measures) m.remove()

    const old = innerEl.querySelector('svg')
    if (old) old.remove()
    svg = document.adoptNode(srcSvg)
    innerEl.appendChild(svg)
    const w = parseFloat(svg.getAttribute('width') ?? '0')
    const h = parseFloat(svg.getAttribute('height') ?? '0')
    vbW = w; vbH = h
    if (w && h) {
      svg.setAttribute('viewBox', `0 0 ${w} ${h}`)
      svg.dataset.vbW = String(w)
      svg.dataset.vbH = String(h)
    }
    edgeLayer = document.createElementNS(SVG_NS, 'g')
    edgeLayer.setAttribute('class', 'lk-layer lk-edges')
    nodeLayer = document.createElementNS(SVG_NS, 'g')
    nodeLayer.setAttribute('class', 'lk-layer lk-nodes')
    termLayer = document.createElementNS(SVG_NS, 'g')
    termLayer.setAttribute('class', 'lk-terms')
    ballLayer = document.createElementNS(SVG_NS, 'g')
    ballLayer.setAttribute('class', 'lk-balls')
    // 层级：竖线 → 连线 → 端点 → 圆点。端点/圆点改成节点复用（只补状态与坐标），
    // 所以这里重建 svg 时必须把两边的缓存丢掉，否则会往已脱离文档的旧节点上写属性
    svg.append(termLayer, edgeLayer, nodeLayer, ballLayer)
    nodeItems = []
    resetBallPool()
    invalidateEdgeCache()
    revealRenders = 0 // 换谱重建：下一批（第一批）仍旧同步画，别等帧
    // 端点表是「量过就不再量」的增量缓存，重建 svg 时必须整张丢掉，
    // 否则会拿旧坐标去套新文档（旧节点已经不在页面里了）
    epById = new Map()
    endpoints = []

    // 竖线初始位置（末端点挂载后再收敛到真实首/尾音）
    startX = 56
    endX = vbW - 56
    notesLo = startX + store.termStartGap
    notesHi = Math.max(notesLo, endX - store.termEndGap)
    applyScale()
    revealGen++
    revealDone = false
    pumpQueued = false
    revealMeasures(INITIAL_MEASURES)
    queuePump()
    return true
  } catch (err) {
    hintEl.textContent = t('l3.verovioRenderFail', { err: String(err) })
    return false
  }
}

/** 最后一节已挂载的小节：给 mountedFrontierX 当 O(1) 前沿用（原来是全量 querySelectorAll + getBBox） */
let lastMountedMeasure: SVGGElement | null = null

/** 把当前谱面写进 lumiscore.pathSvg（第五页的提速缓存，读不到会自渲染回退）。
 *  从【活动树】克隆：铺开完成后小节都已插回原位，摘掉四层连线覆盖层就是纯谱面。
 *  原来是在 mountSvgProgressive 里对拆散前的 srcSvg 同步序列化——几 MB 字符串
 *  挡在小节挂载之前，是首屏计算的大头，现在挪到铺完之后空闲时再做。 */
function stashPathSvg(): void {
  try {
    if (!svg) return
    const clone = svg.cloneNode(true) as SVGSVGElement
    clone.querySelectorAll('.lk-layer, .lk-terms, .lk-balls').forEach((n) => { n.remove() })
    sessionStorage.setItem('lumiscore.pathSvg', new XMLSerializer().serializeToString(clone))
  } catch {
    /* 超限等异常：第五页回退自行渲染+转换 */
  }
}

function revealMeasures(max: number): number {
  if (!measureParent) return 0
  let n = 0
  while (measureQueue.length && n < max) {
    const detached = measureQueue.shift()!
    const live = document.adoptNode(detached)
    measureParent.insertBefore(live, measureAnchor)
    lastMountedMeasure = live as SVGGElement
    n++
  }
  if (n) onRevealProgress()
  if (!measureQueue.length && !revealDone) {
    revealDone = true
    onRevealProgress()
    renderProg.done()
    // 谱面完整了：空闲时把 lumiscore.pathSvg 缓存补上（见 mountSvgProgressive 的说明）
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number
    }
    if (w.requestIdleCallback) w.requestIdleCallback(stashPathSvg, { timeout: 3000 })
    else setTimeout(stashPathSvg, 800)
  } else if (totalMeasures) {
    // 进度直接由队列长度推出来，不必每批 querySelectorAll 一遍（那是 O(M²)）
    renderProg.set(Math.min(1, (totalMeasures - measureQueue.length) / totalMeasures))
  }
  return n
}
function pump(): void {
  pumpQueued = false
  if (!measureQueue.length) return
  revealMeasures(MEASURES_PER_FRAME)
  if (measureQueue.length) queuePump()
}
function queuePump(): void {
  if (pumpQueued) return
  pumpQueued = true
  requestAnimationFrame(pump)
}
function measureTranslateX(m: Element): number {
  const mm = /translate\(\s*(-?[\d.]+)/.exec(m.getAttribute('transform') ?? '')
  return mm && mm[1] !== undefined ? parseFloat(mm[1]) : 0
}
function mountedFrontierX(): number {
  if (!svg) return 0
  // 正常路径直接用最后一节已挂载的小节；只有它不在文档里（换谱/重建）才回退去查
  let last = lastMountedMeasure
  if (!last?.isConnected) {
    const mounted = svg.querySelectorAll<SVGGElement>('g.measure')
    last = mounted[mounted.length - 1] ?? null
    lastMountedMeasure = last
  }
  if (!last) return 0
  let w = 0
  try { w = last.getBBox().width } catch { w = 0 }
  return measureTranslateX(last) + w
}
/** 一次调用最多补 4 批（原来是 24 次循环 × 每批一次整层重绘，一帧能触发二十多次渲染）；
 *  没铺够就交给下一帧继续，播放头推进时自然会追上来 */
const REVEAL_STEPS_PER_CALL = 4
function ensureRevealToUserX(targetX: number): void {
  let guard = 0
  while (
    measureQueue.length &&
    mountedFrontierX() < targetX &&
    guard < Math.min(REVEAL_GUARD, REVEAL_STEPS_PER_CALL)
  ) {
    revealMeasures(REVEAL_CHUNK)
    guard++
  }
  if (measureQueue.length) queuePump()
}

// ── 时间/轨道（不依赖 DOM，流式铺开前就算好） ───────────────────
// 关键：XML 是 midiToXml(lumiscore.midiOrig) 生成的，voice 编号在生成时就与原始轨道
// 一一确定对应（见 shared/midi-xml.ts 的 trackAlloc），这里【原封不动复刻同一分配
// 规则】反推出 staff|voice → 轨道，绝不靠时间/音高事后匹配（左右手同音高重叠会
// 错配，导致串轨与端点看似错位）。
const headTime = new Map<string, number>() // noteId → 秒
interface OrigTrack { name: string; notes: { midi: number }[] }
/** 稀疏数组：下标 = 原始 MIDI 轨号（含空轨），仅非空轨有值 */
let origTracks: (OrigTrack | null)[] = []
/** 非空轨道的下标（路径顺序） */
let origTrackIdx: number[] = []
/** 'staff|voice' → 't<原始轨号>' */
const svToTrack = new Map<string, string>()

function buildTimeAndTracks(xml: string): void {
  heads = parseXmlHeads(xml)
  headTime.clear()
  // 单事件源：与第五页共用 midiAlign 的逐头对齐结果。装饰音、tie、多余 MIDI
  // 事件或转换差异只会留下个别未命中符头，不能因此整曲退回第二时间源。
  const midiEvs = parseMidiEvents(sessionStorage.getItem('lumiscore.midi'))
  const sounding = heads.filter((h) => isLinkableHead(h) && !h.grace)
  if (midiEvs.length) {
    for (const [id, time] of alignHeadsToEvents(sounding, midiEvs)) headTime.set(id, time)
  }
  const missingHeads = sounding.filter((h) => !headTime.has(h.noteId))
  const needsGraceTime = heads.some((h) => h.grace && isLinkableHead(h) && !headTime.has(h.noteId))
  // 普通主音仍以 MIDI 为唯一权威；timemap 只补未命中的单个符头和倚音。
  // 不能因为主音全部命中就整表跳过：标准 MIDI 常省略/合并装饰音，倚音会因此
  // 没有时间证据，端点扫描阶段整簇消失。已有 MIDI 时间的 id 不会被覆盖。
  if (missingHeads.length || needsGraceTime || !midiEvs.length) {
    for (const row of tk!.renderToTimemap()) {
      if (row.on && row.tstamp !== undefined) {
        for (const id of row.on) if (!headTime.has(id)) headTime.set(id, row.tstamp / 1000)
      }
    }
  }
  if (midiEvs.length && missingHeads.length)
    console.warn(`[连线页] ${missingHeads.length} 个符头未命中 MIDI，仅这些符头使用时间映射兜底`)
  const normalizedTimes = normalizeGraceTimes(heads, headTime)
  headTime.clear()
  for (const [id, time] of normalizedTimes) headTime.set(id, time)
  const times = heads.filter((h) => !h.rest && !h.tieCont && headTime.has(h.noteId)).map((h) => headTime.get(h.noteId)!)
  musicDur = times.length ? Math.max(...times) : 0

  origTracks = []
  origTrackIdx = []
  svToTrack.clear()
  const origB64 = sessionStorage.getItem('lumiscore.midiOrig')
  if (origB64) {
    try {
      const bin = atob(origB64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      const midi = new Midi(bytes)
      origTracks = midi.tracks.map((tr, i) =>
        tr.notes.length
          ? { name: tr.name?.trim() || `${t('l3.track')} ${i + 1}`, notes: tr.notes.map((n) => ({ midi: n.midi })) }
          : null,
      )
      origTrackIdx = origTracks.map((tr, i) => (tr ? i : -1)).filter((i) => i >= 0)

      // 复刻 midi-xml.ts trackAlloc：voiceCounter 仅在非空轨间递增；
      // 跨大谱表轨占两个 voice（staff1/staff2 各一），否则按音高中位数单 voice。
      let voiceCounter = 0
      const nextVoice = (): number => ++voiceCounter
      origTracks.forEach((tr, ti) => {
        if (!tr) return
        const mids = tr.notes.map((n) => n.midi)
        const min = Math.min(...mids)
        const max = Math.max(...mids)
        if (min < 55 && max >= 62) {
          const v1 = nextVoice(), v2 = nextVoice()
          svToTrack.set(`1|${v1}`, `t${ti}`)
          svToTrack.set(`2|${v2}`, `t${ti}`)
        } else {
          const sorted = [...mids].sort((a, b) => a - b)
          const med = sorted[Math.floor(sorted.length / 2)]!
          const staff: 1 | 2 = med >= 60 ? 1 : 2
          svToTrack.set(`${staff}|${nextVoice()}`, `t${ti}`)
        }
      })
    } catch {
      origTracks = []
      origTrackIdx = []
    }
  }
}
/**
 * 符头所属轨道键：
 *  · MIDI 导入：复刻 midiToXml 的 voice→轨道映射（跨大谱表的一只手可占高低两个谱表）；
 *  · XML 直导（无原始 MIDI）：标准 MIDI 由 webmscore 从该 XML 导出，按 part+staff
 *    分轨，因此归属键用 part|staff（同谱表内的多个 voice 合并为一条路径），
 *    保证路径数与 MIDI 轨道一一对应，不会出现「两轨四条路径」。
 */
function trackKeyOf(h: XmlHead): string {
  return svToTrack.get(`${h.staff}|${h.voice}`) ?? `staff:${h.part}|${h.staff}`
}
function trackLabel(key: string): string {
  if (key.startsWith('t')) {
    const i = Number(key.slice(1))
    return origTracks[i]?.name ?? `${t('l3.track')} ${i + 1}`
  }
  if (key.startsWith('manual:')) return t('l3.customPath')
  const m = /^staff:(\d+)\|(\d+)$/.exec(key)
  if (m) return `P${Number(m[1]) + 1}·${t(Number(m[2]) === 1 ? 'l3.staff.high' : 'l3.staff.low')}`
  return key
}

/** 路径显示名：用户自定义名优先，否则回退到 trackLabel */
function pathDisplayName(p: PathData): string {
  return p.name?.trim() || trackLabel(p.trackKey)
}

/** 名字去重：在已有路径名中找唯一的名字（冲突时追加 (2)、(3)…） */
function uniquePathName(desired: string, excludeId: string): string {
  const base = desired.trim()
  if (!base) return base
  const used = new Set(store.paths.filter((p) => p.id !== excludeId).map((p) => pathDisplayName(p)))
  if (!used.has(base)) return base
  let n = 2
  while (used.has(`${base} (${n})`)) n++
  return `${base} (${n})`
}

// ── 端点表：只包含已挂载小节里的符头（流式过程中逐步出现） ─────────
function scanMountedEndpoints(): void {
  if (!svg) return
  const r = svg.getBoundingClientRect()
  const vbw = Number(svg.dataset.vbW) || r.width
  const pxPerUnit = r.width / vbw
  // 端点坐标是【用户空间】的，不随缩放/滚动变化 → 量过的符头不必再量。
  // 原来每批都把 heads 全表重查一遍：几千个音符铺开时要几十批，
  // 每批都是 N 次 querySelector + N 次 getBoundingClientRect（每次都是布局读），
  // 首屏计算时间基本都耗在这儿。
  const ep: Endpoint[] = endpoints.slice()
  heads.forEach((h, i) => {
    if (!isLinkableHead(h)) return
    if (epById.has(h.noteId)) return // 已经量过，坐标不会变
    const g = svg!.querySelector<SVGGElement>(`g.note#${CSS.escape(h.noteId)}`)
    if (!g) return // 小节尚未挂载
    // 端点必须落在【符头】中心：g.note 的包围盒含符杆/符尾，取其中心会系统性
    // 偏向符杆一侧（1x 偏 10~12px、放大后更明显）。优先 g.notehead，
    // 找不到再退回整个 note 包围盒。
    const headEl = g.querySelector<SVGGElement>('g.notehead') ?? g
    const nr = headEl.getBoundingClientRect()
    if (!nr.width) return
    const time = headTime.get(h.noteId)
    if (time === undefined) return // 装饰音等无时间证据 → 不做端点
    ep.push({
      id: h.noteId,
      x: (nr.left + nr.width / 2 - r.left) / pxPerUnit,
      y: (nr.top + nr.height / 2 - r.top) / pxPerUnit,
      time,
      midi: h.midi ?? 0,
      lane: `${h.part}|${h.staff}|${h.voice}`,
      trackKey: trackKeyOf(h),
      nodeIdx: i,
      head: h,
    })
  })
  epById = new Map(ep.map((e) => [e.id, e]))
  endpoints = ep.sort((a, b) => a.time - b.time || a.y - b.y)
  if (endpoints.length) {
    // 原来是 Math.min/max(...ep.map(...))：分配临时数组还把上千个值当展开实参传
    let lo = Infinity
    let hi = -Infinity
    for (const e of ep) {
      if (e.x < lo) lo = e.x
      if (e.x > hi) hi = e.x
    }
    notesLo = lo
    notesHi = hi
    startX = lo - store.termStartGap
    if (revealDone) endX = hi + store.termEndGap
  }
}

/** 每批小节挂载后：补端点、刷新自动锚点（头/尾中位数随已铺小节收敛）。
 *  整层重绘（validate + 四层重建）在铺开期间很贵，而 ensureRevealToUserX 一次能连补
 *  好几批——原来每批都全量重绘。改成按帧合并成一次。
 *  例外：第一批必须立刻同步画一次，否则首屏端点要等一帧才出现（标签页在后台时
 *  rAF 根本不跑，就会看着像卡在那儿不渲染）；铺开完成那一次也同步，并落盘。 */
let revealRenderQueued = false
let revealRenders = 0
function onRevealProgress(): void {
  scanMountedEndpoints()
  recomputeAutoAnchors()
  if (revealDone) {
    revealRenderQueued = false
    revealRenders++
    renderAll(true)
    return
  }
  if (revealRenders === 0) {
    revealRenders++
    renderAll(false)
    return
  }
  if (revealRenderQueued) return
  revealRenderQueued = true
  requestAnimationFrame(() => {
    revealRenderQueued = false
    if (revealDone) return
    revealRenders++
    renderAll(false)
  })
}
function pathEndpoints(p: PathData): Endpoint[] {
  const ids = new Set<string>()
  // 走 pathEdges（已滤掉全局 removed）：直接用 p.auto 会把被抑制的幽灵边算进来，
  // 切换策略重建 auto 后头尾/锚点判定随之失真并落盘传给第五页。
  for (const { pair: [a, b] } of pathEdges(p)) {
    ids.add(a)
    ids.add(b)
  }
  return [...ids].map((id) => epById.get(id)).filter((e): e is Endpoint => !!e).sort((a, b) => a.time - b.time)
}

// ── 自动连线：照搬测试项目算法 → 同轨边归集（自动绝不跨轨道） ──────
let graphBuckets = new Map<string, Pair[]>()

function runAuto(policy: AutoPolicy): void {
  const graph = computeAutoGraph(heads, policy)
  graphBuckets = new Map()
  for (const e of graph.edges) {
    const a = heads[e.from], b = heads[e.to]
    if (!a || !b) continue
    // ① 普通同刻边仍是和弦/多声部同时发声，必须刷掉；只有具备明确
    //    graceGroup/graceOrder/graceMainId 依据的倚音步骤才允许共用拍位。
    if (isBlockedSameOnsetEdge(a, b)) continue
    // ② 自动连线不允许跨轨道：两端归属不同键直接丢弃（测试项目 voice 边界即此约束）
    const ka = trackKeyOf(a), kb = trackKeyOf(b)
    if (ka !== kb) continue
    const pair: Pair = [a.noteId, b.noteId]
    const arr = graphBuckets.get(ka) ?? []
    arr.push(pair)
    graphBuckets.set(ka, arr)
  }
  const pendingGraceMigration = store.paths.some((p) => p.graceEdgesMigrated !== true)
  if (pendingGraceMigration) {
    // 旧工程的 auto 已持久化，直接改算法不会自动写回。每个路径只在首次载入
    // 补一次新图中的倚音边，其他自动边、手动边和锚点保持原样；removed 仍
    // 生效。完成标记随工程保存：AI/项目导入给出的显式结果不会在下次进入时
    // 被当成“旧缺边”再次补回。新建路径也带标记，不做额外二次迁移。
    invalidateEdgeCache()
    const changed = migrateLegacyGraceEdges(store.paths, graphBuckets, heads, store.removed)
    // 此处发生在首次挂载前，persist() 的 dirtyWatch 尚未开启；若不立即
    // 落盘，刷新/AI replace 后仍会重复迁移。无实际补边也要保存完成标记。
    try { sessionStorage.setItem(LINKS_KEY, JSON.stringify(store)) } catch { /* noop */ }
    if (changed) invalidateEdgeCache()
  }
}

function makePath(key: string, colorIdx: number): PathData {
  return {
    id: `p${++pathSeq}`,
    color: themePathPalette(colorIdx + 1)[colorIdx]!,
    trackKey: key,
    auto: graphBuckets.get(key) ?? [],
    manual: [],
    ayStart: [], ayEnd: [],
    anchorIdsStart: [], anchorIdsEnd: [], startLinks: {}, endLinks: {},
    missingDismissed: [], anchorMode: 'focus',
    anchorModeStart: 'focus', anchorModeEnd: 'focus',
    anchorsManual: false, anchorsManualStart: false, anchorsManualEnd: false,
    linksMigrated: true,
    graceEdgesMigrated: true,
  }
}

function buildDefaultPathsFromAuto(): void {
  store.paths = []
  if (origTrackIdx.length) {
    // 有多少个（非空）原始轨道就建多少条路径，顺序/名字沿用原始轨
    origTrackIdx.forEach((ti, colorIdx) => { store.paths.push(makePath(`t${ti}`, colorIdx)) })
  } else {
    // XML 直导：按算法实际产出的归属键建路径
    ;[...graphBuckets.keys()].sort().forEach((key, i) => { store.paths.push(makePath(key, i)) })
  }
  recomputeAutoAnchors()
  store.selected = store.paths[0]?.id ?? ''
}

function rebuildAutoKeepManual(): void {
  runAuto(store.policy)
  for (const p of store.paths) {
    p.auto = graphBuckets.get(p.trackKey) ?? []
    // 自动边被策略整体替换，但全局 removed 仍在 pathEdges 中继续抑制用户删过的边。
    // 手动路径的锚点/显式连接原样保留；新产生的半连接不会自动补锚点。
  }
  // 新归属键 → 追加路径；人工边/人工锚点保留
  const used = new Set(store.paths.map((p) => p.trackKey))
  graphBuckets.forEach((edges, key) => {
    if (used.has(key) || !edges.length) return
    store.paths.push(makePath(key, store.paths.length))
  })
  recomputeAutoAnchors()
  if (!store.paths.some((p) => p.id === store.selected)) store.selected = store.paths[0]?.id ?? ''
}
/** 用户切换某一侧 focus/parallel：明确重建该侧锚点，另一侧保持原状。 */
function applyAnchorMode(p: PathData, which: AnchorWhich, mode: AnchorMode): void {
  if (which === 'start') p.anchorModeStart = mode
  else p.anchorModeEnd = mode
  p.anchorMode = p.anchorModeStart ?? 'focus'
  if (which === 'start') p.anchorsManualStart = false
  else p.anchorsManualEnd = false
  // 任一侧仍手动时保留兼容字段；两侧都恢复自动后才清除。
  p.anchorsManual = p.anchorsManualStart === true || p.anchorsManualEnd === true
  recomputeAutoAnchors()
  renderAll()
}
/** 一键把所有路径的漏音头/尾接到指定方向锚点；只处理有真实边的头/尾。 */
function connectMissingSide(which: AnchorWhich): number {
  const refs = which === 'start' ? validation.missingHeads : validation.missingTails
  let count = 0
  for (const ref of refs) {
    const p = store.paths.find((x) => x.id === ref.pathId)
    const e = epById.get(ref.noteId)
    if (!p || !e) continue
    // focus 复用一个共同锚点；parallel 每个漏音各自打点，避免完全重叠。
    const mode = anchorModeOf(p, which)
    let anchorId: string | null = null
    if (mode === 'focus') anchorId = anchorIdsOf(p, which)[0] ?? null
    if (!anchorId) anchorId = addAnchor(p, which, e.y)
    if (connectNoteToAnchor(p, which, ref.noteId, anchorId)) count++
  }
  invalidateEdgeCache()
  renderAll()
  return count
}

// ── 头/尾端点与自动锚点（广义费马点 = 一维中位数，使接线总长最短） ─────
function medianYs(ys: number[]): number | null {
  if (!ys.length) return null
  const s = [...ys].sort((a, b) => a - b)
  const mid = s.length >> 1
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
}
function nearestAnchor(ys: number[], y: number): number {
  let best = ys[0]!, bd = Infinity
  for (const a of ys) { const d = Math.abs(a - y); if (d < bd) { bd = d; best = a } }
  return best
}

/** 路径的头（无入边）/尾（无出边）端点 id（自动边与人工边合并计算） */
function pathHeadsTails(p: PathData): { heads: string[]; tails: string[] } {
  const nodes = new Set<string>()
  const indeg = new Set<string>()
  const outAdj = new Map<string, string[]>()
  // 同 pathEndpoints：必须基于过滤 removed 后的边，否则被抑制的自动边会伪造头/尾。
  for (const { pair: [a, b] } of pathEdges(p)) {
    if (!epById.has(a) || !epById.has(b)) continue
    nodes.add(a); nodes.add(b)
    indeg.add(b)
    ;(outAdj.get(a) ?? outAdj.set(a, []).get(a)!).push(b)
  }
  const heads: string[] = []
  const tails: string[] = []
  for (const id of nodes) {
    if (!indeg.has(id)) heads.push(id)
    if (!(outAdj.get(id)?.length)) tails.push(id)
  }
  return { heads, tails }
}

/** 自动锚点：focus=所有头/尾共用 y 中位数；parallel=每个头/尾各一个锚点。
 *  只处理 anchorsManual=false 的路径；手动路径的 y、ID、显式连接一律保留。 */
function recomputeAutoAnchors(): void {
  // 头/尾判定现在走 pathEdges（带缓存）；本函数总在 auto/manual 改动后调用，
  // 先作废缓存，避免读到改动前的旧边表。
  invalidateEdgeCache()
  store.paths.forEach((p, pathIndex) => {
    // 单侧手动只冻结该侧；另一侧仍可随自动边/策略收敛。
    const { heads, tails } = pathHeadsTails(p)
    const modeStart = anchorModeOf(p, 'start')
    const modeEnd = anchorModeOf(p, 'end')
    p.anchorModeStart = modeStart
    p.anchorModeEnd = modeEnd
    p.anchorMode = modeStart
    const rebuildSide = (which: AnchorWhich, noteIds: string[]): void => {
      // normalize 只在 loadStore 执行一次；这里同样不能重分配已有稳定 ID。
      if (anchorsManualOf(p, which)) return
      const mode = which === 'start' ? modeStart : modeEnd
      const pathOffset = mode === 'parallel' ? ((pathIndex % 5) - 2) * 2 : 0
      const ids = anchorIdsOf(p, which)
      const oldLinks = linksOf(p, which)
      const located = noteIds
        .map((noteId) => ({ noteId, e: epById.get(noteId) }))
        .filter((x): x is { noteId: string; e: Endpoint } => !!x.e)
      if (mode === 'focus') {
        const med = medianYs(located.map((x) => x.e.y))
        if (med === null) {
          p.ayStart = which === 'start' ? [] : p.ayStart
          p.ayEnd = which === 'end' ? [] : p.ayEnd
          if (which === 'start') p.anchorIdsStart = []; else p.anchorIdsEnd = []
          if (which === 'start') p.startLinks = {}; else p.endLinks = {}
          return
        }
        let id = ids[0]
        if (!id) id = allocateAnchorId()
        const nextLinks: Record<string, string> = {}
        for (const { noteId } of located) nextLinks[noteId] = id
        if (which === 'start') {
          p.ayStart = [med]; p.anchorIdsStart = [id]; p.startLinks = nextLinks
        } else {
          p.ayEnd = [med]; p.anchorIdsEnd = [id]; p.endLinks = nextLinks
        }
        return
      }
      // parallel：优先复用该音上次连接的锚点，流式铺开/自动重建时不跳点。
      const nextIds: string[] = []
      const nextYs: number[] = []
      const nextLinks: Record<string, string> = {}
      const used = new Set<string>()
      for (const { noteId, e } of located) {
        let id = oldLinks[noteId]
        if (!id || used.has(id) || !ids.includes(id)) id = allocateAnchorId()
        used.add(id)
        nextIds.push(id)
        nextYs.push(e.y + pathOffset)
        nextLinks[noteId] = id
      }
      if (which === 'start') {
        p.ayStart = nextYs; p.anchorIdsStart = nextIds; p.startLinks = nextLinks
      } else {
        p.ayEnd = nextYs; p.anchorIdsEnd = nextIds; p.endLinks = nextLinks
      }
    }
    rebuildSide('start', heads)
    rebuildSide('end', tails)
  })
}

// ── 校验（只算/标红，不拦截） ───────────────────────────────────
interface MissingRef { pathId: string; noteId: string }
interface BadAnchorRef { pathId: string; which: AnchorWhich; id: string }
interface Validation {
  backward: Set<string> // "pathId|a|b"
  badNodes: Set<string> // 倒流边涉及的端点 id
  orphans: Set<string> // 任何路径都没有 note-note 边的端点（完全孤立）
  missingHeads: MissingRef[] // 有入边/出边的一半连接，但缺起点锚点连接的头
  missingTails: MissingRef[]
  /** noteId → 缺失类型；同一音符在不同路径重复出现时保留首个用于提示。 */
  missingHeadIds: Set<string>
  missingTailIds: Set<string>
  missingHeadKeys: Set<string> // pathId|noteId
  missingTailKeys: Set<string>
  badAnchors: Set<string> // pathId|start/end（缺整个方向的锚点，硬错误）
  emptyAnchors: BadAnchorRef[] // 存在但没有任何显式连接的锚点
  emptyAnchorKeys: Set<string>
}
function validate(): Validation {
  const v: Validation = {
    backward: new Set(), badNodes: new Set(), orphans: new Set(),
    missingHeads: [], missingTails: [],
    missingHeadIds: new Set(), missingTailIds: new Set(),
    missingHeadKeys: new Set(), missingTailKeys: new Set(),
    badAnchors: new Set(), emptyAnchors: [], emptyAnchorKeys: new Set(),
  }
  const used = new Set<string>()
  for (const pth of store.paths) {
    for (const { pair } of pathEdges(pth)) {
      const [a, b] = pair
      const ea = epById.get(a), eb = epById.get(b)
      if (!ea || !eb) continue
      used.add(a); used.add(b)
      const graceSameOnset = ea.head.measure === eb.head.measure
        && Math.abs(ea.head.onset - eb.head.onset) < 1e-6
        && isAllowedSameOnsetEdge(ea.head, eb.head)
      if (eb.time <= ea.time + 1e-6 && !graceSameOnset) {
        v.backward.add(`${pth.id}|${a}|${b}`)
        v.badNodes.add(a); v.badNodes.add(b)
      }
    }
    const { heads, tails } = pathHeadsTails(pth)
    // 流式铺开期间未来音符还没入表，当前头/尾只是临时集合：不报漏音、不清映射。
    if (revealDone) {
      // 头/尾来自真实 note-note 边，因此天然排除了两头皆空的 orphan。
      for (const noteId of heads) {
        if (linkedAnchorId(pth, 'start', noteId)) continue
        v.missingHeads.push({ pathId: pth.id, noteId })
        v.missingHeadIds.add(noteId); v.missingHeadKeys.add(`${pth.id}|${noteId}`)
      }
      for (const noteId of tails) {
        if (linkedAnchorId(pth, 'end', noteId)) continue
        v.missingTails.push({ pathId: pth.id, noteId })
        v.missingTailIds.add(noteId); v.missingTailKeys.add(`${pth.id}|${noteId}`)
      }
      // 已获得入/出边的音符不再是头/尾：丢弃旧映射，防止以后删边时复活。
      const headSet = new Set(heads), tailSet = new Set(tails)
      const sl = pth.startLinks ?? {}
      for (const noteId of Object.keys(sl)) if (!headSet.has(noteId)) delete sl[noteId]
      const el = pth.endLinks ?? {}
      for (const noteId of Object.keys(el)) if (!tailSet.has(noteId)) delete el[noteId]
    }
    if (!pth.ayStart.length) v.badAnchors.add(`${pth.id}|start`)
    if (!pth.ayEnd.length) v.badAnchors.add(`${pth.id}|end`)
    for (const which of ['start', 'end'] as const) {
      const ids = anchorIdsOf(pth, which)
      const links = linksOf(pth, which)
      const activeNotes = new Set(which === 'start' ? heads : tails)
      const linked = new Set<string>()
      // 只统计当前头/尾的有效连接；旧边已删掉后残留的 note 映射不能让空锚点免责。
      for (const noteId of activeNotes) {
        const id = links[noteId]
        if (id && ids.includes(id)) linked.add(id)
      }
      for (const id of ids) {
        if (linked.has(id)) continue
        v.emptyAnchors.push({ pathId: pth.id, which, id })
        v.emptyAnchorKeys.add(anchorKey(pth.id, which, id))
      }
    }
  }
  for (const e of endpoints) if (!used.has(e.id)) v.orphans.add(e.id)
  return v
}
let validation: Validation = {
  backward: new Set(), badNodes: new Set(), orphans: new Set(),
  missingHeads: [], missingTails: [],
  missingHeadIds: new Set(), missingTailIds: new Set(),
  missingHeadKeys: new Set(), missingTailKeys: new Set(),
  badAnchors: new Set(), emptyAnchors: [], emptyAnchorKeys: new Set(),
}

/** 最终判定：每条路径 有起/终锚点、非空、边严格单向（头/尾自动接竖线）；漏音不管 */
function finalCheck(): string[] {
  if (!revealDone) return [t('l3.rendering')]
  const problems: string[] = []
  for (const pth of store.paths) {
    const tag = pathDisplayName(pth)
    // 整侧无锚点不再硬拦截：其头/尾已进入 missing 集合，下一步走“漏音仍继续”
    // 确认。这里只拦截真正没有任何 note-note 边的空路径。
    const es = pathEdges(pth)
    if (!es.length) { problems.push(t('l3.problem.empty', { tag })); continue }
    for (const { pair } of es) {
      const ea = epById.get(pair[0]), eb = epById.get(pair[1])
      const graceSameOnset = ea && eb && ea.head.measure === eb.head.measure
        && Math.abs(ea.head.onset - eb.head.onset) < 1e-6
        && isAllowedSameOnsetEdge(ea.head, eb.head)
      if (!ea || !eb || (eb.time <= ea.time + 1e-6 && !graceSameOnset)) {
        problems.push(t('l3.problem.backward', { tag })); break
      }
    }
  }
  return [...new Set(problems)]
}

/** 已确认 unlit：只在谱面完整铺开后，把已经修好（不再属于漏音）的 id 移除。
 *  未铺开时 validation 只覆盖已挂载端点，绝不能拿部分集合误清空旧记录。 */
function pruneConfirmedUnlit(): void {
  if (!revealDone) return
  const stillMissing = new Set<string>([
    ...validation.missingHeadIds,
    ...validation.missingTailIds,
  ])
  const linkedNow = new Set<string>()
  for (const p of store.paths) {
    const { heads, tails } = pathHeadsTails(p)
    for (const id of heads) if (linkedAnchorId(p, 'start', id)) linkedNow.add(id)
    for (const id of tails) if (linkedAnchorId(p, 'end', id)) linkedNow.add(id)
  }
  let changed = false
  for (const id of [...confirmedUnlit]) {
    // 只有当前仍有真实头/尾身份，且该侧已显式接上锚点，才算“已修复”。
    // 若用户把 note-note 边删光，id 会同时离开 missing 集合与 linkedNow，
    // 此时它只是变成了 orphan，不能因此恢复第五页点亮。
    if (!linkedNow.has(id)) continue
    if (stillMissing.has(id)) continue
    confirmedUnlit.delete(id)
    changed = true
  }
  const next = [...confirmedUnlit]
  if (changed || (store.unlit?.length ?? 0) !== next.length) store.unlit = next
  else if (!store.unlit) store.unlit = next
}

// ── 错误列表 / hover 气泡 / 定位导航 ───────────────────────────
type ErrorKind = 'backward' | 'badNode' | 'orphan' | 'missingHead' | 'missingTail' | 'badAnchor' | 'emptyAnchor'
interface ErrorEntry {
  kind: ErrorKind
  pathId: string
  noteId?: string
  pair?: Pair
  which?: AnchorWhich
  anchorId?: string
}
function pathOfNote(noteId: string): PathData | null {
  for (const p of store.paths) {
    if (pathEdges(p).some(({ pair }) => pair[0] === noteId || pair[1] === noteId)) return p
  }
  const ep = epById.get(noteId)
  return store.paths.find((p) => p.trackKey === ep?.trackKey) ?? selectedPath() ?? store.paths[0] ?? null
}
function errorEntries(): ErrorEntry[] {
  const out: ErrorEntry[] = []
  if (!revealDone) return out
  // 稳定顺序：倒流边 → 倒流端点 → 孤立音 → 缺起点 → 缺终点 → 整侧缺锚点 → 无连接锚点。
  for (const p of store.paths) {
    for (const { pair } of pathEdges(p)) {
      if (validation.backward.has(`${p.id}|${pair[0]}|${pair[1]}`)) {
        out.push({ kind: 'backward', pathId: p.id, pair })
      }
    }
  }
  for (const e of endpoints) {
    if (!validation.badNodes.has(e.id)) continue
    const p = pathOfNote(e.id)
    if (p) out.push({ kind: 'badNode', pathId: p.id, noteId: e.id })
  }
  for (const e of endpoints) {
    if (!validation.orphans.has(e.id)) continue
    const p = pathOfNote(e.id)
    if (p) out.push({ kind: 'orphan', pathId: p.id, noteId: e.id })
  }
  for (const ref of validation.missingHeads) out.push({ kind: 'missingHead', ...ref })
  for (const ref of validation.missingTails) out.push({ kind: 'missingTail', ...ref })
  for (const p of store.paths) {
    if (!p.ayStart.length) out.push({ kind: 'badAnchor', pathId: p.id, which: 'start' })
    if (!p.ayEnd.length) out.push({ kind: 'badAnchor', pathId: p.id, which: 'end' })
  }
  for (const a of validation.emptyAnchors) {
    out.push({ kind: 'emptyAnchor', pathId: a.pathId, which: a.which, anchorId: a.id })
  }
  return out
}
function errorEntryText(entry: ErrorEntry): string {
  const p = store.paths.find((x) => x.id === entry.pathId)
  const tag = p ? pathDisplayName(p) : ''
  const side = entry.which === 'end' ? t('l3.term.end') : t('l3.term.start')
  switch (entry.kind) {
    case 'backward':
    case 'badNode': return t('l3.err.backward')
    case 'orphan': return t('l3.err.orphan')
    case 'missingHead': return t('l3.err.missingHead', { tag })
    case 'missingTail': return t('l3.err.missingTail', { tag })
    case 'badAnchor': return t('l3.err.badAnchor', { tag, side })
    case 'emptyAnchor': return t('l3.err.emptyAnchor', { tag, side })
  }
}
let errorTip: HTMLDivElement | null = null
function ensureErrorTip(): HTMLDivElement {
  if (errorTip?.isConnected) return errorTip
  errorTip = document.createElement('div')
  errorTip.className = 'lk-error-tip'
  errorTip.setAttribute('role', 'tooltip')
  document.body.appendChild(errorTip)
  return errorTip
}
function hideErrorTip(): void {
  if (errorTip) errorTip.style.display = 'none'
}
function placeErrorTip(clientX: number, clientY: number): void {
  const tip = ensureErrorTip()
  tip.style.display = 'block'
  const r = tip.getBoundingClientRect()
  const left = clamp(clientX + 14, 8, Math.max(8, window.innerWidth - r.width - 8))
  const top = clamp(clientY + 16, 8, Math.max(8, window.innerHeight - r.height - 8))
  tip.style.left = `${left}px`
  tip.style.top = `${top}px`
}
function showErrorTip(text: string, clientX: number, clientY: number): void {
  const tip = ensureErrorTip()
  tip.textContent = text
  placeErrorTip(clientX, clientY)
}
function errorTargetEl(entry: ErrorEntry): SVGElement | null {
  const esc = CSS.escape
  if (entry.kind === 'backward' && entry.pair) {
    return svg?.querySelector<SVGPathElement>(
      `.lk-edge[data-path-id="${esc(entry.pathId)}"][data-from="${esc(entry.pair[0])}"][data-to="${esc(entry.pair[1])}"] .lk-edge-line`,
    ) ?? null
  }
  if (entry.noteId) {
    return svg?.querySelector<SVGCircleElement>(
      `g.lk-node-g[data-ep="${esc(entry.noteId)}"] .lk-node`,
    ) ?? null
  }
  if (entry.kind === 'emptyAnchor' && entry.anchorId) {
    return svg?.querySelector<SVGCircleElement>(
      `.lk-anchor[data-path-id="${esc(entry.pathId)}"][data-anchor-id="${esc(entry.anchorId)}"]`,
    ) ?? null
  }
  if (entry.which) {
    return svg?.querySelector<SVGLineElement>(`.lk-term-line[data-which="${entry.which}"]`) ?? null
  }
  return null
}
function flashErrorEl(el: SVGElement): void {
  el.classList.remove('lk-error-flash')
  // 强制重新触发动画；只读取一次布局。
  void el.getBoundingClientRect()
  el.classList.add('lk-error-flash')
  window.setTimeout(() => el.classList.remove('lk-error-flash'), 2200)
}
function centerOnSvgEl(el: SVGElement): void {
  const r = el.getBoundingClientRect()
  const sr = scoreEl.getBoundingClientRect()
  const targetL = scoreEl.scrollLeft + (r.left - sr.left) - sr.width / 2 + r.width / 2
  const targetT = scoreEl.scrollTop + (r.top - sr.top) - sr.height / 2 + r.height / 2
  scoreEl.scrollLeft = Math.max(0, targetL)
  scoreEl.scrollTop = Math.max(0, targetT)
}
let errorCursor = -1
function navigateError(dir: -1 | 1): void {
  // 错误集合覆盖完整谱面；流式铺开未完成时先同步补完剩余小节，避免漏导航。
  if (measureQueue.length) revealMeasures(measureQueue.length) // 完成回调会 renderAll
  const entries = errorEntries()
  if (!entries.length) {
    hintEl.textContent = t('l3.noErrors')
    hintEl.style.color = 'var(--sh-ok, var(--lk-ok))'
    window.setTimeout(() => { hintEl.style.color = '' }, 1800)
    hideErrorTip()
    return
  }
  if (errorCursor < 0) errorCursor = dir > 0 ? -1 : 0
  errorCursor = (errorCursor + dir + entries.length) % entries.length
  const entry = entries[errorCursor]!
  store.selected = entry.pathId
  selectedAnchor = entry.kind === 'emptyAnchor' && entry.which && entry.anchorId
    ? { pathId: entry.pathId, which: entry.which, id: entry.anchorId }
    : null
  selectedEdge = entry.kind === 'backward' && entry.pair
    ? { pathId: entry.pathId, pair: entry.pair }
    : null
  pendingFrom = null
  renderAll()
  const el = errorTargetEl(entry)
  if (el) {
    centerOnSvgEl(el)
    flashErrorEl(el)
    const r = el.getBoundingClientRect()
    showErrorTip(errorEntryText(entry), r.left + r.width / 2, r.top + r.height / 2)
  }
}
function hoverErrorText(target: Element): string | null {
  if (!revealDone) return null
  const anchor = target.closest?.('.lk-anchor, .lk-anchor-hit') as SVGCircleElement | null
  if (anchor?.dataset.anchorId) {
    const key = anchorKey(anchor.dataset.pathId!, anchor.dataset.which as AnchorWhich, anchor.dataset.anchorId)
    return validation.emptyAnchorKeys.has(key) ? t('l3.err.emptyAnchorSimple') : null
  }
  const termHit = target.closest?.('.lk-term-hit') as SVGLineElement | null
  if (termHit?.dataset.which) {
    const which = termHit.dataset.which as AnchorWhich
    const p = selectedPath()
    if (p && validation.badAnchors.has(`${p.id}|${which}`)) {
      return t('l3.err.badAnchor', { tag: pathDisplayName(p), side: which === 'end' ? t('l3.term.end') : t('l3.term.start') })
    }
  }
  const edge = target.closest?.('.lk-edge-hit') as SVGPathElement | null
  if (edge?.dataset.pathId && edge.dataset.from && edge.dataset.to) {
    const key = `${edge.dataset.pathId}|${edge.dataset.from}|${edge.dataset.to}`
    return validation.backward.has(key) ? t('l3.err.backward') : null
  }
  const node = target.closest?.('[data-ep]') as SVGGElement | null
  const id = node?.dataset.ep
  if (!id) return null
  const parts: string[] = []
  if (validation.badNodes.has(id)) parts.push(t('l3.err.backward'))
  if (validation.orphans.has(id)) parts.push(t('l3.err.orphan'))
  if (validation.missingHeadIds.has(id)) parts.push(t('l3.err.missingHeadSimple'))
  if (validation.missingTailIds.has(id)) parts.push(t('l3.err.missingTailSimple'))
  return parts.length ? parts.join(' · ') : null
}
function onErrorHover(e: PointerEvent): void {
  if (epDrag || anchorDrag || edgeMidDrag || termDrag) { hideErrorTip(); return }
  const target = e.target instanceof Element ? e.target : null
  if (!target) { hideErrorTip(); return }
  const text = hoverErrorText(target)
  if (!text) { hideErrorTip(); return }
  showErrorTip(text, e.clientX, e.clientY)
}

// ── 覆盖层渲染 ────────────────────────────────────────────────
let pendingFrom: string | null = null
let selectedEdge: { pathId: string; pair: Pair } | null = null
let selectedAnchor: { pathId: string; which: AnchorWhich; id: string } | null = null
/** 锚点 pointerdown 会重建层，后续 click 的目标可能变成 svg；短暂吞掉这一次。 */
let suppressAnchorClickUntil = 0
let mouseUser: { x: number; y: number } | null = null
interface AnchorSnap {
  pathId: string
  which: AnchorWhich
  x: number
  y: number
  /** 命中已有锚点时复用；否则松手新建。 */
  id: string | null
}
// 端点拖动：重连选中边 / 新建连线。pointerdown 记录起点，移动超过阈值进入拖动，
// 释放时若有吸附目标则执行重连/新建（重连到对端则删除该边），否则当作单击。
interface EpDrag {
  id: string
  startX: number
  startY: number
  moved: boolean
  /** 手指按压：位移阈值要放宽（见 EP_TAP_SLOP），否则轻点被当成拖动，端点选不上 */
  touch: boolean
  /** true=拖动选中边的端点以重连；false=从端点拖出新建连线 */
  reconnect: boolean
  edgePathId?: string
  edgePair?: Pair
  snapId: string | null
  anchorSnap: AnchorSnap | null
  /** 只有端点已被选中（pendingFrom 或选中边端点）才允许拖动，否则本按压只是单击选中 */
  allowDrag: boolean
}
let epDrag: EpDrag | null = null
const EP_DRAG_THRESHOLD = 4 // px，区分单击与拖动
/** 手指按住端点时坐标天然抖动，4px 一碰就超；轻点判定放宽到 12px */
const EP_TAP_SLOP = 12
const SNAP_RADIUS = 22 // SVG 用户单位，吸附半径
const LONG_PRESS_MS = 450 // 长按触发「共端点重连相邻两边」

// 长按共端点重连：选中端点后长按，该端点同路径的入边+出边均变虚线，拖动时两边同时重连
let longPressTimer: number | null = null
let longPressActive = false

// 选中边中间拖动加点：A-B 选中后从线段中间拖到 C → A-C-B
interface EdgeMidDrag {
  pathId: string
  pair: Pair
  startX: number
  startY: number
  moved: boolean
  snapId: string | null
  anchorSnap: AnchorSnap | null
}
let edgeMidDrag: EdgeMidDrag | null = null
// 当前持有拖拽的那根手指/光标：多指同屏时，第二根手指的 move/up/cancel 会
// 落到同一组全局 window 监听器上，把第一根手指正在进行的拖拽劫持甚至提前提交。
let dragPointerId: number | null = null
const tempLine = document.createElementNS(SVG_NS, 'path')
tempLine.setAttribute('class', 'lk-temp')
tempLine.style.stroke = 'var(--lk-ink)'
tempLine.setAttribute('visibility', 'hidden')

/** 有选中态（端点/边/锚点）时隐藏运动圆球，取消选中或播放时重新渲染 */
function selectionActive(): boolean {
  return pendingFrom !== null || selectedEdge !== null || selectedAnchor !== null || longPressActive
}

/** 屏幕像素 → 当前 SVG 用户单位。所有动态宽度/半径/命中带都走这里，
 *  与 clientToUser 使用同一个显示缩放口径（非 viewBox 的几何缩放）。 */
function screenUnits(px: number): number {
  return px / Math.max(0.05, svgScale)
}
function currentStrokeWidth(multiplier = 1): number {
  return (store?.strokeWidth ?? DEFAULT_STROKE_WIDTH) * multiplier
}
function applyAppearance(el: SVGElement, kind: 'edge' | 'node' | 'anchor' | 'temp', multiplier = 1): void {
  if (kind === 'edge') {
    el.style.strokeWidth = String(screenUnits(currentStrokeWidth(multiplier)))
    el.style.opacity = String(store?.edgeOpacity ?? DEFAULT_EDGE_OPACITY)
  } else if (kind === 'node') {
    // 端点直径 = 当前线宽 × 2：r=线宽；选中/错误态只加粗描边，不改变直径。
    if (el.tagName.toLowerCase() === 'circle') el.setAttribute('r', String(screenUnits(currentStrokeWidth())))
    const emph = el.classList.contains('is-endpoint-sel') || el.classList.contains('is-pending') ||
      el.classList.contains('is-snap') || el.classList.contains('is-bad-flash')
    el.style.strokeWidth = String(screenUnits(1.4 * (emph ? 1.25 : 1) * multiplier))
    el.style.opacity = String(store?.nodeOpacity ?? DEFAULT_NODE_OPACITY)
  } else if (kind === 'anchor') {
    // 锚点圆与端点同一尺寸规则、同一不透明度；选中仅加粗描边。
    if (el.tagName.toLowerCase() === 'circle') el.setAttribute('r', String(screenUnits(currentStrokeWidth())))
    el.style.strokeWidth = String(screenUnits(el.classList.contains('is-selected') ? 2.2 : 1.5))
    el.style.opacity = String(store?.nodeOpacity ?? DEFAULT_NODE_OPACITY)
  } else {
    el.style.strokeWidth = String(screenUnits(currentStrokeWidth(multiplier)))
    el.style.opacity = String(store?.edgeOpacity ?? DEFAULT_EDGE_OPACITY)
  }
}
/** 缩放后统一重设所有动态 SVG 几何；内联样式优先于 index.html 里的固定 px。 */
function applySvgScreenMetrics(): void {
  if (!svg) return
  const sw = screenUnits(currentStrokeWidth())
  svg.querySelectorAll<SVGPathElement>('.lk-edge-line').forEach((el) => {
    el.style.strokeWidth = String(el.classList.contains('is-emphasis') ? sw * 1.25 : sw)
    el.style.opacity = String(store.edgeOpacity ?? DEFAULT_EDGE_OPACITY)
  })
  const hitPx = matchMedia('(pointer: coarse)').matches ? 28 : 16
  const hitW = screenUnits(hitPx)
  svg.querySelectorAll<SVGPathElement>('.lk-edge-hit').forEach((el) => {
    el.style.strokeWidth = String(hitW)
  })
  svg.querySelectorAll<SVGCircleElement>('.lk-node').forEach((el) => { applyAppearance(el, 'node') })
  svg.querySelectorAll<SVGCircleElement>('.lk-node-hit').forEach((el) => {
    el.setAttribute('r', String(screenUnits(hitPx / 2 + 3)))
  })
  svg.querySelectorAll<SVGCircleElement>('.lk-anchor').forEach((el) => {
    el.setAttribute('r', String(screenUnits(currentStrokeWidth())))
    el.style.strokeWidth = String(screenUnits(el.classList.contains('is-selected') ? 2.2 : 1.5))
    el.style.opacity = String(store.nodeOpacity ?? DEFAULT_NODE_OPACITY)
  })
  svg.querySelectorAll<SVGCircleElement>('.lk-anchor-hit').forEach((el) => {
    el.setAttribute('r', String(screenUnits(matchMedia('(pointer: coarse)').matches ? 18 : 14)))
  })
  svg.querySelectorAll<SVGLineElement>('.lk-term-line').forEach((el) => {
    el.style.strokeWidth = String(screenUnits(1.5))
    el.style.opacity = '0.7'
  })
  svg.querySelectorAll<SVGLineElement>('.lk-term-hit').forEach((el) => {
    el.style.strokeWidth = String(screenUnits(matchMedia('(pointer: coarse)').matches ? 44 : 24))
  })
  svg.querySelectorAll<SVGCircleElement>('.lk-ball').forEach((el) => {
    el.setAttribute('r', String(screenUnits(5)))
    el.style.strokeWidth = String(screenUnits(1.5))
  })
  tempLine.style.strokeWidth = String(screenUnits(currentStrokeWidth()))
  tempLine.style.opacity = String(store.edgeOpacity ?? DEFAULT_EDGE_OPACITY)
}
function applyViewStyle(): void {
  applySvgScreenMetrics()
}

function renderAll(save = true): void {
  if (!edgeLayer || !nodeLayer || !termLayer || !ballLayer) return
  // 边表缓存在一次整层重绘的范围内有效：渲染中途 store 不会再变，
  // 之后到下一次 renderAll 之间（播放每帧）都直接命中缓存
  invalidateEdgeCache()
  inferLegacyLinks()
  renderRev++ // validation 只在这里重算，端点 class 缓存的签名要能感知到
  validation = validate()
  pruneConfirmedUnlit()
  renderTerms()
  renderEdges()
  renderNodes()
  renderPathWindow()
  if (selectionActive()) {
    ballLayer!.innerHTML = '' // 选中时隐藏圆球
    resetBallPool() // 池子里的圆点跟着这层一起没了
  } else {
    renderBalls(localTau)
  }
  if (save) persist()
  // 工具面板只在打开时存在；用于刷新“漏音数量 / 策略选择”，不观察整棵 body 子树。
  window.dispatchEvent(new Event('l3:render'))
}

function renderTerms(): void {
  termLayer!.innerHTML = ''
  if (!svg) return
  const vbH = Number(svg.dataset.vbH) || 1000
  const coarse = matchMedia('(pointer: coarse)').matches
  for (const [x, which, labelKey] of [
    [startX, 'start', t('l3.term.start')],
    [endX, 'end', t('l3.term.end')],
  ] as const) {
    // 隐形加粗命中线：竖线本身 pointer-events:none，拖拽只吃这条 24 宽的命中线
    const hit = document.createElementNS(SVG_NS, 'line')
    hit.setAttribute('class', 'lk-term-hit')
    hit.setAttribute('x1', String(x)); hit.setAttribute('x2', String(x))
    hit.setAttribute('y1', '0'); hit.setAttribute('y2', String(vbH))
    hit.dataset.which = which
    hit.style.strokeWidth = String(screenUnits(coarse ? 44 : 24))
    hit.dataset.errorTarget = `term|${which}`
    termLayer!.appendChild(hit)
    const line = document.createElementNS(SVG_NS, 'line')
    line.setAttribute('class', 'lk-term-line')
    line.setAttribute('x1', String(x)); line.setAttribute('x2', String(x))
    line.setAttribute('y1', '0'); line.setAttribute('y2', String(vbH))
    line.dataset.which = which
    line.style.strokeWidth = String(screenUnits(1.5))
    line.style.opacity = '0.7'
    termLayer!.appendChild(line)
    const lbl = document.createElementNS(SVG_NS, 'text')
    lbl.setAttribute('class', 'lk-term-label')
    lbl.setAttribute('x', String(x)); lbl.setAttribute('y', '40')
    lbl.setAttribute('text-anchor', 'middle')
    lbl.textContent = labelKey
    termLayer!.appendChild(lbl)
  }
  for (const p of store.paths) {
    const mk = (which: AnchorWhich): void => {
      const bad = revealDone && validation.badAnchors.has(`${p.id}|${which}`)
      const ids = anchorIdsOf(p, which)
      const ays = anchorYsOf(p, which)
      ays.forEach((ay, idx) => {
        const id = ids[idx]
        if (!id) return
        const empty = revealDone && validation.emptyAnchorKeys.has(anchorKey(p.id, which, id))
        const selected = selectedAnchor?.pathId === p.id && selectedAnchor.which === which && selectedAnchor.id === id
        const c = document.createElementNS(SVG_NS, 'circle')
        c.setAttribute('class', `lk-anchor${bad || empty ? ' is-bad' : ''}${p.anchorsManual ? ' is-manual' : ''}${selected ? ' is-selected' : ''}`)
        c.setAttribute('cx', String(which === 'start' ? startX : endX))
        c.setAttribute('cy', String(ay))
        c.dataset.pathId = p.id
        c.dataset.which = which
        c.dataset.anchorId = id
        c.dataset.index = String(idx)
        c.dataset.errorTarget = `anchor|${p.id}|${which}|${id}`
        applyAppearance(c, 'anchor')
        if (bad || empty) { c.style.stroke = 'var(--lk-bad)'; c.style.fill = 'var(--lk-bad-soft)' }
        else if (selected) { c.style.stroke = 'var(--lk-ok)'; c.style.fill = 'var(--lk-ok-soft, #dff7e9)' }
        else if (p.anchorsManual) c.style.stroke = p.color
        termLayer!.appendChild(c)
        // 足够大的透明命中圈，视觉圆仍只有约 8px。
        const hit = document.createElementNS(SVG_NS, 'circle')
        hit.setAttribute('class', 'lk-anchor-hit')
        hit.setAttribute('cx', c.getAttribute('cx')!)
        hit.setAttribute('cy', c.getAttribute('cy')!)
        hit.setAttribute('r', String(screenUnits(coarse ? 18 : 14)))
        hit.dataset.pathId = p.id
        hit.dataset.which = which
        hit.dataset.anchorId = id
        hit.dataset.index = String(idx)
        termLayer!.appendChild(hit)
        // 命中圈必须在视觉圆之下：移到刚追加的视觉圆前面。
        termLayer!.insertBefore(hit, c)
      })
    }
    mk('start')
    mk('end')
  }
  paintAnchorPreview()
}

const anchorPreview = document.createElementNS(SVG_NS, 'circle')
anchorPreview.setAttribute('class', 'lk-anchor lk-anchor-preview is-selected')
anchorPreview.style.stroke = 'var(--lk-ok)'
anchorPreview.style.pointerEvents = 'none'
function paintAnchorPreview(): void {
  if (!termLayer) return
  const snap = (epDrag?.moved && epDrag.allowDrag ? epDrag.anchorSnap : null)
    ?? (edgeMidDrag?.moved ? edgeMidDrag.anchorSnap : null)
  if (!snap) {
    anchorPreview.remove()
    return
  }
  if (anchorPreview.parentNode !== termLayer) termLayer.appendChild(anchorPreview)
  anchorPreview.setAttribute('cx', String(snap.x))
  anchorPreview.setAttribute('cy', String(snap.y))
  applyAppearance(anchorPreview, 'anchor', 1.15)
}

function renderEdges(): void {
  edgeLayer!.innerHTML = ''
  // 连线永远只画一条所属路径颜色的细线；倒流/断线的红色提示只落在端点上。
  // 注意：Verovio 给 SVG 注入了 #<id> path{stroke:currentColor}，表现属性会被
  // 覆盖成 currentcolor，必须用内联 style.stroke 才能真正显示路径色。
  // 长按选中端点时，该端点相邻的边（所有路径）变虚线，提示将被共端点重连
  const adjIds = longPressActive && pendingFrom ? adjacentEdgeKeys(pendingFrom) : null
  for (const { path: p, pair } of allPairs()) {
    const a = epById.get(pair[0]), b = epById.get(pair[1])
    if (!a || !b) continue
    const g = document.createElementNS(SVG_NS, 'g')
    g.setAttribute('class', 'lk-edge')
    g.dataset.pathId = p.id
    g.dataset.from = pair[0]
    g.dataset.to = pair[1]
    const isSel = selectedEdge && selectedEdge.pathId === p.id && pairEq(selectedEdge.pair[0], selectedEdge.pair[1], pair[0], pair[1])
    if (isSel) g.classList.add('is-selected')
    if (adjIds && adjIds.has(`${p.id}|${pair[0]}|${pair[1]}`)) g.classList.add('is-selected') // 复用虚线样式
    // 选中报错边：红绿闪烁
    const badKey = `${p.id}|${pair[0]}|${pair[1]}`
    if (isSel && validation.backward.has(badKey)) g.classList.add('is-bad-flash')
    const d = `M ${a.x} ${a.y} L ${b.x} ${b.y}`
    const hit = document.createElementNS(SVG_NS, 'path')
    hit.setAttribute('class', 'lk-edge-hit')
    hit.setAttribute('d', d)
    // Verovio 的 #id path{stroke:currentColor} 会把透明点击带也染成灰带，内联强制透明
    hit.style.stroke = 'transparent'
    hit.style.strokeWidth = String(screenUnits(matchMedia('(pointer: coarse)').matches ? 28 : 16))
    hit.dataset.pathId = p.id
    hit.dataset.from = pair[0]
    hit.dataset.to = pair[1]
    hit.dataset.errorTarget = `edge|${p.id}|${pair[0]}|${pair[1]}`
    const line = document.createElementNS(SVG_NS, 'path')
    line.setAttribute('class', `lk-edge-line${isSel || (isSel && validation.backward.has(badKey)) ? ' is-emphasis' : ''}`)
    line.setAttribute('d', d)
    line.style.stroke = p.color
    applyAppearance(line, 'edge', isSel ? 1.25 : 1)
    g.append(hit, line)
    edgeLayer!.appendChild(g)
  }
  // 头尾接线：只画显式连接。缺连接的头/尾进入漏音模型，不再按最近锚点偷偷补线。
  for (const pth of store.paths) {
    const { heads, tails } = pathHeadsTails(pth)
    const lead = (noteIds: string[], which: AnchorWhich, xLine: number): void => {
      for (const noteId of noteIds) {
        const e = epById.get(noteId)
        const anchorId = linkedAnchorId(pth, which, noteId)
        const ay = anchorId ? anchorYById(pth, which, anchorId) : null
        if (!e || ay === null || !anchorId) continue
        const path = document.createElementNS(SVG_NS, 'path')
        path.setAttribute('class', 'lk-edge-line lk-term-link')
        path.style.stroke = pth.color
        path.dataset.pathId = pth.id
        path.dataset.noteId = noteId
        path.dataset.which = which
        path.dataset.anchorId = anchorId
        path.dataset.errorTarget = `note|${pth.id}|${noteId}`
        path.setAttribute('d', `M ${xLine} ${ay} L ${e.x} ${e.y}`)
        applyAppearance(path, 'edge')
        edgeLayer!.appendChild(path)
      }
    }
    lead(heads, 'start', startX)
    lead(tails, 'end', endX)
  }
  // epDrag / edgeMidDrag 期间临时线由 pointermove 直接控制，这里不动它
  if (!epDrag && !edgeMidDrag) {
    if (pendingFrom && mouseUser) {
      const a = epById.get(pendingFrom)!
      tempLine.setAttribute('d', `M ${a.x} ${a.y} L ${mouseUser.x} ${mouseUser.y}`)
      tempLine.style.stroke = selectedPath()?.color ?? 'var(--lk-ink)'
      tempLine.setAttribute('visibility', 'visible')
    } else {
      tempLine.setAttribute('visibility', 'hidden')
    }
  }
  if (!tempLine.parentNode) edgeLayer!.appendChild(tempLine)
}

/** 端点圆点：位置在铺开后就不再变，每帧只有「状态色」在变。
 *  原来 renderNodes 是 innerHTML='' 再给每个端点建 g + 2 个 circle
 *  （≈14N 次 DOM 操作，96 个端点就 1300+ 次，端点上千时一帧就吃掉了整个刷新预算），
 *  而且每帧重建会让 is-bad-flash 这类 CSS 动画从头重放。
 *  改成：端点集合没变就只比对 class 串，变了才整层重建。 */
interface NodeItem { ep: Endpoint; c: SVGCircleElement; cls: string }
let nodeItems: NodeItem[] = []

/** 端点当前状态对应的 class 串（优先级与原来一致） */
function nodeClassFor(e: Endpoint, selIds: Set<string>, bad: boolean, missing: boolean, visited: boolean): string {
  const sel = selIds.has(e.id) || pendingFrom === e.id
  let cls = 'lk-node'
  if (bad && sel) cls += ' is-bad-flash' // 选中报错端点：红绿闪烁
  else if (bad) cls += ' is-bad'
  else if (missing) cls += ' is-missing'
  else if (epDrag?.snapId === e.id) cls += ' is-snap'
  else if (visited) cls += ' is-visited'
  else if (selIds.has(e.id)) cls += ' is-endpoint-sel'
  else if (pendingFrom === e.id) cls += ' is-pending'
  return cls
}

/** endpoints 已按 time 升序 → 二分出「播放头走过多少个」，
 *  替代每个端点比一次时间（一千个端点的谱每帧省掉一千次比较与字符串拼接） */
function countVisited(tau: number): number {
  const os = store.offStart
  let lo = 0
  let hi = endpoints.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (endpoints[mid]!.time + os <= tau + 1e-6) lo = mid + 1
    else hi = mid
  }
  return lo
}

let lastNodeSig = ''
let lastVisited = -1
/** renderAll 里自增：validation（红点集合）只在那儿重算，签名要能察觉它变了 */
let renderRev = 0

function renderNodes(): void {
  // 端点状态色：问题（孤立/断线/倒流）红；走过/正确绿；选中边端点/待连线=绿；
  // 拖动吸附目标=白底绿描边。连线本身始终是路径色，不参与红/绿。
  const selEpIds = new Set<string>()
  if (selectedEdge) { selEpIds.add(selectedEdge.pair[0]); selEpIds.add(selectedEdge.pair[1]) }
  const dur = totalDur()
  const vis = localTau <= dur + 1e-6 ? countVisited(localTau) : 0
  const sig = `${pendingFrom ?? ''}|${selectedEdge?.pathId ?? ''}|${selectedEdge?.pair[0] ?? ''}|${selectedEdge?.pair[1] ?? ''}|${epDrag?.snapId ?? ''}|${revealDone}|${renderRev}|${store.nodeOpacity}|${store.strokeWidth}|${svgScale}`
  const structural = nodeItems.length !== endpoints.length || nodeItems.some((it, i) => it.ep !== endpoints[i])
  // 播放中的绝大多数帧：绿了多少个没变、选中/吸附/校验也都没动 → 整轮直接跳过
  if (!structural && sig === lastNodeSig && vis === lastVisited) return
  if (structural) {
    nodeLayer!.innerHTML = ''
    nodeItems = []
    for (const e of endpoints) {
      const g = document.createElementNS(SVG_NS, 'g')
      g.setAttribute('class', 'lk-node-g')
      g.dataset.ep = e.id
      const hit = document.createElementNS(SVG_NS, 'circle')
      hit.setAttribute('class', 'lk-node-hit')
      hit.setAttribute('cx', String(e.x)); hit.setAttribute('cy', String(e.y))
      hit.setAttribute('r', String(screenUnits(matchMedia('(pointer: coarse)').matches ? 17 : 11)))
      const c = document.createElementNS(SVG_NS, 'circle')
      c.setAttribute('cx', String(e.x)); c.setAttribute('cy', String(e.y))
      applyAppearance(c, 'node')
      g.append(hit, c)
      nodeLayer!.appendChild(g)
      nodeItems.push({ ep: e, c, cls: '' })
    }
  }
  for (let i = 0; i < nodeItems.length; i++) {
    const it = nodeItems[i]!
    // 流式铺开未完成时不标红（未来小节的端点尚未出现，避免一路红闪）
    const bad = revealDone && (validation.badNodes.has(it.ep.id) || validation.orphans.has(it.ep.id))
    const missing = revealDone && (validation.missingHeadIds.has(it.ep.id) || validation.missingTailIds.has(it.ep.id))
    const cls = nodeClassFor(it.ep, selEpIds, bad, missing, i < vis)
    if (cls !== it.cls) {
      it.c.setAttribute('class', cls)
      it.cls = cls
    }
    // 外观滑块/缩放后即使 class 没变，也要更新内联几何与透明度。
    applyAppearance(it.c, 'node')
  }
  lastNodeSig = sig
  lastVisited = vis
}

// ── AI 连线数据：导出完整上下文 / 接收整份 Markdown 或 JSON ──────────
function downloadTextFile(name: string, text: string, type = 'text/markdown;charset=utf-8'): void {
  const blob = new Blob([text], { type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.style.display = 'none'
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

function exportLinkAiMarkdown(): void {
  const xml = sessionStorage.getItem('lumiscore.xml') ?? ''
  const data: LinkAiData = {
    format: LINK_AI_FORMAT,
    version: LINK_AI_VERSION,
    score: {
      name: sessionStorage.getItem('lumiscore.name') ?? 'score',
      fingerprint: scoreFingerprint(xml),
      noteCount: heads.filter((h) => !!h.noteId).length,
    },
    rules: {
      edge: '[fromNoteId,toNoteId]，方向必须沿时间向前；不得自环或引用不存在的 ID',
      paths: 'auto 为算法边，manual 为用户/AI 明确指定的边；导入时二者都作为显式结果保存',
      scope: 'AI 只需修改 paths；不要改 score/heads。未列出的路径在 replace 模式下会被删除',
      anchors: '通常不用提供；省略时保留现有首尾锚点并按新边重算自动侧',
    },
    heads: heads.map((h, index) => {
      const e = h.noteId ? epById.get(h.noteId) : undefined
      return {
        id: h.noteId,
        index,
        part: h.part,
        measure: h.measure,
        staff: h.staff,
        voice: h.voice,
        onset: h.onset,
        duration: h.dur,
        midi: h.midi,
        trackKey: trackKeyOf(h),
        time: e?.time ?? headTime.get(h.noteId) ?? null,
        x: e?.x ?? null,
        y: e?.y ?? null,
        endpoint: isLinkableHead(h),
        chord: h.chord,
        chordRootId: h.chordRootId,
        grace: h.grace,
        graceRole: h.graceRole,
        graceMainId: h.graceMainId,
        graceOrder: h.graceOrder,
        graceGroup: h.graceGroup,
      }
    }),
    paths: store.paths.map((p) => ({
      id: p.id,
      ...(p.name ? { name: p.name } : {}),
      trackKey: p.trackKey,
      color: p.color,
      auto: p.auto.map((pair) => [...pair] as [string, string]),
      manual: p.manual.map((pair) => [...pair] as [string, string]),
      anchors: {
        start: (p.ayStart ?? []).map((y, i) => ({ id: p.anchorIdsStart?.[i] ?? `s${i}`, y })),
        end: (p.ayEnd ?? []).map((y, i) => ({ id: p.anchorIdsEnd?.[i] ?? `e${i}`, y })),
      },
    })),
  }
  downloadTextFile(`${(sessionStorage.getItem('lumiscore.name') || 'score').replace(/[\\/:*?"<>|]+/g, '_')}-links-ai.md`, linkAiMarkdown(data, xml))
  hintEl.textContent = t('l3.ai.exported', { n: data.heads.length })
}

function aiPathToStore(p: LinkAiPath, previous: PathData | undefined, index: number): PathData {
  const baseId = /^p\d+$/.test(p.id) ? p.id : `ai-${p.id.replace(/[^\w-]/g, '_')}`
  let id = baseId
  let suffix = index
  while (store.paths.some((x) => x.id === id && x !== previous)) {
    id = `${baseId}-${++suffix}`
  }
  const color = p.color ?? previous?.color ?? themePathPalette(store.paths.length + 1)[store.paths.length]!
  const next: PathData = {
    id,
    color,
    trackKey: p.trackKey || previous?.trackKey || `manual:${id}`,
    auto: p.auto,
    manual: p.manual,
    ayStart: previous ? [...previous.ayStart] : [],
    ayEnd: previous ? [...previous.ayEnd] : [],
    anchorIdsStart: previous ? [...(previous.anchorIdsStart ?? [])] : [],
    anchorIdsEnd: previous ? [...(previous.anchorIdsEnd ?? [])] : [],
    startLinks: previous ? { ...previous.startLinks } : {},
    endLinks: previous ? { ...previous.endLinks } : {},
    missingDismissed: previous ? [...(previous.missingDismissed ?? [])] : [],
    anchorMode: previous?.anchorMode ?? 'focus',
    anchorModeStart: previous?.anchorModeStart ?? 'focus',
    anchorModeEnd: previous?.anchorModeEnd ?? 'focus',
    anchorsManual: previous?.anchorsManual ?? false,
    anchorsManualStart: previous?.anchorsManualStart ?? false,
    anchorsManualEnd: previous?.anchorsManualEnd ?? false,
    linksMigrated: true,
    // AI 返回的 auto/manual 是用户已确认的完整结果，不能再执行旧档补边。
    graceEdgesMigrated: true,
  }
  if (p.name !== undefined) next.name = p.name
  if (p.anchors?.start) {
    next.ayStart = p.anchors.start.map((a) => a.y)
    next.anchorIdsStart = p.anchors.start.map((a) => a.id)
    next.startLinks = {}
    next.anchorsManualStart = true
    next.anchorsManual = true
  }
  if (p.anchors?.end) {
    next.ayEnd = p.anchors.end.map((a) => a.y)
    next.anchorIdsEnd = p.anchors.end.map((a) => a.id)
    next.endLinks = {}
    next.anchorsManualEnd = true
    next.anchorsManual = true
  }
  normalizePathAnchors(next)
  return next
}

async function receiveLinkAiText(text: string): Promise<void> {
  let parsed: ReturnType<typeof parseLinkAiText>
  try {
    parsed = parseLinkAiText(text)
  } catch (err) {
    await confirmDialog({
      title: t('l3.ai.invalidTitle'),
      message: t('l3.ai.parseError', { err: (err as Error).message.slice(0, 240) }),
      confirmText: t('common.close'),
      cancelText: t('l3.ai.retry'),
    })
    return
  }
  const xml = sessionStorage.getItem('lumiscore.xml') ?? ''
  const connectableHeads = heads.filter(isLinkableHead)
  const noteIds = new Set(connectableHeads.map((h) => h.noteId))
  const positions = new Map(connectableHeads.map((h) => [h.noteId, {
    noteId: h.noteId,
    part: h.part,
    measure: h.measure,
    staff: h.staff,
    voice: h.voice,
    onset: h.onset,
    chord: h.chord,
    chordRootId: h.chordRootId,
    grace: h.grace,
    graceRole: h.graceRole,
    graceMainId: h.graceMainId,
    graceOrder: h.graceOrder,
    graceGroup: h.graceGroup,
    endpoint: true,
  }]))
  const result = validateLinkAiPatch(parsed.data, {
    noteIds,
    positions,
    fingerprint: scoreFingerprint(xml),
    currentPathIds: new Set(store.paths.map((p) => p.id)),
  })
  if (result.errors.length) {
    await confirmDialog({
      title: t('l3.ai.invalidTitle'),
      message: result.errors.slice(0, 5).join('\n'),
      confirmText: t('common.close'),
      cancelText: t('l3.ai.retry'),
      danger: true,
    })
    return
  }
  const mode = parsed.data.mode === 'merge' ? 'merge' : 'replace'
  const ok = await confirmDialog({
    title: t('l3.ai.confirmTitle'),
    message: t('l3.ai.confirmMessage', {
      mode: mode === 'replace' ? t('l3.ai.replace') : t('l3.ai.merge'),
      paths: result.paths.length,
      edges: result.paths.reduce((n, p) => n + p.auto.length + p.manual.length, 0),
      warnings: result.warnings.length ? `\n${result.warnings.slice(0, 3).join('\n')}` : '',
    }),
    confirmText: t('l3.ai.confirmApply'),
    cancelText: t('confirm.cancel'),
    danger: mode === 'replace',
  })
  if (!ok) return

  const previousById = new Map(store.paths.map((p) => [p.id, p]))
  if (mode === 'replace') {
    store.paths = result.paths.map((p, i) => aiPathToStore(p, previousById.get(p.id), i))
  } else {
    const next = store.paths.slice()
    for (const [i, p] of result.paths.entries()) {
      const idx = next.findIndex((x) => x.id === p.id)
      const converted = aiPathToStore(p, previousById.get(p.id), i)
      if (idx >= 0) next[idx] = converted
      else next.push(converted)
    }
    store.paths = next
  }
  if (parsed.data.policy) {
    const policy = parsed.data.policy as { scope: AutoPolicy['scope']; succ: AutoPolicy['succ'] }
    store.policy = { scope: policy.scope, succ: policy.succ }
    saveAutoPolicy(sessionStorage.getItem('lumiscore.name') ?? 'untitled', store.policy)
  }
  if (result.removed.length) store.removed = result.removed
  else if (mode === 'replace') store.removed = []
  anchorIdsInUse.clear()
  for (const p of store.paths) {
    for (const id of [...(p.anchorIdsStart ?? []), ...(p.anchorIdsEnd ?? [])]) anchorIdsInUse.add(id)
  }
  recomputeAutoAnchors()
  if (!store.paths.some((p) => p.id === store.selected)) store.selected = store.paths[0]?.id ?? ''
  dirty = true
  persist()
  invalidateEdgeCache()
  renderAll()
  hintEl.textContent = t('l3.ai.applied', { n: store.paths.length })
}

function installAiDropZone(): void {
  document.body.dataset.aiDropHint = t('l3.ai.drop')
  let depth = 0
  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return
    depth++
    document.body.classList.add('l3-ai-dragging')
  })
  window.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  })
  window.addEventListener('dragleave', () => {
    depth = Math.max(0, depth - 1)
    if (!depth) document.body.classList.remove('l3-ai-dragging')
  })
  window.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files?.length) return
    e.preventDefault()
    depth = 0
    document.body.classList.remove('l3-ai-dragging')
    const file = e.dataTransfer.files[0]!
    // 用户/AI 可能把返回内容保存成任意扩展名：统一按文本尝试，解析失败再报数据错误。
    void file.text().then(receiveLinkAiText).catch((err) => {
      void confirmDialog({
        title: t('l3.ai.invalidTitle'),
        message: String(err),
        confirmText: t('common.close'),
        cancelText: t('confirm.cancel'),
      })
    })
  })
}

// ── 路径选择悬浮窗 ────────────────────────────────────────────
let pathPanel: HTMLElement
// 正在改名的格子。renderPathWindow 每次 renderAll 都整块 innerHTML='' 重建，
// 而「移除正在聚焦的元素」不会触发 blur —— 用户刚敲进去的名字会连同节点一起被丢掉。
// 所以面板重建前先替这一格收尾。
let renameState: { input: HTMLInputElement; apply: () => void } | null = null
function settleRename(): void {
  const st = renameState
  if (!st) return
  renameState = null
  st.apply() // 只落数据不重绘：调用方本来就在重绘
}
let pathColorPickerClose: (() => void) | null = null
let pathColorPickerPathId: string | null = null
/** 单击会重建路径行，双击判定必须按 pathId 保存在 DOM 之外 */
const pathSwClickAt = new Map<string, number>()

/** 路径色弹窗：复用第五页取色器，选色过程中即时生效，不需要再点确认。 */
function openPathColorPicker(p: PathData, sw: HTMLElement): void {
  if (pathColorPickerPathId === p.id) return
  pathColorPickerClose?.()
  pathColorPickerPathId = p.id
  const surface = createUiSurface('l3-path-color')
  surface.className = 'sh-modal l3-color-modal'
  surface.setAttribute('role', 'dialog')
  surface.setAttribute('aria-modal', 'true')
  surface.setAttribute('aria-label', t('l3.changeColor'))
  const card = document.createElement('div')
  card.className = 'sh-modal__card l3-color-card'
  const head = document.createElement('div')
  head.className = 'sh-modal__head'
  const title = document.createElement('h2')
  title.textContent = pathDisplayName(p)
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'sh-icon-btn'
  closeBtn.textContent = '×'
  closeBtn.setAttribute('aria-label', t('common.close'))
  head.append(title, closeBtn)
  const body = document.createElement('div')
  body.className = 'sh-modal__body'

  let raf = 0
  let changed = false
  const flush = (): void => {
    if (raf) { cancelAnimationFrame(raf); raf = 0 }
    if (!changed) return
    changed = false
    sw.style.background = p.color
    const row = Array.from(pathPanel.querySelectorAll<HTMLElement>('.lk-pathrow'))
      .find((r) => r.dataset.pathId === p.id)
    const currentSw = row?.querySelector<HTMLElement>('.lk-sw')
    if (currentSw) currentSw.style.background = p.color
    renderEdges()
    renderTerms()
    persist()
  }
  const picker = createColorPicker({
    value: parseHex(p.color) ?? 0x888888,
    showOk: false,
    onCommit: (v) => {
      p.color = hexString(v)
      changed = true
      // 拖动时合并到帧末重绘，避免每个 pointermove 都重建全部连线和持久化大 JSON。
      if (!raf) raf = requestAnimationFrame(flush)
    },
  })
  body.append(picker.el)
  card.append(head, body)
  surface.append(card)
  document.body.append(surface)
  bringToFront(surface)
  showUiSurface(surface)

  const close = (): void => {
    flush()
    hideUiSurface(surface)
    surface.remove()
    pathColorPickerClose = null
    pathColorPickerPathId = null
  }
  pathColorPickerClose = close
  closeBtn.addEventListener('click', close)
  surface.addEventListener('click', (e) => { if (e.target === surface) close() })
  surface.addEventListener('cancel', (e) => { e.preventDefault(); close() })
  surface.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close() } })
}

function renderPathWindow(): void {
  if (!pathPanel) return
  settleRename()
  pathPanel.innerHTML = ''
  const head = document.createElement('div')
  head.className = 'lk-paths__head'
  head.textContent = t('l3.paths')
  const add = document.createElement('button')
  add.type = 'button'
  add.className = 'lk-paths__add'
  add.textContent = '+'
  add.title = t('l3.addPath')
  add.setAttribute('aria-label', t('l3.addPath'))
  add.addEventListener('click', () => addPath())
  head.append(add)
  pathPanel.append(head)
  if (!store.paths.length) {
    const empty = document.createElement('div')
    empty.className = 'lk-paths__empty'
    empty.textContent = t('l3.noPath')
    pathPanel.append(empty)
    return
  }
  const keysId = 'lk-path-keys'
  const keys = document.createElement('span')
  keys.className = 'sh-sr-only'
  keys.id = keysId
  keys.textContent = t('l3.pathKeys')
  const list = document.createElement('div')
  list.className = 'lk-paths__list'
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', t('l3.pathList'))
  list.setAttribute('aria-describedby', keysId)
  pathPanel.append(keys, list)

  // renderAll 会清空重建整个面板，焦点会掉回 body；操作前在面板里就把焦点还回去
  const focusRow = (id: string): void => {
    const el = Array.from(pathPanel?.querySelectorAll<HTMLElement>('.lk-pathrow') ?? []).find(
      (r) => r.dataset.pathId === id,
    )
    el?.focus()
  }
  const select = (id: string): void => {
    const keepFocus = !!pathPanel?.contains(document.activeElement)
    store.selected = id
    selectedEdge = null
    selectedAnchor = null
    pendingFrom = null
    renderAll()
    if (keepFocus) focusRow(id)
  }

  for (const p of store.paths) {
    const active = p.id === store.selected
    const row = document.createElement('div')
    row.className = `lk-pathrow${active ? ' is-active' : ''}`
    row.dataset.pathId = p.id
    row.setAttribute('role', 'option')
    row.setAttribute('aria-selected', active ? 'true' : 'false')
    row.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown F2 Delete C')
    row.tabIndex = active ? 0 : -1

    const openPicker = (): void => {
      openPathColorPicker(p, sw)
    }
    const sw = document.createElement('button')
    sw.type = 'button'
    sw.className = 'lk-sw'
    sw.style.background = p.color
    sw.title = t('l3.dblClickColor')
    sw.setAttribute('aria-label', t('l3.changeColor'))
    sw.tabIndex = -1 // 键盘走所在行的 C 键，不让 Tab 在每行里停三次
    sw.addEventListener('click', (ev) => {
      ev.stopPropagation()
      const now = performance.now()
      const last = pathSwClickAt.get(p.id) ?? 0
      // select() 会重建路径行，原生 dblclick 的目标可能已被替换；自己识别双击。
      if (now - last < 450) {
        pathSwClickAt.delete(p.id)
        openPicker()
        return
      }
      pathSwClickAt.set(p.id, now)
      select(p.id)
    })
    sw.addEventListener('dblclick', (ev) => { ev.preventDefault(); ev.stopPropagation(); openPicker() })
    sw.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return
      ev.preventDefault()
      ev.stopPropagation()
      openPicker()
    })

    const startRename = (): void => {
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'lk-pathrow__edit'
      input.value = pathDisplayName(p)
      input.maxLength = 40
      input.setAttribute('aria-label', t('l3.renamePath'))
      name.replaceWith(input)
      input.focus()
      input.select()
      const apply = (): void => {
        const next = uniquePathName(input.value, p.id)
        if (next) p.name = next
        else delete p.name
      }
      renameState = { input, apply }
      const commit = (): void => {
        if (renameState?.input !== input) return // 面板重建时已收尾过
        renameState = null
        apply()
        renderAll()
        focusRow(p.id)
      }
      input.addEventListener('blur', commit)
      input.addEventListener('keydown', (e) => {
        e.stopPropagation() // 改名期间 F2/Delete/方向键归输入框，别触发行的快捷键
        if (e.key === 'Enter') { e.preventDefault(); input.blur() }
        else if (e.key === 'Escape') { input.value = pathDisplayName(p); input.blur() }
      })
    }
    const name = document.createElement('span')
    name.className = 'lk-pathrow__name'
    name.textContent = pathDisplayName(p)
    name.title = t('l3.dblClickRename')
    name.addEventListener('dblclick', (ev) => { ev.stopPropagation(); startRename() })

    const askDelete = (): void => {
      void confirmDialog({
        message: t('l3.delPathConfirm', { name: pathDisplayName(p) }),
        confirmText: t('confirm.delete'),
        danger: true,
      }).then((ok) => { if (ok) removePath(p.id) })
    }
    const del = document.createElement('button')
    del.type = 'button'
    del.className = 'lk-pathrow__del'
    del.textContent = '×'
    del.title = t('l3.delPath')
    del.setAttribute('aria-label', t('l3.delPath'))
    del.tabIndex = -1 // 键盘走所在行的 Delete 键
    del.addEventListener('click', (ev) => { ev.stopPropagation(); askDelete() })

    row.append(sw, name, del)
    row.addEventListener('click', () => select(p.id))
    row.addEventListener('keydown', (ev) => {
      const k = ev.key
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Home' || k === 'End') {
        ev.preventDefault()
        ev.stopPropagation()
        const rows = Array.from(list.querySelectorAll<HTMLElement>('.lk-pathrow'))
        const i = rows.indexOf(row)
        const j =
          k === 'Home' ? 0
          : k === 'End' ? rows.length - 1
          : k === 'ArrowDown' ? Math.min(rows.length - 1, i + 1)
          : Math.max(0, i - 1)
        const nid = rows[j]?.dataset.pathId
        if (nid) { select(nid); focusRow(nid) }
        return
      }
      if (k === 'Enter' || k === ' ') {
        ev.preventDefault()
        ev.stopPropagation()
        select(p.id)
        focusRow(p.id)
        return
      }
      if (k === 'F2') { ev.preventDefault(); ev.stopPropagation(); startRename(); return }
      // 不 stopPropagation 的话，文档级监听会顺手把画布上选中的边一起删掉
      if (k === 'Delete' || k === 'Backspace') { ev.preventDefault(); ev.stopPropagation(); askDelete(); return }
      if (k === 'c' || k === 'C') { ev.preventDefault(); ev.stopPropagation(); openPicker() }
    })
    list.append(row)
  }
}
function addPath(): void {
  const p: PathData = {
    id: `p${++pathSeq}`,
    color: themePathPalette(store.paths.length + 1)[store.paths.length]!,
    trackKey: `manual:${pathSeq}`,
    auto: [], manual: [], ayStart: [], ayEnd: [],
    anchorIdsStart: [], anchorIdsEnd: [], startLinks: {}, endLinks: {},
    missingDismissed: [], anchorMode: 'focus',
    anchorModeStart: 'focus', anchorModeEnd: 'focus',
    anchorsManual: true, anchorsManualStart: true, anchorsManualEnd: true,
    linksMigrated: true, graceEdgesMigrated: true,
  }
  store.paths.push(p)
  store.selected = p.id
  renderAll()
}
function removePath(id: string): void {
  store.paths = store.paths.filter((p) => p.id !== id)
  if (store.selected === id) store.selected = store.paths[0]?.id ?? ''
  if (selectedAnchor?.pathId === id) selectedAnchor = null
  if (selectedEdge?.pathId === id) selectedEdge = null
  renderAll()
}

// ── 交互：端点连线 / 选边删除 / 锚点拖动 ─────────────────────────
function clientToUser(clientX: number, clientY: number): { x: number; y: number } {
  const r = svg!.getBoundingClientRect()
  const vbW = Number(svg!.dataset.vbW) || r.width
  const px = r.width / vbW
  return { x: (clientX - r.left) / px, y: (clientY - r.top) / px }
}

// ── 视图缩放（滚轮 / 双指捏合；等比，排版在第 2 步已锁定） ──────────
let svgScale = 1
function applyScale(): void {
  if (!svg) return
  if (vbW) svg.style.width = `${vbW * svgScale}px`
  if (vbH) svg.style.height = `${vbH * svgScale}px`
  applySvgScreenMetrics()
}
function zoomAt(clientX: number, clientY: number, factor: number): void {
  if (!svg) return
  const ns = Math.min(3, Math.max(0.3, svgScale * factor))
  if (Math.abs(ns - svgScale) < 0.001) return
  const sr = scoreEl.getBoundingClientRect()
  const ax = scoreEl.scrollLeft + (clientX - sr.left)
  const ay = scoreEl.scrollTop + (clientY - sr.top)
  svgScale = ns
  applyScale()
  scoreEl.scrollLeft = ax * factor - (clientX - sr.left)
  scoreEl.scrollTop = ay * factor - (clientY - sr.top)
}
scoreEl.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault()
    zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015))
  },
  { passive: false },
)
const pinchPointers = new Map<number, { x: number; y: number }>()
let pinchDist = 0
let pinchMid = { x: 0, y: 0 }
scoreEl.addEventListener('pointerdown', (e) => {
  // 只登记触摸/笔：鼠标只有一个 pointerId，登记进来只会积累幽灵条目，
  // 残留一条就会让之后每次单指落下都被当成「第二指捏合」而撤掉拖拽
  if (e.pointerType === 'mouse') return
  pinchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (pinchPointers.size === 2) {
    abortEdgeDrags()
    const pts = [...pinchPointers.values()]
    pinchDist = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y)
    pinchMid = { x: (pts[0]!.x + pts[1]!.x) / 2, y: (pts[0]!.y + pts[1]!.y) / 2 }
  }
})
scoreEl.addEventListener(
  'pointermove',
  (e) => {
    if (!pinchPointers.has(e.pointerId)) return
    pinchPointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (pinchPointers.size === 2) {
      const pts = [...pinchPointers.values()]
      const d = Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y)
      if (pinchDist > 0) {
        e.preventDefault()
        zoomAt(pinchMid.x, pinchMid.y, d / pinchDist)
      }
      pinchDist = d
      pinchMid = { x: (pts[0]!.x + pts[1]!.x) / 2, y: (pts[0]!.y + pts[1]!.y) / 2 }
    }
  },
  { passive: false },
)
const endPinch = (e: PointerEvent): void => {
  pinchPointers.delete(e.pointerId)
  if (pinchPointers.size < 2) pinchDist = 0
}
// 挂 window：手指滑出谱面再抬起时 scoreEl 收不到事件，会留下幽灵指针
window.addEventListener('pointerup', endPinch)
window.addEventListener('pointercancel', endPinch)

// 滚动接近已铺小节前沿时提前补挂
scoreEl.addEventListener(
  'scroll',
  () => {
    if (!measureQueue.length || !svg) return
    // 播放跟随自己推的那一滚不算「用户滚到前沿了」，别反过来再铺一轮
    if (
      Math.abs(scoreEl.scrollLeft - progScrollX) < 2 &&
      Math.abs(scoreEl.scrollTop - progScrollY) < 2
    )
      return
    const r = svg.getBoundingClientRect()
    const px = r.width / vbW
    const targetUserX = (scoreEl.scrollLeft + scoreEl.clientWidth * 1.5) / px
    ensureRevealToUserX(targetUserX)
  },
  { passive: true },
)

function onSvgClick(ev: MouseEvent): void {
  if (performance.now() < suppressAnchorClickUntil) {
    suppressAnchorClickUntil = 0
    return
  }
  // 锚点的选择已在 pointerdown 完成；click 一律不再走空白取消（无论事件目标是
  // 视觉圆、透明命中圈还是刚重绘的竖线层）。
  if (selectedAnchor) {
    const clickedAnchor = (ev.target as Element).closest?.('.lk-anchor, .lk-anchor-hit')
    if (clickedAnchor || termLayer?.contains(ev.target as Node)) return
  }
  // 端点交互（单击选中/拖动连线）统一在 pointerup 里处理，这里只处理「点边选中」和「点空白取消」
  const edgeHit = (ev.target as Element).closest?.('.lk-edge-hit') as SVGPathElement | null
  if (edgeHit) {
    const pathId = edgeHit.dataset.pathId!
    const pair: Pair = [edgeHit.dataset.from!, edgeHit.dataset.to!]
    selectedEdge = { pathId, pair }
    selectedAnchor = null
    pendingFrom = null
    longPressActive = false
    renderAll()
    return
  }
  const anchorEl = (ev.target as Element).closest?.('.lk-anchor, .lk-anchor-hit') as SVGCircleElement | null
  if (anchorEl?.dataset.anchorId) {
    selectedAnchor = {
      pathId: anchorEl.dataset.pathId!,
      which: anchorEl.dataset.which === 'end' ? 'end' : 'start',
      id: anchorEl.dataset.anchorId,
    }
    selectedEdge = null
    pendingFrom = null
    renderAll()
    return
  }
  if ((ev.target as Element).closest?.('[data-ep]')) return
  // 竖线（含刚拖完的那一下）不当成「点空白」，否则选中的边/锚点会被顺手取消
  if ((ev.target as Element).closest?.('.lk-term-hit')) return
  // 空白处：取消选中边/锚点 + 取消待连线起点 + 退出长按
  pendingFrom = null
  selectedEdge = null
  selectedAnchor = null
  longPressActive = false
  renderAll()
}

// Delete 删除选中边（只删人工边或记录自动边抑制）
document.addEventListener('keydown', (e) => {
  const tgt = e.target as HTMLElement | null
  // 路径改名那条 inline input 也是 INPUT；再加上 TEXTAREA / 富文本，
  // 否则在里面按 Delete 会把选中的边一起删掉
  const typing =
    tgt?.tagName === 'INPUT' ||
    tgt?.tagName === 'TEXTAREA' ||
    tgt?.tagName === 'SELECT' ||
    !!tgt?.isContentEditable ||
    // 策略面板等自绘下拉是 <button>，展开时 Esc/Backspace 归它，不该顺手删边
    isSelectUI(e.target)
  if (typing || document.querySelector('.sh-modal:not([hidden])')) return
  if ((e.key === 'Delete' || e.key === 'Backspace') && selectedAnchor) {
    const p = store.paths.find((x) => x.id === selectedAnchor!.pathId)
    if (p) removeAnchor(p, selectedAnchor.which, selectedAnchor.id)
    selectedAnchor = null
    renderAll()
    return
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && selectedEdge) {
    deleteEdge(selectedEdge.pathId, selectedEdge.pair)
    selectedEdge = null
    renderAll()
    return
  }
  if (e.key === 'Escape') {
    pendingFrom = null; selectedEdge = null; selectedAnchor = null
    longPressActive = false
    hideErrorTip()
    renderAll()
  }
})

// 鼠标移动：临时连线跟随 + 锚点拖动 + 端点拖动吸附 + 线段中间加点预览
let anchorDrag: { pathId: string; which: AnchorWhich; id: string } | null = null
// 起/终点竖线水平拖拽：落账的是「离符头的距离」（store.termStartGap/termEndGap），
// 第五页按同一份数据放起点/终点线 → 这里拖一次，两页的竖线一起动。
let termDrag: { which: 'start' | 'end' } | null = null
window.addEventListener('pointermove', (e) => {
  // 拖拽只认发起它的那根手指；但手指可能凭空消失（移出窗口/系统打断）而收不到
  // up/cancel，所以四类拖拽状态全空时把登记也一并清掉，免得卡住之后的鼠标悬停预览
  if (!epDrag && !anchorDrag && !edgeMidDrag && !termDrag) dragPointerId = null
  else if (dragPointerId !== null && e.pointerId !== dragPointerId) return
  if (termDrag) {
    const u = clientToUser(e.clientX, e.clientY)
    const gap = clamp(
      termDrag.which === 'start' ? notesLo - u.x : u.x - notesHi,
      TERM_GAP_MIN,
      TERM_GAP_MAX,
    )
    if (termDrag.which === 'start') {
      store.termStartGap = gap
      startX = notesLo - gap
    } else {
      store.termEndGap = gap
      endX = notesHi + gap
    }
    renderTerms()
    renderEdges() // 头/尾接线段从竖线出发（d 里带 startX/endX）
    return
  }
  if (anchorDrag) {
    const u = clientToUser(e.clientX, e.clientY)
    const p = store.paths.find((x) => x.id === anchorDrag!.pathId)
    if (p) {
      const i = anchorIdsOf(p, anchorDrag.which).indexOf(anchorDrag.id)
      const arr = anchorYsOf(p, anchorDrag.which)
      if (i >= 0 && i < arr.length) arr[i] = u.y
      markAnchorsManual(p, anchorDrag.which)
      selectedAnchor = { pathId: p.id, which: anchorDrag.which, id: anchorDrag.id }
      renderTerms()
      renderEdges()
    }
    return
  }
  if (epDrag) {
    mouseUser = clientToUser(e.clientX, e.clientY)
    if (!epDrag.moved) {
      const d = Math.hypot(e.clientX - epDrag.startX, e.clientY - epDrag.startY)
      if (d > (epDrag.touch ? EP_TAP_SLOP : EP_DRAG_THRESHOLD)) {
        epDrag.moved = true
        clearLongPress() // 一旦移动就取消长按计时
      }
    }
    if (epDrag.moved && epDrag.allowDrag) {
      const dragPathId = epDrag.edgePathId ?? selectedPath()?.id
      epDrag.anchorSnap = dragPathId ? findAnchorSnap(mouseUser.x, mouseUser.y, dragPathId) : null
      paintAnchorPreview()
      const canNoteDrag = epDrag.reconnect || pendingFrom === epDrag.id
      const snap = !epDrag.anchorSnap && canNoteDrag ? findSnapTarget(mouseUser.x, mouseUser.y, epDrag.id) : null
      epDrag.snapId = snap?.id ?? null
      if (longPressActive) {
        // 共端点重连：预览所有相邻边的对端 → 吸附点
        renderAdjacentReconnectPreview(epDrag.id, epDrag.snapId ?? mouseUser)
      } else {
        // 单条边重连 / 新建连线
        const otherEp = epDrag.reconnect && epDrag.edgePair
          ? epById.get(otherEndpointOf(epDrag.edgePair, epDrag.id) ?? '')
          : null
        const from = epDrag.reconnect
          ? (epDrag.anchorSnap ?? (epDrag.snapId ? epById.get(epDrag.snapId) : mouseUser))
          : epById.get(epDrag.id)!
        const to = epDrag.reconnect
          ? otherEp
          : (epDrag.anchorSnap ?? (epDrag.snapId ? epById.get(epDrag.snapId) : mouseUser))
        const fx = typeof from === 'object' && from ? from.x : mouseUser.x
        const fy = typeof from === 'object' && from ? from.y : mouseUser.y
        const tx = to && 'x' in to ? to.x : mouseUser.x
        const ty = to && 'y' in to ? to.y : mouseUser.y
        tempLine.setAttribute('d', otherEp || !epDrag.reconnect
          ? `M ${fx} ${fy} L ${tx} ${ty}`
          : `M ${fx} ${fy} L ${mouseUser.x} ${mouseUser.y}`)
        tempLine.style.stroke = epDrag.reconnect ? pathColor(epDrag.edgePathId!) : (selectedPath()?.color ?? 'var(--lk-ink)')
        tempLine.setAttribute('visibility', 'visible')
      }
    }
    // 拖动过程中边本身没变（预览画在 tempLine 上，落点要到 pointerup 才提交），
    // 这里整层重建 94 条边纯属白费——只刷端点状态（renderNodes 现在是 class 比对，很便宜）
    renderNodes()
    return
  }
  if (edgeMidDrag) {
    mouseUser = clientToUser(e.clientX, e.clientY)
    if (!edgeMidDrag.moved) {
      const d = Math.hypot(e.clientX - edgeMidDrag.startX, e.clientY - edgeMidDrag.startY)
      if (d > EP_DRAG_THRESHOLD) edgeMidDrag.moved = true
    }
    if (edgeMidDrag.moved) {
      edgeMidDrag.anchorSnap = findAnchorSnap(mouseUser.x, mouseUser.y, edgeMidDrag.pathId)
      paintAnchorPreview()
      const snap = edgeMidDrag.anchorSnap ? null : findSnapTarget(mouseUser.x, mouseUser.y, '')
      edgeMidDrag.snapId = snap?.id ?? null
      // 预览：A → 吸附点 → B（两段虚线）；靠哪条竖线就预演哪一端改接锚点。
      const A = epById.get(edgeMidDrag.pair[0])!
      const B = epById.get(edgeMidDrag.pair[1])!
      const mid = edgeMidDrag.snapId ? epById.get(edgeMidDrag.snapId)! : mouseUser
      tempLine.setAttribute('d', edgeMidDrag.anchorSnap
        ? `M ${A.x} ${A.y} L ${mid.x} ${mid.y} M ${B.x} ${B.y} L ${mid.x} ${mid.y}`
        : `M ${A.x} ${A.y} L ${mid.x} ${mid.y} L ${B.x} ${B.y}`)
      tempLine.style.stroke = pathColor(edgeMidDrag.pathId)
      tempLine.setAttribute('visibility', 'visible')
    }
    renderNodes() // 同上：边没变，只刷端点（吸附高亮）
    return
  }
  if (pendingFrom) {
    mouseUser = clientToUser(e.clientX, e.clientY)
    renderNodes() // 待连线状态下只有「选中/吸附」这一层要刷，别再整层重画边
  }
})
window.addEventListener('pointerup', (e) => {
  if (dragPointerId !== null && e.pointerId !== dragPointerId) return
  dragPointerId = null
  if (termDrag) { termDrag = null; renderAll(true); return }
  if (anchorDrag) { anchorDrag = null; renderAll(); return }
  clearLongPress()
  anchorPreview.remove()
  if (edgeMidDrag) {
    const d = edgeMidDrag
    edgeMidDrag = null
    if (d.moved && d.anchorSnap) {
      const ea = epById.get(d.pair[0]), eb = epById.get(d.pair[1])
      let noteId: string | null = null
      if (ea && eb && Math.abs(ea.time - eb.time) > 1e-6) {
        // 起点线接较早的 A，终点线接较晚的 B；同刻/无法判断则不破坏原边。
        if (d.anchorSnap.which === 'start' && ea.time < eb.time) noteId = d.pair[0]
        if (d.anchorSnap.which === 'end' && eb.time > ea.time) noteId = d.pair[1]
      }
      if (noteId) {
        // A-B 原边保留，同时把时间上靠近该侧的一端接到新锚点；
        // 该端其他同方向边被抑制/删除，反方向边不受影响。
        attachNoteToAnchor(d.anchorSnap, noteId, d.pair)
      } else {
        hintEl.textContent = t('l3.anchor.ambiguous')
      }
      selectedEdge = null
    } else if (d.moved && d.snapId) {
      splitEdge(d.pathId, d.pair, d.snapId)
      // 选中新插入的第一段，方便继续操作
      const ea = epById.get(d.pair[0]), em = epById.get(d.snapId)
      if (ea && em) {
        const pair: Pair = ea.time <= em.time ? [d.pair[0], d.snapId] : [d.snapId, d.pair[0]]
        selectedEdge = { pathId: d.pathId, pair }
      }
    }
    renderAll()
    return
  }
  if (!epDrag) return
  const drag = epDrag
  epDrag = null
  if (drag.moved && drag.allowDrag) {
    if (drag.anchorSnap && !longPressActive) {
      if (drag.edgePathId && drag.edgePair) {
        drag.anchorSnap.pathId = drag.edgePathId
        attachNoteToAnchor(drag.anchorSnap, drag.id)
      } else if (selectedPath()) {
        drag.anchorSnap.pathId = selectedPath()!.id
        attachNoteToAnchor(drag.anchorSnap, drag.id)
      } else {
        hintEl.textContent = t('l3.needPath')
      }
      pendingFrom = null
    } else if (longPressActive && drag.snapId) {
      // 共端点重连：把所有相邻边里的 drag.id 换成 snapId
      reconnectAdjacentEdges(drag.id, drag.snapId)
      pendingFrom = null
      selectedEdge = null
    } else if (drag.snapId) {
      const target = epById.get(drag.snapId)
      if (target) {
        if (drag.reconnect && drag.edgePair && drag.edgePathId) {
          const otherId = otherEndpointOf(drag.edgePair, drag.id)
          if (drag.snapId === otherId) {
            deleteEdge(drag.edgePathId, drag.edgePair)
            selectedEdge = null
          } else {
            reconnectEdge(drag.edgePathId, drag.edgePair, drag.id, drag.snapId)
            const np: Pair = [drag.edgePair[0] === drag.id ? drag.snapId : drag.edgePair[0], drag.edgePair[1] === drag.id ? drag.snapId : drag.edgePair[1]]
            const nea = epById.get(np[0]), neb = epById.get(np[1])
            selectedEdge = { pathId: drag.edgePathId, pair: (nea && neb && nea.time > neb.time) ? [np[1], np[0]] : np }
          }
        } else {
          const p = selectedPath()
          if (p) addManualEdge(p, drag.id, drag.snapId)
          else hintEl.textContent = t('l3.needPath')
          pendingFrom = null
        }
      }
    }
    longPressActive = false
    renderAll()
    return
  }
  // 未拖动 = 单击端点
  if (!drag.moved) {
    if (drag.reconnect) {
      // 单击选中边的端点：转为端点选中态（变绿，可长按共端点重连）
      pendingFrom = drag.id
      selectedEdge = null
    } else {
      // 单击普通端点：点击-点击连线
      if (pendingFrom && pendingFrom !== drag.id) {
        const p = selectedPath()
        if (p) addManualEdge(p, pendingFrom, drag.id)
        else hintEl.textContent = t('l3.needPath')
        pendingFrom = null
      } else if (pendingFrom === drag.id) {
        pendingFrom = null
      } else {
        pendingFrom = drag.id
        selectedEdge = null
        hintEl.textContent = t('l3.pickTarget')
      }
    }
    renderAll()
    return
  }
  // 拖动但不允许（未先选中）或无吸附：取消
  longPressActive = false
  renderAll()
})

// 手指被判成平移/中断（pointercancel），或第二根手指进入捏合：必须清空所有拖拽态，
// 否则 epDrag 一直挂在那儿，之后的轻点全落进上一笔残留里。
function abortEdgeDrags(): void {
  dragPointerId = null
  if (!epDrag && !anchorDrag && !edgeMidDrag && !termDrag) return
  epDrag = null
  anchorDrag = null
  edgeMidDrag = null
  termDrag = null
  anchorPreview.remove()
  tempLine.setAttribute('visibility', 'hidden')
  clearLongPress()
  longPressActive = false
  renderAll()
}
window.addEventListener('pointercancel', (e) => {
  // 只是另一根手指（捏合缩放的辅助指）被判成平移时，别打断正在进行的拖拽
  if (dragPointerId !== null && e.pointerId !== dragPointerId) return
  abortEdgeDrags()
})
function onSvgPointerDown(e: PointerEvent): void {
  // 已有手指在拖：第二根手指只该用于捏合缩放（scoreEl 上另有监听），这里不接管，
  // 否则会把第一根手指正在进行的拖拽状态整个换掉
  if (dragPointerId !== null && e.pointerId !== dragPointerId) return
  const a = (e.target as Element).closest?.('.lk-anchor, .lk-anchor-hit') as SVGCircleElement | null
  if (a?.dataset.anchorId) {
    const p = store.paths.find((q) => q.id === a.dataset.pathId)
    if (p) {
      store.selected = p.id
      selectedEdge = null
      pendingFrom = null
      selectedAnchor = {
        pathId: p.id,
        which: a.dataset.which === 'end' ? 'end' : 'start',
        id: a.dataset.anchorId,
      }
      anchorDrag = { pathId: p.id, which: selectedAnchor.which, id: selectedAnchor.id }
      dragPointerId = e.pointerId
      suppressAnchorClickUntil = performance.now() + 800
      e.preventDefault()
      renderAll()
    }
    return
  }
  // 起点/终点竖线：整条可横向拖拽（锚点在竖线上，先让锚点命中）
  const th = (e.target as Element).closest?.('.lk-term-hit') as SVGLineElement | null
  if (th) {
    termDrag = { which: th.dataset.which === 'end' ? 'end' : 'start' }
    dragPointerId = e.pointerId
    e.preventDefault()
    return
  }
  const epEl = (e.target as Element).closest?.('[data-ep]') as Element | null
  if (epEl) {
    const id = epEl.getAttribute('data-ep')!
    const edge = edgeOfEndpoint(id)
    // 仍保留“先选中才可拖到另一个音符”的防误触；但任何端点都允许直接拖向竖线，
    // pointermove 只有进入竖线吸附带才显示预览，普通轻点仍走点击-点击连线。
    const allowDrag = true
    epDrag = {
      id,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      touch: e.pointerType === 'touch',
      reconnect: !!edge,
      ...(edge ? { edgePathId: edge.pathId, edgePair: edge.pair } : {}),
      snapId: null,
      anchorSnap: null,
      allowDrag,
    }
    dragPointerId = e.pointerId
    // 选中端点时启动长按计时（共端点重连相邻两边）
    if (allowDrag && pendingFrom === id) startLongPress(id)
    e.preventDefault()
    return
  }
  // 线段中间直接拖动：未选中的边也能一次拖向音符/竖线；没有超过位移阈值时
  // pointerup 仍按普通点击处理（选中由 click/收尾 renderAll 完成）。
  const edgeHit = (e.target as Element).closest?.('.lk-edge-hit') as SVGPathElement | null
  if (edgeHit?.dataset.pathId && edgeHit.dataset.from && edgeHit.dataset.to) {
    const pathId = edgeHit.dataset.pathId
    const pair: Pair = [edgeHit.dataset.from, edgeHit.dataset.to]
    selectedEdge = { pathId, pair }
    selectedAnchor = null
    pendingFrom = null
    edgeMidDrag = {
      pathId,
      pair,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      snapId: null,
      anchorSnap: null,
    }
    dragPointerId = e.pointerId
    e.preventDefault()
  }
}
// 双击竖线空白：给当前路径追加一个有稳定 ID 的锚点（暂无连接，错误导航会提示）。
function onSvgDblClick(e: MouseEvent): void {
  if ((e.target as Element).closest?.('.lk-anchor, .lk-anchor-hit')) return
  const p = selectedPath()
  if (!p) return
  const u = clientToUser(e.clientX, e.clientY)
  const near = screenUnits(20)
  if (Math.abs(u.x - startX) < near) {
    const id = addAnchor(p, 'start', u.y)
    selectedAnchor = { pathId: p.id, which: 'start', id }
    renderAll()
  } else if (Math.abs(u.x - endX) < near) {
    const id = addAnchor(p, 'end', u.y)
    selectedAnchor = { pathId: p.id, which: 'end', id }
    renderAll()
  }
}

// ── 长按：共端点重连相邻两边 ────────────────────────────────────
function startLongPress(id: string): void {
  clearLongPress()
  longPressTimer = window.setTimeout(() => {
    if (epDrag && epDrag.id === id && !epDrag.moved) {
      longPressActive = true
      renderEdges() // 相邻边变虚线
    }
  }, LONG_PRESS_MS)
}
function clearLongPress(): void {
  if (longPressTimer !== null) { clearTimeout(longPressTimer); longPressTimer = null }
}
/** 把所有相邻边里的 oldId 换成 newId（共端点重连） */
function reconnectAdjacentEdges(oldId: string, newId: string): void {
  if (oldId === newId) return
  for (const p of store.paths) {
    // 处理人工边：替换端点，去重，去自环，按时间排序
    const newManual: Pair[] = []
    for (const m of p.manual) {
      const a = m[0] === oldId ? newId : m[0]
      const b = m[1] === oldId ? newId : m[1]
      if (a === b) continue // 自环丢弃
      const ea = epById.get(a), eb = epById.get(b)
      const sorted: Pair = (ea && eb && ea.time > eb.time) ? [b, a] : [a, b]
      const dup = newManual.some((x) => pairEq(x[0], x[1], sorted[0], sorted[1]))
      if (!dup) newManual.push(sorted)
    }
    p.manual = newManual
    markEdgesManual(p)
    // 处理自动边：把含 oldId 的自动边抑制，转人工（避免重建时复活）
    const affected = p.auto.filter((x) => x[0] === oldId || x[1] === oldId)
    for (const pair of affected) {
      p.auto = p.auto.filter((x) => !pairEq(x[0], x[1], pair[0], pair[1]))
      if (!store.removed.some((r) => pairEq(r[0], r[1], pair[0], pair[1]))) store.removed.push(pair)
      const a = pair[0] === oldId ? newId : pair[0]
      const b = pair[1] === oldId ? newId : pair[1]
      if (a === b) continue // 自环丢弃
      const ea = epById.get(a), eb = epById.get(b)
      const sorted: Pair = (ea && eb && ea.time > eb.time) ? [b, a] : [a, b]
      // 上面刚改了 p.auto / store.removed，边表缓存必须先作废：拿旧表判存在会把该加的
      // 人工边误判成「已有」而漏掉 → 重连后静默断链
      invalidateEdgeCache()
      const exists = allPairs().some((x) => x.path.id === p.id && pairEq(x.pair[0], x.pair[1], sorted[0], sorted[1]))
        || p.manual.some((x) => pairEq(x[0], x[1], sorted[0], sorted[1]))
      if (!exists) p.manual.push(sorted)
    }
  }
  invalidateEdgeCache()
}
/** 共端点重连的预览：画所有相邻边对端 → 目标点的连线 */
function renderAdjacentReconnectPreview(oldId: string, target: { x: number; y: number } | string): void {
  let d = ''
  const tx = typeof target === 'string' ? (epById.get(target)?.x ?? mouseUser!.x) : target.x
  const ty = typeof target === 'string' ? (epById.get(target)?.y ?? mouseUser!.y) : target.y
  for (const { path, pair } of allPairs()) {
    const other = otherEndpointOf(pair, oldId)
    if (!other) continue
    const o = epById.get(other)!
    d += `M ${o.x} ${o.y} L ${tx} ${ty} `
  }
  tempLine.setAttribute('d', d || `M 0 0 L 0 0`)
  tempLine.style.stroke = selectedPath()?.color ?? 'var(--lk-ink)'
  tempLine.setAttribute('visibility', 'visible')
}

// ── 端点/边操作辅助 ────────────────────────────────────────────
/** 该端点相邻的所有边（跨路径）的 key 集合，用于长按虚线高亮 */
function adjacentEdgeKeys(id: string): Set<string> {
  const keys = new Set<string>()
  for (const { path, pair } of allPairs()) {
    if (pair[0] === id || pair[1] === id) keys.add(`${path.id}|${pair[0]}|${pair[1]}`)
  }
  return keys
}
/** 选中边是否包含该端点（用于判定重连模式） */
function edgeOfEndpoint(id: string): { pathId: string; pair: Pair } | null {
  if (!selectedEdge) return null
  const [a, b] = selectedEdge.pair
  return a === id || b === id ? selectedEdge : null
}
function otherEndpointOf(pair: Pair, id: string): string | null {
  if (pair[0] === id) return pair[1]
  if (pair[1] === id) return pair[0]
  return null
}
/** 查找吸附范围内最近的端点 */
function findSnapTarget(x: number, y: number, excludeId: string): Endpoint | null {
  let best: Endpoint | null = null
  let bestD = screenUnits(SNAP_RADIUS)
  for (const e of endpoints) {
    if (e.id === excludeId) continue
    const d = Math.hypot(e.x - x, e.y - y)
    if (d < bestD) { bestD = d; best = e }
  }
  return best
}
/** 鼠标是否在指定路径的起/终竖线吸附带内；y 可跟随鼠标，不强制吸附已有圆点。 */
function findAnchorSnap(x: number, y: number, pathId: string): AnchorSnap | null {
  const p = store.paths.find((q) => q.id === pathId)
  if (!p) return null
  const radius = screenUnits(24)
  const ds = Math.abs(x - startX)
  const de = Math.abs(x - endX)
  let which: AnchorWhich | null = null
  let lineX = 0
  if (ds <= radius && de <= radius) {
    if (ds <= de) { which = 'start'; lineX = startX }
    else { which = 'end'; lineX = endX }
  } else if (ds <= radius) { which = 'start'; lineX = startX }
  else if (de <= radius) { which = 'end'; lineX = endX }
  if (!which) return null
  let id: string | null = null
  let best = screenUnits(18)
  anchorIdsOf(p, which).forEach((aid, i) => {
    const ay = anchorYsOf(p, which)[i]
    if (ay === undefined) return
    const d = Math.abs(ay - y)
    if (d < best) { best = d; id = aid }
  })
  return { pathId, which, x: lineX, y, id }
}
/** 把音符接到竖线锚点。起点移除入边、终点移除出边；反方向的边原样保留。
 *  自动边通过 deleteEdge 写入 removed，人工边直接删除；不生成 note-anchor Pair。 */
function attachNoteToAnchor(ref: AnchorSnap, noteId: string, preservePair?: Pair): string | null {
  const p = store.paths.find((q) => q.id === ref.pathId)
  const ep = epById.get(noteId)
  if (!p || !ep) return null
  const incoming: Pair[] = []
  const outgoing: Pair[] = []
  for (const { pair } of pathEdges(p)) {
    if (preservePair && pairEq(pair[0], pair[1], preservePair[0], preservePair[1])) continue
    if (pair[1] === noteId) incoming.push(pair)
    if (pair[0] === noteId) outgoing.push(pair)
  }
  // 起点替换该音符所有入边，终点替换所有出边；反方向边保留。
  // preservePair（线中间拖动的 A-B）本身保留，并额外建立头/尾锚点连接。
  const remove = ref.which === 'start' ? incoming : outgoing
  for (const pair of remove) deleteEdge(p.id, pair)
  let anchorId = ref.id
  if (!anchorId || !validAnchorId(p, ref.which, anchorId)) anchorId = addAnchor(p, ref.which, ref.y)
  connectNoteToAnchor(p, ref.which, noteId, anchorId)
  selectedAnchor = { pathId: p.id, which: ref.which, id: anchorId }
  selectedEdge = null
  pendingFrom = null
  invalidateEdgeCache()
  return anchorId
}
/** 在指定路径新增一条人工边（自动按时间排序、去重、拦截同刻） */
function addManualEdge(p: PathData, idA: string, idB: string): void {
  if (idA === idB) return
  const a = epById.get(idA), b = epById.get(idB)
  if (!a || !b) return
  const graceForward = a.head.measure === b.head.measure
    && Math.abs(a.head.onset - b.head.onset) < 1e-6
    && isAllowedSameOnsetEdge(a.head, b.head)
  if (Math.abs(a.time - b.time) < 1e-6 && !graceForward) {
    hintEl.textContent = t('l3.sameTimeBlocked')
    return
  }
  // 同一拍位的合法倚音步骤以结构顺序定向；其余仍按实际时间定向。
  const aFirst = a.time < b.time - 1e-6
    || (Math.abs(a.time - b.time) <= 1e-6 && graceForward)
  const from = aFirst ? idA : idB
  const to = aFirst ? idB : idA
  const pair: Pair = [from, to]
  const exists = allPairs().some((x) => x.path.id === p.id && pairEq(x.pair[0], x.pair[1], pair[0], pair[1]))
  if (!exists) p.manual.push(pair)
  markEdgesManual(p)
  // 边表缓存按路径 id 存，manual/auto/removed 一改就脏：下面这些改边的函数
  // 出口统一作废，别让下一个读边表的人（或下一次 renderAll 前的校验）拿到旧表。
  invalidateEdgeCache()
}
/** 删除一条边（人工边直接删；自动边记入 removed 抑制） */
function deleteEdge(pathId: string, pair: Pair): void {
  const p = store.paths.find((x) => x.id === pathId)
  if (!p) return
  const mi = p.manual.findIndex((x) => pairEq(x[0], x[1], pair[0], pair[1]))
  if (mi >= 0) p.manual.splice(mi, 1)
  else {
    p.auto = p.auto.filter((x) => !pairEq(x[0], x[1], pair[0], pair[1]))
    if (!store.removed.some((r) => pairEq(r[0], r[1], pair[0], pair[1]))) store.removed.push(pair)
  }
  markEdgesManual(p)
  invalidateEdgeCache()
}
/** 重连：把边的一个端点换成新端点（自动边→转人工，保留原自动边的抑制） */
function reconnectEdge(pathId: string, pair: Pair, oldId: string, newId: string): void {
  const p = store.paths.find((x) => x.id === pathId)
  if (!p || oldId === newId) return
  markEdgesManual(p)
  let newPair: Pair = [pair[0] === oldId ? newId : pair[0], pair[1] === oldId ? newId : pair[1]]
  // 保证时间单向（小时间在前），避免重连后产生倒流边
  const ea = epById.get(newPair[0]), eb = epById.get(newPair[1])
  if (ea && eb && ea.time > eb.time) newPair = [newPair[1], newPair[0]]
  // 去重：若新边已存在（自动或人工），不重复添加
  const dup = allPairs().some((x) => x.path.id === pathId && pairEq(x.pair[0], x.pair[1], newPair[0], newPair[1]))
  const mi = p.manual.findIndex((x) => pairEq(x[0], x[1], pair[0], pair[1]))
  if (mi >= 0) {
    if (dup) { p.manual.splice(mi, 1) } // 已存在同边 → 删掉旧的，避免重复
    else {
      const m = p.manual[mi]!
      m[0] = newPair[0]; m[1] = newPair[1]
    }
    invalidateEdgeCache()
    return
  }
  // 自动边：抑制原自动边，新增人工边承接（若目标已被同路径自动边覆盖则不加）
  p.auto = p.auto.filter((x) => !pairEq(x[0], x[1], pair[0], pair[1]))
  if (!store.removed.some((r) => pairEq(r[0], r[1], pair[0], pair[1]))) store.removed.push(pair)
  if (!dup) p.manual.push(newPair)
  invalidateEdgeCache()
}
/** 线段中间加点：把 A-B 拆成 A-C-B（自动边→拆成两条人工边并抑制原自动边） */
function splitEdge(pathId: string, pair: Pair, midId: string): void {
  const p = store.paths.find((x) => x.id === pathId)
  if (!p) return
  markEdgesManual(p)
  const [A, B] = pair
  if (midId === A || midId === B) return
  // 删除原边
  const mi = p.manual.findIndex((x) => pairEq(x[0], x[1], pair[0], pair[1]))
  if (mi >= 0) p.manual.splice(mi, 1)
  else {
    p.auto = p.auto.filter((x) => !pairEq(x[0], x[1], pair[0], pair[1]))
    if (!store.removed.some((r) => pairEq(r[0], r[1], pair[0], pair[1]))) store.removed.push(pair)
  }
  invalidateEdgeCache() // 原边刚摘掉，下面两段要用最新边表判重
  // 按时间排序后插入两条新边
  const ea = epById.get(A), eb = epById.get(B), em = epById.get(midId)
  if (!ea || !eb || !em) return
  // A-mid 和 mid-B，各自保证时间单向
  const seg1: Pair = ea.time <= em.time ? [A, midId] : [midId, A]
  const seg2: Pair = em.time <= eb.time ? [midId, B] : [B, midId]
  for (const s of [seg1, seg2]) {
    const exists = allPairs().some((x) => x.path.id === pathId && pairEq(x.pair[0], x.pair[1], s[0], s[1]))
    if (!exists) p.manual.push(s)
    invalidateEdgeCache() // 第二段要看得见第一段
  }
}

// ── 播放：圆点沿路径匀速走，音频在留白后进入 ─────────────────────
let player: ScorePlayer | null = null
// 加载中的共享 promise：togglePlay 与初始化可能并发调用 ensurePlayer，
// 没有锁的话两者都会 new ScorePlayer 并 load，后建的覆盖先建的 → 音频句柄泄漏/错乱。
let playerLoading: Promise<ScorePlayer | null> | null = null
let trackPanel: TrackPanelHandle | null = null
let localTau = 0
let isPlaying = false
let rafId = 0
function totalDur(): number {
  return store.offStart + Math.max(0, musicDur) + store.offEnd
}

// ── 原始演奏 MIDI 的每小节矫正 ─────────────────────────────────
// 端点 time 是标准 MIDI 网格（buildTimeAndTracks），而播放源可能是带自由
// 速度的原始演奏。锚点用「标准网格逐头时间 − 原始事件时间」的小节中位数差，
// 播放时把音频秒映射回网格秒；标准 MIDI 播放时表为空、双向恒等。
let corrAnchors: CorrAnchor[] = []
let corrKey = ''
let loadedMidiB64 = ''
function ensureCorrection(): CorrAnchor[] {
  const std = sessionStorage.getItem('lumiscore.midi') ?? ''
  const orig = sessionStorage.getItem('lumiscore.midiOrig') ?? ''
  const mode = loadedMidiB64 && loadedMidiB64 === orig && loadedMidiB64 !== std ? 'orig' : 'std'
  const key = `${mode}|${headTime.size}`
  if (key === corrKey) return corrAnchors
  corrKey = key
  corrAnchors = []
  if (mode !== 'orig' || !std || !heads.length || !headTime.size) return corrAnchors
  try {
    // 画面基准直接用端点/球位置共用的 headTime 网格
    const visById = new Map(headTime)
    corrAnchors = measureCorrectionAnchors(heads, visById, parseMidiEvents(loadedMidiB64))
  } catch {
    corrAnchors = []
  }
  return corrAnchors
}
function audioToGridSec(audioSec: number): number {
  const A = ensureCorrection()
  return audioSec + corrAt(A, audioSec)
}
function gridToAudioSec(gridSec: number): number {
  return audioAtVis(ensureCorrection(), gridSec)
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

interface BallPos { x: number; y: number; color: string }
/**
 * 当前时刻每条路径上圆点的用户坐标（用于绘制 + 视野跟随 + 流式追赶）。
 *
 * 模型：**圆点严格沿连线（边）运动**——每条边对应一个圆点，在其两端点
 * [A.time, B.time] 之间做匀速插值；到达 B 的时刻恰好是 B 音符的演奏时刻。
 * 这样：
 *   ① 同轨：自动连线绝不跨轨，圆点天然不串轨；
 *   ② 到达时间严格 = MIDI time；
 *   ③ 严格沿连线走，不出轨（位置就是两端点的直线插值）。
 * 分叉/合并：多条边各自一个点——同刻和弦并行出发、琶音错峰则依次到达，
 * 汇入同一端点时多球自然重合（不能再用“时间桶 + pos 数组下标”配对，否则
 * 和弦→琶音时三个点会被错误地全塞到最先响的那个音）。
 * 首/尾留白：无入边的头端点从起点线飞入、无出边的尾端点飞向终点线。
 */
function ballPositionsAt(tau: number): BallPos[] {
  const out: BallPos[] = []
  const os = store.offStart
  const tot = totalDur()
  const lerp = (x0: number, y0: number, x1: number, y1: number, u: number, color: string): BallPos =>
    ({ x: x0 + (x1 - x0) * u, y: y0 + (y1 - y0) * u, color })
  for (const p of store.paths) {
    const segs: { A: Endpoint; B: Endpoint }[] = []
    const nodes = new Set<string>()
    const indeg = new Set<string>()
    const outdeg = new Set<string>()
    for (const { pair } of pathEdges(p)) {
      const A = epById.get(pair[0])
      const B = epById.get(pair[1])
      if (!A || !B) continue // 小节尚未挂载
      segs.push({ A, B })
      nodes.add(A.id); nodes.add(B.id); indeg.add(B.id); outdeg.add(A.id)
    }
    // ① 首留白：无入边的头端点，从起点线匀速飞入，到达时刻 = 该音时间
    for (const id of nodes) {
      if (indeg.has(id)) continue
      const anchorId = linkedAnchorId(p, 'start', id)
      const y0 = anchorId ? anchorYById(p, 'start', anchorId) : null
      if (y0 === null) continue // 漏音头：没有起点连接，不画从竖线飞入的球
      const E = epById.get(id)!
      const te = E.time + os
      if (tau >= -1e-6 && tau <= te + 1e-6) {
        const u = clamp(tau / Math.max(1e-6, te), 0, 1)
        out.push(lerp(startX, y0, E.x, E.y, u, p.color))
      }
    }
    // ② 真实连线：每条边一个圆点，严格沿线、到达时刻 = B.time
    for (const { A, B } of segs) {
      const ta = A.time + os
      const tb = B.time + os
      if (tau >= ta - 1e-6 && tau <= tb + 1e-6) {
        const u = clamp((tau - ta) / Math.max(1e-6, tb - ta), 0, 1)
        out.push(lerp(A.x, A.y, B.x, B.y, u, p.color))
      }
    }
    // ③ 尾留白：无出边的尾端点，从末音匀速飞向终点线
    for (const id of nodes) {
      if (outdeg.has(id)) continue
      const anchorId = linkedAnchorId(p, 'end', id)
      const y1 = anchorId ? anchorYById(p, 'end', anchorId) : null
      if (y1 === null) continue // 漏音尾：没有终点连接，不画向竖线飞出的球
      const E = epById.get(id)!
      const te = E.time + os
      if (tau >= te - 1e-6 && tau <= tot + 1e-6) {
        const u = clamp((tau - te) / Math.max(1e-6, tot - te), 0, 1)
        out.push(lerp(E.x, E.y, endX, y1, u, p.color))
      }
    }
  }
  return out
}

/** 圆点池：播放时每帧位置都在变，但「innerHTML='' + 每个球建一次并写 6 个属性」
 *  完全可以换成复用已有 circle 只补 cx/cy（fill 只在换路径时才写）。 */
let ballPool: SVGCircleElement[] = []
/** 球层被整体清空时（选中隐藏球、换谱等）必须调用：池里的节点已经不在文档里了 */
function resetBallPool(): void {
  ballPool = []
}

function renderBalls(tau: number): BallPos[] {
  if (!ballLayer) return []
  const pos = ballPositionsAt(tau)
  while (ballPool.length < pos.length) {
    const c = document.createElementNS(SVG_NS, 'circle')
    c.setAttribute('class', 'lk-ball')
    c.setAttribute('r', String(screenUnits(5)))
    c.style.stroke = 'var(--lk-paper)'
    c.style.strokeWidth = String(screenUnits(1.5))
    ballLayer.appendChild(c)
    ballPool.push(c)
  }
  for (let i = 0; i < ballPool.length; i++) {
    const c = ballPool[i]!
    const bp = pos[i]
    if (!bp) {
      c.style.display = 'none' // 这一帧球少了：多出来的池子挂起来备用，不销毁
      continue
    }
    if (c.style.display === 'none') c.style.display = ''
    c.setAttribute('cx', bp.x.toFixed(1))
    c.setAttribute('cy', bp.y.toFixed(1))
    if (c.getAttribute('fill') !== bp.color) c.setAttribute('fill', bp.color)
  }
  return pos
}

/** followBalls 自己写下去的滚动位置。滚动事件据此认出「这一滚是程序推的」，
 *  不再反过来触发一轮铺开 + 整层重绘（原来是 自发滚动 → scroll → ensureRevealToUserX
 *  → renderAll → 又写滚动 的自激环，每帧都在抖布局）。 */
let progScrollX = -1
let progScrollY = -1

/** 播放时把所有圆点保持在视野内（横向推进为主，纵向兼顾高低谱表） */
function followBalls(pos: BallPos[]): void {
  if (!svg || !pos.length) return
  const r = svg.getBoundingClientRect()
  const sr = scoreEl.getBoundingClientRect()
  const px = r.width / vbW
  const py = r.height / vbH
  // 用户坐标 → 相对滚动内容原点的像素
  const toContentX = (ux: number): number => r.left - sr.left + scoreEl.scrollLeft + ux * px
  const toContentY = (uy: number): number => r.top - sr.top + scoreEl.scrollTop + uy * py
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const b of pos) {
    minX = Math.min(minX, toContentX(b.x)); maxX = Math.max(maxX, toContentX(b.x))
    minY = Math.min(minY, toContentY(b.y)); maxY = Math.max(maxY, toContentY(b.y))
  }
  const vw = scoreEl.clientWidth
  const vh = scoreEl.clientHeight
  const leadX = maxX
  const viewL = scoreEl.scrollLeft, viewR = viewL + vw
  if (leadX > viewR - vw * 0.28) scoreEl.scrollLeft = leadX - vw * 0.42
  else if (minX < viewL + vw * 0.12) scoreEl.scrollLeft = Math.max(0, minX - vw * 0.2)
  const midY = (minY + maxY) / 2
  const viewT = scoreEl.scrollTop, viewB = viewT + vh
  if (midY > viewB - vh * 0.3) scoreEl.scrollTop = midY - vh * 0.5
  else if (midY < viewT + vh * 0.3) scoreEl.scrollTop = Math.max(0, midY - vh * 0.5)
  // 回读一次真实值（浏览器会自己夹边界），下轮 scroll 事件据此判断是不是自己推的
  progScrollX = scoreEl.scrollLeft
  progScrollY = scoreEl.scrollTop
}

async function ensurePlayer(): Promise<ScorePlayer | null> {
  if (player) return player
  if (playerLoading) return playerLoading
  const b64 = playbackMidiB64()
  if (!b64) return null
  playerLoading = (async () => {
    try {
      const p = new ScorePlayer({ onProgress: () => undefined, onEnd: onPlayEnd, onState: () => undefined })
      const bin = atob(b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      await p.load(bytes, sessionStorage.getItem('lumiscore.name') ?? undefined)
      player = p
      loadedMidiB64 = b64
      corrKey = ''
      bar?.attachPlayer()
      trackPanel?.refresh()
      return p
    } catch (err) {
      // 不吞掉：boot 里是 void ensurePlayer()，点播放也是 void togglePlay()，
      // 让 rejection 冒出去只会变成 unhandledrejection（首屏看门狗据此弹「异步任务失败」），
      // 用户看到的是一句不相干的报错，而不是「播放不可用」。
      hintEl.textContent = t('l3.playFail', { err: String(err).slice(0, 120) })
      return null
    }
  })()
  try {
    return await playerLoading
  } finally {
    playerLoading = null
  }
}

// 顶栏切换标准/原始 MIDI 后，旧实例不能继续发声；下次播放按新源重建。
window.addEventListener('lumi:playback-source', () => {
  if (playerLoading) return
  const wasPlaying = isPlaying
  const tau = localTau
  player?.dispose()
  player = null
  loadedMidiB64 = ''
  corrKey = ''
  corrAnchors = []
  isPlaying = false
  bar?.setPlaying(false)
  if (wasPlaying) {
    void togglePlay().then(() => { localTau = tau })
  }
})

function audioWindow(tau: number): [number, number] {
  return [store.offStart, store.offStart + musicDur]
}
async function syncAudio(tau: number, prevTau: number): Promise<void> {
  const p = player
  if (!p) return
  const [a0, a1] = audioWindow(tau)
  const inside = tau >= a0 && tau <= a1
  const wasInside = prevTau >= a0 && prevTau <= a1
  if (inside) {
    // tau 是标准网格时间线位置；原始演奏源要反解成实际音频秒
    const gridAt = clamp(tau - a0, 0, musicDur)
    const at = clamp(gridToAudioSec(gridAt), 0, p.duration || musicDur)
    if (!wasInside) await p.play(at)
    else if (!p.playing && isPlaying) p.play(at).catch(() => undefined)
  } else if (p.playing) {
    p.pause()
  }
}
function onPlayEnd(): void {
  // 音频自然结束（在尾留白开始处）；圆点继续走完尾留白后由 rAF 收尾
}

async function togglePlay(): Promise<void> {
  const p = await ensurePlayer()
  if (!p) { hintEl.textContent = t('l3.noMidi'); return }
  if (isPlaying) {
    isPlaying = false
    p.pause()
  } else {
    if (localTau >= totalDur() - 1e-6) {
      localTau = 0
      scoreEl.scrollLeft = 0 // 从头放：视野回到起点线
    }
    isPlaying = true
    // 播放时取消选中，圆球按最新路径重新运动
    pendingFrom = null
    selectedEdge = null
    longPressActive = false
    await syncAudio(localTau, -1)
  }
  bar?.setPlaying(isPlaying)
}

/** 跳到完整时间线（含首尾偏移）上的某一刻：同步音频位置、补挂小节、刷新并跟随视野 */
function locateTimeline(tau: number): void {
  localTau = clamp(tau, 0, totalDur())
  // 音频整体后移 offStart：留白段把播放器停在 0 / 末尾，音乐段 seek 到网格位置；
  // 原始演奏源要把网格秒反解成实际音频秒。
  if (player) {
    const gridAt = localTau < store.offStart ? 0
      : localTau > store.offStart + musicDur ? musicDur
      : localTau - store.offStart
    player.seek(Math.max(0, Math.min(player.duration || musicDur, gridToAudioSec(gridAt))))
  }
  const pos = ballPositionsAt(localTau)
  if (measureQueue.length) {
    const r = svg!.getBoundingClientRect()
    const targetX = (Math.max(0, ...pos.map((b) => b.x)) + scoreEl.clientWidth * 0.5) / (r.width / vbW)
    ensureRevealToUserX(targetX)
  }
  renderNodes()
  followBalls(renderBalls(localTau))
  bar?.setProgress(localTau, totalDur())
}
/** 进度条 0..1 → 完整时间线定位 */
function seekFrac(frac: number): void {
  locateTimeline(clamp(frac, 0, 1) * totalDur())
}
/** ±10s（以及播放条进退按钮）：在完整时间线上移动 */
function nudge(deltaSec: number): void {
  locateTimeline(localTau + deltaSec)
}
function frame(): void {
  rafId = requestAnimationFrame(frame)
  if (!isPlaying) return
  // 单播放头：localTau 不再自行积分——由播放头（p.currentTime = playbackEngine.now()，
  // 含变速）平移映射到完整时间线（0..offStart..musicDur..totalDur）；
  // 与第五页同一 MusicTime 轴（0..dur），首尾留白只是本页的显示偏移。
  const prev = localTau
  const mt = player ? player.currentTime : 0
  // 端点/连线时间来自标准 MIDI 网格；播放原始演奏 MIDI 时，音频秒先经
  // 每小节矫正映射回同一网格秒，圆点与端点点亮才不会随自由速度漂开。
  // 下限 0：首小节矫正量可能为负（演奏整体滞后），音频 0 处映射出负网格秒；
  // 不夹住会让 localTau 掉进「起播留白」区间，syncAudio 误判为尚未进音乐而暂停。
  localTau = Math.min(totalDur(), store.offStart + Math.max(0, audioToGridSec(mt)))
  if (localTau >= totalDur() - 1e-6) {
    localTau = totalDur()
    isPlaying = false
    player?.pause()
    bar?.setPlaying(false)
    bar?.setEnded(totalDur())
  } else {
    void syncAudio(localTau, prev)
  }
  // 播放条映射完整时间线（起点线 0:00 → 终点线总时长，含首尾留白）
  bar?.setProgress(localTau, totalDur())
  // 连线是静态的路径色细线，播放时只需刷新端点（绿）与圆点
  renderNodes()
  const pos = renderBalls(localTau)
  // 小球前方小节先铺开，再把视野带到小球
  if (measureQueue.length) {
    const r = svg!.getBoundingClientRect()
    const aheadUser = (Math.max(0, ...pos.map((b) => b.x)) + scoreEl.clientWidth * 1.2) / (r.width / vbW)
    ensureRevealToUserX(aheadUser)
  }
  followBalls(pos)
}
rafId = requestAnimationFrame(frame)

// ── 顶栏分组面板 ──────────────────────────────────────────────
function policyPanel(): HTMLElement {
  const box = document.createElement('div')
  box.className = 'sh-dd-scroll sh-panel-sliders'
  let apply: (rollback?: () => void, resetRemoved?: boolean) => Promise<void> = async () => {}
  const scopeSel: ReturnType<typeof createSelect> = createSelect({
    options: ([
      ['voice', t('l3.scope.voice')],
      ['voiceStable', t('l3.scope.voiceStable')],
      ['staff', t('l3.scope.staff')],
    ] as [AutoScope, string][]).map(([v, l]) => ({ v, l })),
    value: store.policy.scope,
    // apply 在下方定义；选择只可能在面板挂载并完成初始化后发生。
    onChange: () => { void apply(() => scopeSel.setValue(store.policy.scope)) },
    ariaLabel: t('l3.scope'),
    className: 'lk-sel',
  })
  const succSel: ReturnType<typeof createSelect> = createSelect({
    options: ([
      ['onset', t('l3.succ.onset')],
      ['release', t('l3.succ.release')],
    ] as [AutoSucc, string][]).map(([v, l]) => ({ v, l })),
    value: store.policy.succ,
    onChange: () => { void apply(() => succSel.setValue(store.policy.succ)) },
    ariaLabel: t('l3.succ'),
    className: 'lk-sel',
  })
  const mkRow = (label: string, ...controls: HTMLElement[]): HTMLElement => {
    const row = document.createElement('div')
    row.className = 'lk-polrow'
    const k = document.createElement('span')
    k.textContent = label
    const right = document.createElement('div')
    right.className = 'lk-polcontrols'
    right.append(...controls)
    row.append(k, right)
    return row
  }
  apply = async (rollback?: () => void, resetRemoved = false): Promise<void> => {
    if (!(await confirmAutoRebuild())) {
      rollback?.()
      return
    }
    store.policy = { scope: scopeSel.value() as AutoScope, succ: succSel.value() as AutoSucc }
    if (resetRemoved) store.removed = []
    const name = sessionStorage.getItem('lumiscore.name') ?? 'untitled'
    saveAutoPolicy(name, store.policy)
    renderProg.show(t('l3.prog.reauto'))
    // 让出一帧让弹窗绘制，再做同步的图计算 + 重绘
    requestAnimationFrame(() => {
      rebuildAutoKeepManual()
      selectedEdge = null
      selectedAnchor = null
      renderAll()
      renderProg.done(t('l3.prog.reautoDone'))
      refreshPanel()
    })
  }
  box.append(mkRow(t('l3.scope'), scopeSel.el), mkRow(t('l3.succ'), succSel.el))

  // 锚点策略 / 漏音连接：按当前选中路径显示。语言切换时整个面板由 buildTools 重建。
  const anchorRows: HTMLElement[] = []
  const refreshPanel = (): void => {
    for (const row of anchorRows) row.remove()
    anchorRows.length = 0
    const p = selectedPath()
    if (!p) return
    const mkAnchorRow = (which: AnchorWhich): void => {
      // 漏音按钮按需求作用于全部路径；无漏音时显示当前路径该侧的锚点策略。
      const missing = which === 'start' ? validation.missingHeads.length : validation.missingTails.length
      const label = which === 'start' ? t('l3.anchor.start') : t('l3.anchor.end')
      let control: HTMLElement
      if (missing > 0) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'sh-btn sh-btn--primary lk-connect-missing'
        b.textContent = t('l3.anchor.connectMissing', { n: missing })
        b.addEventListener('click', () => {
          connectMissingSide(which)
          refreshPanel()
        })
        control = b
      } else {
        const modeSel = createSelect({
          options: [
            { v: 'focus', l: t('l3.anchor.focus') },
            { v: 'parallel', l: t('l3.anchor.parallel') },
          ],
          value: anchorModeOf(p, which),
          onChange: async (v) => {
            const next = v === 'parallel' ? 'parallel' : 'focus'
            const previous = anchorModeOf(p, which)
            if (next === previous) return
            // 只确认会被这次操作覆盖的那一侧；别的路径/另一侧的手动工作不受影响。
            if (await confirmAutoRebuild('anchor', anchorsManualOf(p, which))) {
              applyAnchorMode(p, which, next)
            }
            // 无论确认还是取消都重建这一行：取消时把自绘 select 的显示值回滚。
            refreshPanel()
          },
          ariaLabel: label,
          className: 'lk-sel lk-sel--anchor',
        })
        control = modeSel.el
      }
      const row = mkRow(label, control)
      anchorRows.push(row)
      box.insertBefore(row, rerun)
    }
    mkAnchorRow('start')
    mkAnchorRow('end')
  }

  const rerun = document.createElement('button')
  rerun.type = 'button'
  rerun.className = 'sh-dd-item'
  rerun.textContent = t('l3.rerunAuto')
  rerun.addEventListener('click', () => { void apply(undefined, true) })
  box.append(rerun)

  const errorRow = document.createElement('div')
  errorRow.className = 'lk-polrow lk-error-nav'
  const errorLabel = document.createElement('span')
  errorLabel.textContent = t('l3.errorNav')
  const prev = document.createElement('button')
  prev.type = 'button'; prev.className = 'sh-btn'; prev.textContent = t('l3.errorPrev')
  const next = document.createElement('button')
  next.type = 'button'; next.className = 'sh-btn'; next.textContent = t('l3.errorNext')
  prev.addEventListener('click', () => navigateError(-1))
  next.addEventListener('click', () => navigateError(1))
  errorRow.append(errorLabel, prev, next)
  box.append(errorRow)

  // ── 显示 / 外观 ──
  const sep = document.createElement('div'); sep.className = 'sh-dd-sep'
  const appearanceTitle = document.createElement('div')
  appearanceTitle.className = 'lk-appearance-title'
  appearanceTitle.textContent = t('l3.appearance')
  box.append(sep, appearanceTitle)
  const sliderRow = (label: string, min: number, max: number, step: number, get: () => number, set: (v: number) => void, format?: (v: number) => string): void => {
    const row = document.createElement('label')
    row.className = 'lk-polrow lk-range-row'
    const k = document.createElement('span'); k.textContent = label
    const input = document.createElement('input')
    input.type = 'range'; input.min = String(min); input.max = String(max); input.step = String(step)
    input.value = String(get())
    input.setAttribute('aria-label', label)
    const val = document.createElement('output')
    val.textContent = format ? format(get()) : String(get())
    input.addEventListener('input', () => {
      const v = Number(input.value)
      if (!Number.isFinite(v)) return
      set(v)
      val.textContent = format ? format(v) : String(v)
      // 只更新 SVG 几何，不重建面板/路径列表，拖动滑块不会丢焦点。
      applyViewStyle()
      persist()
    })
    row.append(k, input, val)
    box.append(row)
  }
  sliderRow(t('l3.strokeWidth'), 1, 6, 0.5,
    () => store.strokeWidth ?? DEFAULT_STROKE_WIDTH,
    (v) => { store.strokeWidth = clamp(v, 1, 6) }, (v) => `${v}px`)
  sliderRow(t('l3.edgeOpacity'), 0.2, 1, 0.05,
    () => store.edgeOpacity ?? DEFAULT_EDGE_OPACITY,
    (v) => { store.edgeOpacity = clamp(v, 0.2, 1) }, (v) => `${Math.round(v * 100)}%`)
  sliderRow(t('l3.nodeOpacity'), 0.2, 1, 0.05,
    () => store.nodeOpacity ?? DEFAULT_NODE_OPACITY,
    (v) => { store.nodeOpacity = clamp(v, 0.2, 1) }, (v) => `${Math.round(v * 100)}%`)

  refreshPanel()
  // 路径行切换/删改后刷新漏音数量；面板关闭后的下一次事件会自动注销。
  const onPanelRefresh = (): void => {
    if (!box.isConnected) {
      window.removeEventListener('l3:render', onPanelRefresh)
      return
    }
    refreshPanel()
  }
  window.addEventListener('l3:render', onPanelRefresh)
  return box
}

function editPanel(): HTMLElement {
  const box = document.createElement('div')
  const mk = (label: string, fn: () => void): void => {
    const b = document.createElement('button')
    b.type = 'button'
    b.className = 'sh-dd-item'
    b.textContent = label
    b.addEventListener('click', fn)
    box.append(b)
  }
  mk(t('l3.clearPathEdges'), () => {
    const p = selectedPath()
    if (!p) return
    p.manual = []
    for (const e of p.auto) if (!store.removed.some((r) => pairEq(r[0], r[1], e[0], e[1]))) store.removed.push(e)
    clearAnchors(p)
    renderAll()
  })
  mk(t('l3.restoreAuto'), () => {
    const p = selectedPath()
    if (!p) return
    void confirmAutoRebuild().then((ok) => {
      if (!ok) return
      p.manual = []
      // 解除归属该路径轨道的全部自动边的人工删除抑制
      store.removed = store.removed.filter((r) => {
        const h = heads.find((x) => x.noteId === r[0])
        return !h || trackKeyOf(h) !== p.trackKey
      })
      p.anchorsManualStart = false
      p.anchorsManualEnd = false
      p.anchorsManual = false
      renderProg.show(t('l3.prog.restore'))
      requestAnimationFrame(() => {
        rebuildAutoKeepManual()
        renderAll()
        renderProg.done(t('l3.prog.restoreDone'))
      })
    })
  })
  mk(t('l3.delSelectedPath'), () => {
    if (selectedPath()) removePath(selectedPath()!.id)
  })
  return box
}

function playbackPanel(): HTMLElement {
  const box = document.createElement('div')
  box.className = 'sh-dd-scroll sh-panel-sliders'
  const mk = (label: string, key: 'offStart' | 'offEnd'): HTMLElement => {
    const lab = document.createElement('label')
    lab.className = 'lk-polrow'
    const k = document.createElement('span')
    k.textContent = label
    const inp = document.createElement('input')
    inp.type = 'number'
    inp.className = 'sh-select lk-num'
    inp.min = '0'; inp.max = '5'; inp.step = '0.1'
    inp.value = String(store[key])
    inp.addEventListener('input', () => {
      const v = Number(inp.value)
      if (Number.isFinite(v) && v >= 0 && v <= 5) {
        store[key] = v
        persist() // 首尾留白落盘：第五页显示轴/球头尾弧从这里读（两页偏移同源）
        localTau = clamp(localTau, 0, totalDur())
        renderAll()
        bar?.setProgress(localTau, totalDur()) // 总时长（含留白）变化后同步播放条
      }
    })
    lab.append(k, inp)
    return lab
  }
  box.append(mk(t('l3.offStart'), 'offStart'), mk(t('l3.offEnd'), 'offEnd'))
  return box
}

// ── 启动 ──────────────────────────────────────────────────────
async function goNext(): Promise<void> {
  const probs = finalCheck()
  if (probs.length) {
    hintEl.textContent = `${t('l3.hasProblems')}：${probs.slice(0, 3).join('；')}${probs.length > 3 ? ' …' : ''}`
    hintEl.style.color = 'var(--sh-danger)'
    return
  }
  hintEl.style.color = ''
  // 同步一次，避免 pointerup/键盘操作后直接点“下一步”读到上一帧校验。
  invalidateEdgeCache()
  validation = validate()
  pruneConfirmedUnlit()
  const missingIds = new Set<string>([...validation.missingHeadIds, ...validation.missingTailIds])
  if (missingIds.size) {
    document.documentElement.classList.add('l3-confirming')
    let ok = false
    try {
      ok = await confirmDialog({
        title: t('l3.missingConfirmTitle'),
        message: t('l3.missingConfirm', { n: missingIds.size }),
        confirmText: t('l3.missingConfirmOk'),
      })
    } finally {
      document.documentElement.classList.remove('l3-confirming')
    }
    // 取消：不写 unlit、不跳步。确认：只写本次仍漏音的 noteId；orphan 不在集合中。
    if (!ok) return
    for (const id of missingIds) confirmedUnlit.add(id)
    store.unlit = [...confirmedUnlit]
    persist()
  }
  goStep(4)
}

async function boot(): Promise<void> {
  const xml = sessionStorage.getItem('lumiscore.xml')
  if (!xml) {
    emptyEl.style.display = 'block'
    document.getElementById('score')!.style.display = 'none'
    mountShell({ step: 3 })
    return
  }
  store = loadStore()
  // 旧彩虹板路径：只迁移「默认色」，用户用取色器改过的非板内颜色不动。
  // 迁移结果随 store 落盘，第五页读到的就是同一套主题色阶。
  if (store.paths.length) {
    const ramp = themePathPalette(store.paths.length)
    let migrated = false
    store.paths.forEach((p, i) => {
      if (!isLegacyPathColor(p.color)) return
      p.color = ramp[i]!
      migrated = true
    })
    if (migrated) {
      try { sessionStorage.setItem(LINKS_KEY, JSON.stringify(store)) } catch { /* noop */ }
    }
  }
  pathSeq = store.paths.reduce((m, p) => Math.max(m, Number(p.id.replace('p', '')) || 0), 0)
  let openCache: (() => void) | null = null
  trackPanel = createTrackPanel({
    getPlayer: () => player,
    onOpenCache: () => openCache?.(),
  })
  shell = mountShell({
    step: 3,
    title: sessionStorage.getItem('lumiscore.name') ?? t('common.untitled'),
    tools: [],
    tracks: trackPanel.el,
    next: {
      onNext: goNext,
      items: [
        {
          label: t('l3.aiExport'),
          labelKey: 'l3.aiExport',
          run: exportLinkAiMarkdown,
        },
        {
          label: t('p2.exportProject'),
          labelKey: 'p2.exportProject',
          run: () => openProjectExportDialog(3),
        },
      ],
    },
    isDirty: () => dirty,
    onExport: () => openProjectExportDialog(3),
  })
  openCache = shell.openCache
  installAiDropZone()
  // 超宽/竖屏两段的底部拖动条（滚动时出条、静止时出提示，见 shell/scrollrail.ts）
  createScrollRail(() => scoreEl)
  const buildTools = (): { id: string; label: string; node: HTMLElement }[] => [
    { id: 'policy', label: t('l3.autoTitle'), node: policyPanel() },
    { id: 'edit', label: t('l3.editTitle'), node: editPanel() },
    { id: 'playoff', label: t('l3.playoffTitle'), node: playbackPanel() },
  ]
  shell.setTools(buildTools())
  onLocaleChange(() => {
    shell.setTools(buildTools())
    // 路径名回退标签（P1·高/低）与起止线的「起/终」都随语言变；
    // renderAll(false) 会整层重画（含路径列表），save=false 不重复落盘
    renderAll(false)
  })
  // 切换九色主题 / 明暗：只重配仍使用主题默认色的路径，手动自定义色保持不变。
  let lastAccent = getAccent()
  let lastMode: 'light' | 'dark' = isDarkTheme() ? 'dark' : 'light'
  const syncPathTheme = (): void => {
    const accent = getAccent()
    const mode: 'light' | 'dark' = isDarkTheme() ? 'dark' : 'light'
    if ((accent === lastAccent && mode === lastMode) || !store.paths.length) {
      lastAccent = accent
      lastMode = mode
      return
    }
    // 用「切换前」的色阶判断：属于旧主题默认色的才跟随，用户自定义色不动。
    const oldRamp = themePathPalette(store.paths.length, lastAccent, lastMode)
    const ramp = themePathPalette(store.paths.length, accent, mode)
    let changed = false
    store.paths.forEach((p, i) => {
      if (!isThemeDefaultPathColor(p.color, oldRamp)) return
      p.color = ramp[i]!
      changed = true
    })
    lastAccent = accent
    lastMode = mode
    if (changed) {
      persist()
      renderAll(false)
    }
  }
  new MutationObserver(syncPathTheme).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'data-accent'],
  })

  pathPanel = document.createElement('div')
  pathPanel.className = 'lk-paths'
  document.body.appendChild(pathPanel)

  // 竖屏（底栏）与超宽（侧栏）两档：路径面板当抽屉用，默认收起来，
  // 由「路径」按钮就地展开；回到横屏/中窄那两档再摊开——那两档底栏按钮是隐藏的。
  const portraitMq = window.matchMedia('(max-aspect-ratio: 1/1)')
  let drawerMode = false
  let stowedByBand = false
  const syncPanelStow = (): void => {
    // 抽屉形态看【实际布局】而不是只看宽高比：超宽强制 topbar 后，
    // 路径按钮回到播放条/顶栏，面板必须恢复常驻，不能继续被超宽规则藏着。
    const nextDrawer = portraitMq.matches || getEffectiveLayout() === 'rail'
    if (nextDrawer === drawerMode) return
    drawerMode = nextDrawer
    if (drawerMode) {
      if (!pathPanel.hidden) {
        pathPanel.hidden = true
        stowedByBand = true
      }
    } else if (stowedByBand) {
      pathPanel.hidden = false
      stowedByBand = false
    }
  }
  syncPanelStow()
  window.addEventListener('resize', syncPanelStow)
  window.addEventListener('lumi:layout-mode', syncPanelStow)
  portraitMq.addEventListener('change', syncPanelStow)

  bar = createPlayerBar({
    shell,
    storageKey: 'lumiscore.float.link2d',
    getPlayer: () => player,
    togglePlay: () => void togglePlay(),
    seekFrac,
    nudge,
    // 底栏居中 / 侧栏功能区的「路径」：开合本页的路径抽屉
    // （原来这里靠 '.sh-topbar > .sh-menu:first-of-type' 点顶栏按钮，
    //   但顶栏第一个 div 恒为 .sh-sep，选择器永不命中，是个点了没反应的死按钮）
    action: {
      label: () => t('l3.paths'),
      run: () => {
        pathPanel.hidden = !pathPanel.hidden
      },
    },
  })
  bar.setProgress(0, store.offStart + musicDur + store.offEnd)

  applyI18n(document.body)
  hintEl.textContent = t('l3.hint')

  renderProg.show(t('l3.prog.init'))
  const ok = await prepareToolkit(xml)
  if (!ok) { renderProg.done(); return }
  renderProg.set(0.25, t('l3.prog.parse'))
  ensurePathFonts() // 字体预取与后续构建并行（挂载前转换 text→path 需要它就绪）
  // 时间/轨道（含原始 MIDI 轨匹配）与自动图必须在流式挂载前就绪
  buildTimeAndTracks(xml)
  renderProg.set(0.45, t('l3.prog.auto'))
  runAuto(store.policy)
  if (!store.paths.length) buildDefaultPathsFromAuto()
  renderProg.set(0.6, t('l3.prog.lay'))
  const mounted = await mountSvgProgressive() // 小节逐帧铺开，每批触发 scanMountedEndpoints + renderAll；完成后弹窗自动 done
  if (!mounted) {
    renderProg.done(t('l3.prog.renderFail'))
    return
  }
  bar?.setProgress(localTau, totalDur()) // 音乐时长就绪后刷新播放条总时长
  svg!.addEventListener('click', onSvgClick)
  svg!.addEventListener('pointerdown', onSvgPointerDown)
  svg!.addEventListener('dblclick', onSvgDblClick)
  svg!.addEventListener('pointermove', onErrorHover)
  svg!.addEventListener('pointerleave', hideErrorTip)
  window.addEventListener('pointerup', hideErrorTip, { passive: true })
  if (sessionStorage.getItem('lumiscore.midi')) void ensurePlayer()
  dirtyWatch = true
}
void boot()

// 装配完成上报：模块顶层求值到此全部走完。中途抛错时这两行不会执行，
// index.html 里的内联看门狗据此把「本页控件没装上」显式报出来（横幅 + 修复页签自检项），
// 而不是留下「页面看着正常、下拉全没了」的静默半初始化状态。
const reportAssembled = (
  window as unknown as { __lumiReady?: () => void }
).__lumiReady
reportAssembled?.()
