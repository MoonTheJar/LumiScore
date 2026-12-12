// 工程文件（.zip）导出：第二、三、五页共用。
// 完整工程包 = 声明 README（时间戳/偏好/已下载资源重下链接）+ 乐谱 XML/MIDI + 逐页累积数据 md
// + 机器可读 project.json（导入还原用，含会话数据/本机偏好/3D 场景设置/资源清单）。
// 用户可自由勾选导出内容。弹窗复用第五页导出弹窗的 .ex-* 样式（见 shell/export-shell.ts）。
import { zipSync, strToU8 } from 'fflate'
import { buildExportShell, cycleTextButton, h } from './export-shell'
import { t } from './i18n'
import { hideUiSurface, showUiSurface } from './ui-mode'
import {
  PROJECT_FILE,
  SURF_KEY,
  collectProjectState,
  type ProjectState,
} from './project-state'
import { buildProjectIdMap, computeSvgBinding } from '../shared/id-map'
import {
  buildProjectManifest,
  encodeManifest,
} from '../shared/project-integrity'
import { ensureResourceMeta, getStored } from '../shared/resource-manager'
import { SOUNDFONT_ATTRIBUTION } from '../shared/soundfont-urls'
import { loadSymbolEdits } from '../shared/symbol-text'

/** 音色：不保存 / 外链重下（默认）/ 打包音色（CC-BY 允许，附署名） */
export type SoundfontExportMode = 'none' | 'links' | 'bundle'
/** 谱面视觉：编辑态（回来拉引擎重排）/ SVG（冻结 pathSvg，绑定进 id-map） */
export type ScoreExportMode = 'editable' | 'svg'

export interface ProjectExportSelection {
  includeOrigMidi: boolean
  includeMidi: boolean
  includeXml: boolean
  /** 逐页累积数据 md（config/*.md） */
  includeConfig: boolean
  /** 本机偏好 + 3D 场景设置（project.json prefs/surf + README 偏好摘要） */
  includePrefs: boolean
  /** 第五页「工具 ▾ → 相机」状态（project.json cam：模式/视角/居中参数） */
  includeCam: boolean
  /** 第五页「工具 ▾ → 时间」设置（project.json time：首尾留白/音画对齐） */
  includeTime: boolean
  /** 音色（原「资源清单 + 音色本体」两个复选框合并成的三态循环） */
  soundfont: SoundfontExportMode
  /** 音轨偏好（project.json trackPrefs：音色/音量/静音/自定义轨名） */
  trackPrefs: boolean
  /** 谱面视觉：第二页导出固定编辑态；其他页可选 SVG */
  scoreMode: ScoreExportMode
  /** SVG 模式下附带 score.text.json（外部工具/手工恢复存档；正常导入不消费，避免在冻结 SVG 上重复应用） */
  textFallback: boolean
}

/** 文件名基名：曲名去掉非法字符 */
export function exportBaseName(): string {
  const raw = sessionStorage.getItem('lumiscore.name')?.trim() || 'score'
  const clean = raw.replace(/[\\/:*?"<>|]+/g, '_').trim()
  return clean || 'score'
}

/** base64（可带 dataURL 前缀）→ 二进制 */
function b64ToBytes(b64: string): Uint8Array {
  const pure = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64
  const bin = atob(pure)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

function read(key: string): string | null {
  try {
    return sessionStorage.getItem(key)
  } catch {
    return null
  }
}
function readLS(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function prettyJson(raw: string | null): string {
  if (!raw) return '（无）'
  try {
    return `\`\`\`json\n${JSON.stringify(JSON.parse(raw), null, 2)}\n\`\`\``
  } catch {
    return `\`\`\`\n${raw}\n\`\`\``
  }
}

function bytesLen(raw: string | null): number {
  if (!raw) return 0
  try {
    return b64ToBytes(raw).length
  } catch {
    return 0
  }
}

// ── 逐页数据段（每段一个步骤；导出第 N 页文件时累积 1..N，满足「含上一页信息」） ──
function section1(eff: ProjectExportSelection): string {
  const name = read('lumiscore.name') || '未命名'
  const midi = eff.includeMidi ? read('lumiscore.midi') : null
  const orig = eff.includeOrigMidi ? read('lumiscore.midiOrig') : null
  const xml = eff.includeXml ? read('lumiscore.xml') || '' : ''
  return `## 第 1 步 · 导入

- 曲名：${name}
- MusicXML：${xml ? `${new Blob([xml]).size} 字节` : '无'}
- 标准 MIDI：${midi ? `${bytesLen(midi)} 字节` : '无'}
- 原始 MIDI：${orig ? `${bytesLen(orig)} 字节` : '无（导入源未附带原始 MIDI）'}
- 符号编辑（lumiscore.symbolEdits）：${read('lumiscore.symbolEdits') ? '已记录' : '无'}
`
}

function section2(): string {
  return `## 第 2 步 · 2D 谱面排版

### 排版参数（lumiscore.layout）
${prettyJson(read('lumiscore.layout'))}

### 谱面标题覆盖（lumiscore.scoreMeta）
${prettyJson(read('lumiscore.scoreMeta'))}

### 符号视觉编辑（lumiscore.symbolEdits）
${prettyJson(read('lumiscore.symbolEdits'))}
`
}

function section3(): string {
  const links = read('lumiscore.links')
  let summary = '（无）'
  try {
    const o = links ? JSON.parse(links) : null
    if (o && Array.isArray(o.paths)) {
      const paths = o.paths as Array<Record<string, unknown>>
      const rows = paths.map((p, i) => {
        const name = (p.name as string) || `路径 ${i + 1}`
        const color = (p.color as string) || '默认'
        const track = (p.trackKey as string) || '未绑定'
        const ay = `起 ${p.ayStart ?? '默认'} / 终 ${p.ayEnd ?? '默认'}`
        return `| ${i + 1} | ${name} | ${track} | ${color} | ${ay} |`
      })
      summary = [
        '| # | 名称 | 音轨 | 颜色 | 首尾锚点 |',
        '| --- | --- | --- | --- | --- |',
        ...rows,
      ].join('\n')
    }
  } catch {
    summary = '（解析失败，原始数据见下方）'
  }
  return `## 第 3 步 · 音轨连线

### 路径概览
${summary}

### 原始数据（lumiscore.links）
${prettyJson(links)}
`
}

function section4(): string {
  return `## 第 4 步 · 3D 轨迹配置

### 轨迹形状（lumiscore.trajShape）
${prettyJson(read('lumiscore.trajShape'))}
`
}

function section5(eff: ProjectExportSelection): string {
  const surfRaw = eff.includePrefs ? readLS(SURF_KEY) : null
  return `## 第 5 步 · 3D 预览与导出

### 3D 场景设置（lumiscore.surf3d：球体/拖尾/光照/发光/起终点线/辅助线等）
${prettyJson(surfRaw)}

### 第三页路径在 3D 中的落地（lumiscore.links）
${prettyJson(read('lumiscore.links'))}
`
}

const SECTION: Record<number, (eff: ProjectExportSelection) => string> = {
  1: section1,
  2: () => section2(),
  3: () => section3(),
  4: () => section4(),
  5: section5,
}

const STEP_NAME: Record<number, string> = {
  1: '1-import',
  2: '2-layout',
  3: '3-links',
  4: '4-scene',
  5: '5-preview',
}

/** 第 step 页的累积数据 md：包含 1..step 全部段落（「哪一页保存的含上一页信息」） */
function cumulativeMd(step: number, eff: ProjectExportSelection): string {
  const parts = [`# ${exportBaseName()} · 工程数据（截至第 ${step} 步）`, '']
  for (let s = 1; s <= step; s++) {
    const fn = SECTION[s]
    if (fn) parts.push(fn(eff))
  }
  parts.push('> 机器可读完整状态见 `project.json`（导入工程时由它还原）。')
  return parts.join('\n\n')
}

const PREF_LABEL: Record<string, string> = {
  'lumiscore.theme': '主题（light/dark/system）',
  'lumiscore.motion': '动效（reduced/full）',
  'lumiscore.accent': '强调色',
  'lumiscore.locale': '语言',
  'lumiscore.playOriginal': '播放原始 MIDI',
  'lumiscore.autoSoundfont': '自动下载音色',
  'lumiscore.autoPoll': '自动轮询镜像',
  'lumiscore.downloadMirror': '下载镜像序号',
  'lumiscore.volume': '音量',
  'lumiscore.speed': '播放速度',
  'lumiscore.trailPct': '拖尾长度 %',
  'lumiscore.avOffset': '音画对齐（秒）',
  'lumiscore.svgTextToPath': 'SVG 文字导出（1=转轮廓，0=保留文字）',
}

/** 组装时派生的有效选择（三态音色 → 旧的两个布尔） */
type EffSel = ProjectExportSelection & {
  includeResources: boolean
  includeTrackPrefs: boolean
  includeSoundfontFiles: boolean
  scoreSvg: boolean
}

/** 声明 README：项目信息 + 时间戳 + 偏好摘要 + 已下载资源重下链接 + 目录 + 导入说明 */
function readmeMd(step: number, eff: EffSel, state: ProjectState): string {
  const base = exportBaseName()
  const entries: string[] = []
  if (eff.includeXml) entries.push('lumiscore.xml                MusicXML 乐谱')
  if (eff.includeMidi) entries.push('lumiscore.midi               标准 MIDI')
  if (eff.includeOrigMidi) entries.push('lumiscore.orig.mid          原始 MIDI')
  entries.push('id-map.json              XML/MIDI ID 映射')
  if (eff.scoreSvg) {
    entries.push('score.svg                冻结谱面（text→path，绑定校验见 id-map.json svg 字段）')
    if (eff.textFallback) entries.push('score.text.json          外部文字恢复存档（仅供外部工具/手工恢复，导入不重复应用）')
  }
  entries.push('manifest.json           核心文件 SHA-256 清单')
  entries.push(`${PROJECT_FILE}           机器可读配置（导入还原用）`)
  if (eff.includeConfig) entries.push('config/                 逐页累积数据说明（Markdown）')
  if (state.soundfontAttribution) entries.push('soundfonts/             音色文件本体（CC-BY 3.0，署名见 ATTRIBUTION.txt）')
  entries.push('README.md               本文件')

  const prefLines: string[] = []
  if (eff.includePrefs) {
    for (const [k, label] of Object.entries(PREF_LABEL)) {
      const v = state.prefs[k]
      if (v !== undefined) prefLines.push(`- ${label}：\`${v}\``)
    }
  }

  const resLines: string[] = []
  if (eff.includeResources && state.resources.length) {
    resLines.push('| 类别 | 名称 | 大小 | 重下链接 |', '| --- | --- | --- | --- |')
    for (const r of state.resources) {
      const size = r.bytes ? `${(r.bytes / 1024 / 1024).toFixed(2)} MB` : '—'
      const link = r.url ? `[下载](${r.url})` : '程序自动管理'
      resLines.push(`| ${r.category} | ${r.name || r.id} | ${size} | ${link} |`)
    }
    resLines.push('', '> 音色库：FluidR3_GM by Frank Wen（CC-BY 3.0）；贴图：Poly Haven（CC0）。')
    if (state.soundfontAttribution) resLines.push('> 本包已含音色文件本体（soundfonts/），导入时自动还原，无需重下。')
  }

  const trackLines: string[] = []
  if (eff.includeTrackPrefs && state.trackPrefs && Object.keys(state.trackPrefs).length) {
    trackLines.push('| 轨 | 自定义名 | 音色 | 音量 | 静音 |', '| --- | --- | --- | --- | --- |')
    const soundLabel = (k?: string, sf?: string): string =>
      k === 'online' ? (sf ?? '在线') : k === 'pianoSample' ? '本地钢琴采样' : k === 'synth' ? '合成器' : '自动'
    for (const [key, p] of Object.entries(state.trackPrefs)) {
      trackLines.push(`| ${key} | ${p.name ?? '—'} | ${soundLabel(p.sound?.kind, p.sound?.sfName)} | ${p.volume !== undefined ? `${Math.round(p.volume * 100)}%` : '100%'} | ${p.muted ? '是' : '否'} |`)
    }
  }

  return `# ${base} · 星跃谱工程文件

- 应用：${state.app}
- 导出时间：${state.exportedAt}
- 导出时所在步骤：第 ${step} 步
- 工程格式版本：${state.version}

## 目录

\`\`\`
${entries.join('\n')}
\`\`\`

${prefLines.length ? `## 本机偏好\n\n${prefLines.join('\n')}\n` : ''}
${trackLines.length ? `## 音轨偏好\n\n${trackLines.join('\n')}\n` : ''}
${resLines.length ? `## 已下载资源（可一键重下）\n\n${resLines.join('\n')}\n` : ''}
## 导入说明

- 在星跃谱「导入」页直接拖入本 \`.zip\`，会先校验核心文件 SHA-256、ID 映射、参数语法与引用 ID，再确认导入。
- \`lumiscore.xml\`、\`lumiscore.midi\`、\`id-map.json\` 是核心文件；任一被改动会导致校验失败。${eff.scoreSvg ? '\n- \`score.svg\` 与 \`id-map.json\` 的 \`svg\` 绑定（符头 ID 摘要）必须一致：不一致会阻断导入；缺少绑定信息时默认不采用该 SVG 并重新渲染，只有在导入窗口手动勾选「兼容采用未校验谱面」后才会使用，且其画面与坐标可能未通过一致性校验。' : ''}
- \`lumiscore.links.json\` 与 \`config/\` 属于可编辑参数，只要 JSON/参数合法且引用 ID 仍存在于 \`id-map.json\` 即可导入。
- \`score.text.json\`（如有）是**外部文字恢复存档**，记录文字覆盖、自由文字和字体；正常导入不读取它，也不会在已冻结的 \`score.svg\` 上重复应用。完整编辑状态以 \`project.json\` 中的 \`lumiscore.symbolEdits\` 为准。
- 3D 场景设置、相机与时间参数随 \`project.json\` 保存；偏好会询问是否创建为独立「导入偏好」配置。
- ${eff.includeSoundfontFiles ? '音色文件本体已打包进 soundfonts/（CC-BY 3.0），导入时自动还原；贴图仍按上表链接重下。' : eff.includeResources ? '资源（音色/贴图）不打包进 zip，按上表链接重下即可。' : '本包未记录资源清单，音色/贴图由程序按需自动获取。'}
`
}

/** 组装 ZIP v2：核心三文件独立存放并计算 SHA-256，后续页面参数保持可编辑。 */
export async function buildProjectZip(step: number, sel: ProjectExportSelection): Promise<Uint8Array> {
  // 直接调用 buildProjectZip 的导出路径（不经过下载按钮）也要拿到尚未
  // 走完 800ms 防抖的相机/场景状态；同步事件会立即写盘。
  window.dispatchEvent(new Event('lumi:flush-state'))
  const files: Record<string, Uint8Array> = {}
  const xml = read('lumiscore.xml')
  const midi = read('lumiscore.midi')
  const orig = read('lumiscore.midiOrig')
  const links = read('lumiscore.links')
  if (!xml || !midi) throw new Error('ZIP v2 需要完整的 MusicXML 与标准 MIDI 核心文件')

  // SVG 模式要求第三页已冻结 pathSvg；没有就静默回退编辑态（数据都在，不至于导不出来）
  const pathSvg = read('lumiscore.pathSvg')
  const scoreSvg = sel.scoreMode === 'svg' && !!pathSvg

  const eff: EffSel = {
    ...sel,
    includeXml: true,
    includeMidi: true,
    includeOrigMidi: sel.includeOrigMidi && !!orig,
    includeResources: sel.soundfont !== 'none',
    includeTrackPrefs: sel.trackPrefs,
    includeSoundfontFiles: sel.soundfont === 'bundle',
    scoreSvg,
  }

  files['lumiscore.xml'] = strToU8(xml)
  files['lumiscore.midi'] = b64ToBytes(midi)
  if (links) files['lumiscore.links.json'] = strToU8(links)
  if (eff.includeOrigMidi && orig) files['lumiscore.orig.mid'] = b64ToBytes(orig)
  const idMap = buildProjectIdMap(xml, midi, links)
  if (scoreSvg) {
    // 冻结谱面单独成文件（project.json 塞几 MB SVG 会撑爆 sessionStorage 镜像），
    // 符头 id 摘要写进 id-map.json：导入回来先对账，对不上宁可重渲染也不乱点亮。
    idMap.svg = await computeSvgBinding(pathSvg!)
    files['score.svg'] = strToU8(pathSvg!)
    if (sel.textFallback) {
      const edits = loadSymbolEdits()
      files['score.text.json'] = strToU8(JSON.stringify({
        v: 1,
        purpose: 'external-text-recovery-only',
        warning: 'Not consumed by project import. Use project.json lumiscore.symbolEdits for normal restore; do not reapply over frozen score.svg.',
        overrides: edits?.x ?? {},
        freeTexts: edits?.f ?? [],
        fonts: edits?.fb ?? {},
      }, null, 2))
    }
  }
  files['id-map.json'] = strToU8(JSON.stringify(idMap, null, 2))
  files['manifest.json'] = encodeManifest(await buildProjectManifest(files))

  // 资源清单以权威 IndexedDB 为准：先合并元数据再收集（localStorage 只是缓存）
  await ensureResourceMeta()
  const state = collectProjectState(step, {
    prefs: eff.includePrefs,
    resources: eff.includeResources,
    cam: eff.includeCam,
    time: eff.includeTime,
    trackPrefs: eff.includeTrackPrefs,
  })
  for (const key of ['lumiscore.xml', 'lumiscore.midi', 'lumiscore.midiOrig', 'lumiscore.links', ...(scoreSvg ? (['lumiscore.pathSvg'] as const) : [])])
    delete state.session[key]

  // 音色文件本体（可选）：CC-BY 3.0 允许再分发，署名随包三重保险——
  // project.json（与 trackPrefs 同文件）、soundfonts/ATTRIBUTION.txt、README。
  let bundledSoundfonts = 0
  if (eff.includeSoundfontFiles) {
    for (const r of state.resources) {
      if (r.category !== 'soundfont') continue
      const text = await getStored(r.id)
      if (typeof text !== 'string' || !text) continue
      files[`soundfonts/${r.id}-mp3.js`] = strToU8(text)
      bundledSoundfonts++
    }
    if (bundledSoundfonts > 0) {
      files['soundfonts/ATTRIBUTION.txt'] = strToU8(SOUNDFONT_ATTRIBUTION + '\n')
      state.soundfontAttribution = SOUNDFONT_ATTRIBUTION
    }
  }

  files[PROJECT_FILE] = strToU8(JSON.stringify(state, null, 2))

  if (eff.includeConfig) {
    for (let s = 1; s <= step; s++)
      files[`config/${STEP_NAME[s]}.md`] = strToU8(cumulativeMd(s, eff))
  }
  files['README.md'] = strToU8(readmeMd(step, eff, state))
  return zipSync(files, { level: 6 })
}

/** 生成并下载 zip */
export async function downloadProjectZip(
  step: number,
  sel: ProjectExportSelection,
): Promise<void> {
  window.dispatchEvent(new Event('lumi:flush-state'))
  const data = await buildProjectZip(step, sel)
  const blob = new Blob([data as unknown as BlobPart], { type: 'application/zip' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${exportBaseName()}.zip`
  a.style.display = 'none'
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

const ICON_PROJECT =
  '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 7.5a2 2 0 0 1 2-2h3.2l2 2.2h7.8a2 2 0 0 1 2 2v8.8a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2z"/><path d="M8 12.5h8M8 15.8h5"/></svg>'
const ICON_VIDEO =
  '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5.5" width="14" height="13" rx="2.5"/><path d="M16.5 10l5-3v10l-5-3z"/></svg>'

let projectModal: HTMLElement | null = null
/** 上一实例的收尾（移除 Esc 监听等），重开前先清干净，避免监听泄漏 */
let closeProjectModal: (() => void) | null = null

/**
 * 第二 / 三 / 五页的导出弹窗：观感与第五页导出弹窗一致。
 * 只有「工程文件」可用，视频项禁用并标注「不支持」。
 */
/** 第二页独立 SVG 导出选项 */
export interface SvgExportOptions {
  /** true=文字转字形轮廓（跨机一致）；false=保留 <text>（可继续编辑文字） */
  textToPath: boolean
}

const SVG_TEXT_MODE_KEY = 'lumiscore.svgTextToPath'

/** 读取上次的 SVG 文字处理偏好；默认转轮廓（交付优先） */
export function readSvgTextToPathPref(): boolean {
  try {
    return localStorage.getItem(SVG_TEXT_MODE_KEY) !== '0'
  } catch {
    return true
  }
}
function writeSvgTextToPathPref(v: boolean): void {
  try {
    localStorage.setItem(SVG_TEXT_MODE_KEY, v ? '1' : '0')
  } catch {
    /* 隐私模式下仅本次生效 */
  }
}

export function openProjectExportDialog(
  step: number,
  opts: {
    /** 第二页：SVG 是独立导出格式，不与 ZIP 的“谱面视觉”选项混用 */
    svgExport?: (options: SvgExportOptions) => void | Promise<void>
  } = {},
): void {
  let svgTextToPath = readSvgTextToPathPref()
  closeProjectModal?.()
  const sel: ProjectExportSelection = {
    includeOrigMidi: true,
    includeMidi: true,
    includeXml: true,
    includeConfig: true,
    includePrefs: true,
    includeCam: true,
    includeTime: true,
    soundfont: 'links',
    trackPrefs: true,
    scoreMode: 'editable',
    textFallback: true,
  }

  const { wrap, body, closeBtn, cancelBtn, exportBtn, progWrap, progFill, progNote } = buildExportShell()

  const left = h('div', 'ex-left')
  const kindLabel = h('div', 'ex-sec-label')
  kindLabel.textContent = t('ex.options')

  const kindList = h('div', 'ex-kinds')
  let format: 'project' | 'svg' = 'project'
  const projectKind = h('button', `ex-kind${opts.svgExport ? '' : ' ex-kind--on'}`)
  projectKind.type = 'button'
  projectKind.innerHTML = `<span class="ex-kind__icon">${ICON_PROJECT}</span><span>${t('ex.kind.project')}</span>`
  const svgKind = opts.svgExport ? h('button', 'ex-kind ex-kind--on') : null
  if (svgKind) {
    svgKind.type = 'button'
    svgKind.innerHTML = `<span class="ex-kind__icon">${ICON_PROJECT}</span><span>${t('ex.kind.svg')}</span>`
  }
  const videoKind = h('button', 'ex-kind ex-kind--off')
  videoKind.type = 'button'
  videoKind.disabled = true
  videoKind.innerHTML = `<span class="ex-kind__icon">${ICON_VIDEO}</span><span>${t('ex.kind.video')}</span><span class="ex-kind__tag">${t('ex.unsupportedShort')}</span>`
  kindList.append(projectKind, ...(svgKind ? [svgKind] : []), videoKind)

  const descLabel = h('div', 'ex-sec-label')
  descLabel.textContent = t('ex.about')
  const desc = h('div', 'ex-desc')
  const prevLabel = h('div', 'ex-sec-label')
  prevLabel.textContent = t('ex.contentTitle')
  const prevBox = h('div', 'ex-preview')
  const prevPh = h('div', 'ex-preview__ph')
  prevBox.append(prevPh)
  left.append(kindLabel, kindList, descLabel, desc, prevLabel, prevBox)

  const right = h('div', 'ex-right')
  const settings = buildSettings()
  right.append(settings)

  // SVG 专属选项：文字转轮廓（跨机一致）/ 保留文字（可继续编辑）。
  // 只在选中 SVG 格式时显示；选择会记住，下次导出沿用。
  const svgOptions = h('div', 'ex-form')
  const svgTextRow = h('div', 'ex-row')
  const svgTextLabel = h('span', 'ex-row__label')
  svgTextLabel.textContent = t('ex.svg.textMode')
  const svgTextBtn = cycleTextButton(
    [
      { value: 'path' as const, label: t('ex.svg.textPath') },
      { value: 'text' as const, label: t('ex.svg.textKeep') },
    ],
    svgTextToPath ? 'path' : 'text',
    (v) => {
      svgTextToPath = v === 'path'
      writeSvgTextToPathPref(svgTextToPath)
    },
  )
  svgTextRow.append(svgTextLabel, svgTextBtn)
  const svgTextNote = h('div', 'ex-note')
  svgTextNote.textContent = t('ex.svg.textNote')
  svgOptions.append(svgTextRow, svgTextNote)
  right.append(svgOptions)

  function paintFormat(next: 'project' | 'svg'): void {
    format = next
    projectKind.classList.toggle('ex-kind--on', next === 'project')
    svgKind?.classList.toggle('ex-kind--on', next === 'svg')
    desc.textContent = next === 'svg' ? t('ex.svgDesc') : t('ex.projectDesc')
    prevPh.textContent = next === 'svg' ? t('ex.svgPreview') : t('ex.projectPreview')
    settings.hidden = next === 'svg'
    svgOptions.hidden = next !== 'svg'
    exportBtn.textContent = next === 'svg' ? t('p2.exportSvg') : t('ex.export')
  }
  projectKind.addEventListener('click', () => paintFormat('project'))
  svgKind?.addEventListener('click', () => paintFormat('svg'))

  body.append(left, right)

  function close(): void {
    document.removeEventListener('keydown', onKey)
    if (projectModal === wrap) projectModal = null
    if (closeProjectModal === close) closeProjectModal = null
    hideUiSurface(wrap)
    wrap.remove()
  }
  function onKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
  }
  document.addEventListener('keydown', onKey)
  closeBtn.addEventListener('click', close)
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap) close()
  })
  cancelBtn.addEventListener('click', close)

  function buildSettings(): HTMLElement {
    const box = h('div', 'ex-form')
    const secFormat = h('div', 'ex-sec-label')
    secFormat.textContent = t('ex.sec.format')
    const r1 = h('div', 'ex-row')
    const l1 = h('span', 'ex-row__label')
    l1.textContent = t('ex.row.projectFormat')
    const v1 = h('div', 'ex-select')
    v1.textContent = 'ZIP · 工程包'
    r1.append(l1, v1)
    const secContent = h('div', 'ex-sec-label')
    secContent.textContent = t('ex.sec.content')
    box.append(secFormat, r1, secContent)

    const items: Array<{ key: keyof ProjectExportSelection; labelKey: string; supported: boolean }> = [
      { key: 'includeXml', labelKey: 'ex.inc.xml', supported: !!read('lumiscore.xml') },
      { key: 'includeMidi', labelKey: 'ex.inc.midi', supported: !!read('lumiscore.midi') },
      { key: 'includeOrigMidi', labelKey: 'ex.inc.origMidi', supported: !!read('lumiscore.midiOrig') },
      { key: 'includeConfig', labelKey: 'ex.inc.config', supported: true },
      { key: 'includePrefs', labelKey: 'ex.inc.prefs', supported: true },
      { key: 'includeCam', labelKey: 'ex.inc.cam', supported: true },
      { key: 'includeTime', labelKey: 'ex.inc.time', supported: true },
    ]
    for (const it of items) {
      const core = it.key === 'includeXml' || it.key === 'includeMidi'
      const lab = h('label', 'ex-check' + (it.supported ? '' : ' ex-check--off'))
      const input = h('input') as HTMLInputElement
      input.type = 'checkbox'
      input.checked = core ? it.supported : sel[it.key] as boolean && it.supported
      input.disabled = !it.supported || core
      input.addEventListener('change', () => {
        sel[it.key] = input.checked as never
      })
      const span = h('span')
      span.textContent = `${t(it.labelKey)}${core ? t('ex.coreRequired') : it.supported ? '' : t('ex.unsupported')}`
      lab.append(input, span)
      box.append(lab)
    }

    // 互斥组用循环文字按钮（点一下切一档），比一串复选框自洽：
    // 音色三态 / 音轨偏好两态 / 谱面视觉两态 / 文字回退两态
    const cycleRow = (labelKey: string, ctl: HTMLElement): void => {
      const r = h('div', 'ex-row')
      const s = h('span', 'ex-row__label')
      s.textContent = t(labelKey)
      r.append(s, ctl)
      box.append(r)
    }
    cycleRow('ex.row.soundfont', cycleTextButton(
      [
        { value: 'none' as const, label: t('ex.sf.none') },
        { value: 'links' as const, label: t('ex.sf.links') },
        { value: 'bundle' as const, label: t('ex.sf.bundle') },
      ],
      sel.soundfont,
      (v) => (sel.soundfont = v),
    ))
    cycleRow('ex.row.trackPrefs', cycleTextButton(
      [
        { value: 'on' as const, label: t('ex.tp.on') },
        { value: 'off' as const, label: t('ex.tp.off') },
      ],
      sel.trackPrefs ? 'on' : 'off',
      (v) => (sel.trackPrefs = v === 'on'),
    ))
    // 第二页回来必须拉引擎重排继续编辑，SVG（text→path）导出去编辑不了，锁编辑态；
    // 其他页还要去过第三页冻结出 pathSvg 才有 SVG 可选。
    const hasSvg = !!read('lumiscore.pathSvg')
    const fbBtn = cycleTextButton(
      [
        { value: 'on' as const, label: t('ex.tf.on') },
        { value: 'off' as const, label: t('ex.tf.off') },
      ],
      sel.textFallback ? 'on' : 'off',
      (v) => (sel.textFallback = v === 'on'),
    )
    fbBtn.classList.toggle('ex-cycle--off', sel.scoreMode !== 'svg')
    cycleRow('ex.row.scoreMode', step === 2 || !hasSvg
      ? cycleTextButton([{ value: 'editable' as const, label: t('ex.score.editable') }], 'editable', () => undefined, true)
      : cycleTextButton(
          [
            { value: 'editable' as const, label: t('ex.score.editable') },
            { value: 'svg' as const, label: t('ex.score.svg') },
          ],
          sel.scoreMode,
          (v) => {
            sel.scoreMode = v
            fbBtn.classList.toggle('ex-cycle--off', v !== 'svg')
          },
        ))
    cycleRow('ex.row.textFb', fbBtn)

    const note = h('div', 'ex-note')
    note.textContent = t('ex.projectNote')
    box.append(note)
    return box
  }

  paintFormat(opts.svgExport ? 'svg' : 'project')

  exportBtn.addEventListener('click', async () => {
    exportBtn.disabled = true
    progWrap.hidden = false
    progFill.style.width = '10%'
    progNote.textContent = format === 'svg' ? t('p2.exportSvg') : t('ex.gatherProject')
    try {
      if (format === 'svg' && opts.svgExport) await opts.svgExport({ textToPath: svgTextToPath })
      else await downloadProjectZip(step, sel)
      progFill.style.width = '100%'
      progNote.textContent = format === 'svg' ? t('ex.svgDone') : t('ex.done')
      setTimeout(close, 900)
    } catch (err) {
      progFill.style.width = '0%'
      progNote.textContent = format === 'svg'
        ? t('ex.svgFail', { msg: (err as Error)?.message || String(err) })
        : t('ex.failed', { msg: (err as Error)?.message || String(err) })
      exportBtn.disabled = false
    }
  })

  projectModal = wrap
  closeProjectModal = close
  document.body.append(wrap)
  showUiSurface(wrap)
  exportBtn.focus()
}