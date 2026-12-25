// ── 第三页 AI 连线数据契约（零 DOM 依赖）────────────────────────────
// 导出是一份可直接喂给 AI 的 Markdown：说明 + 完整谱面身份/端点 + 当前路径 +
// 单个 JSON 数据块。返回时允许 AI 加解释或包多个代码块，解析器只认带
// lumiscore-link-ai 标记的 JSON；裸 JSON 也接受。先校验，再由页面确认覆盖。

import { isForwardStructuralEdge, type HeadStructure } from './auto-links'

export const LINK_AI_FORMAT = 'lumiscore-link-ai'
export const LINK_AI_VERSION = 1

export interface LinkAiHead {
  id: string
  index: number
  part: number
  measure: number
  staff: number
  voice: string
  onset: number
  duration: number
  midi: number | null
  trackKey: string
  time: number | null
  x: number | null
  y: number | null
  /** 当前是否有资格作为连线端点（非休止/非 tie 延续；倚音是独立端点） */
  endpoint: boolean
  chord: boolean
  chordRootId: string | null
  grace: boolean
  graceRole: 'PRE' | 'POST' | 'BRIDGE' | 'UNKNOWN' | null
  graceMainId: string | null
  graceOrder: number
  graceGroup: string | null
}

export interface LinkAiAnchor {
  id: string
  y: number
}

export interface LinkAiPath {
  id: string
  name?: string
  trackKey: string
  color?: string
  auto: Array<[string, string]>
  manual: Array<[string, string]>
  removed?: Array<[string, string]>
  anchors?: {
    start?: LinkAiAnchor[]
    end?: LinkAiAnchor[]
  }
}

export interface LinkAiData {
  format: typeof LINK_AI_FORMAT
  version: 1
  score: {
    name: string
    /** XML 原文的稳定摘要，用于阻止把 A 谱的连线覆盖到 B 谱 */
    fingerprint: string
    noteCount: number
  }
  rules: {
    edge: string
    paths: string
    scope: string
    anchors: string
  }
  heads: LinkAiHead[]
  paths: LinkAiPath[]
}

export type LinkAiImportMode = 'replace' | 'merge'

export interface LinkAiPatch {
  format?: unknown
  version?: unknown
  score?: { fingerprint?: unknown; name?: unknown }
  mode?: unknown
  paths: unknown
  removed?: unknown
  policy?: unknown
}

export interface ParsedLinkAi {
  data: LinkAiPatch
  /** 从 Markdown 代码块或裸对象中取出的原始 JSON 文本（调试/错误提示用） */
  source: 'fenced' | 'bare'
}

export interface LinkAiValidation {
  errors: string[]
  warnings: string[]
  paths: LinkAiPath[]
  removed: Array<[string, string]>
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** 简单稳定 FNV-1a：只用于确认“是不是同一份 XML”，不承担安全校验。 */
export function scoreFingerprint(xml: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < xml.length; i++) {
    const c = xml.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0
    h2 = Math.imul(h2 + c, 0x85ebca6b) >>> 0
  }
  return `fnv2-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`
}

/** 从整份 Markdown / 单代码块 / 裸 JSON 中提取返回对象。 */
export function parseLinkAiText(text: string): ParsedLinkAi {
  const trimmed = text.trim().replace(/^\uFEFF/, '')
  if (!trimmed) throw new Error('返回内容为空')
  const candidates: string[] = []
  const fence = /```(?:json|JSON)?[ \t]*\r?\n([\s\S]*?)```/g
  let m: RegExpExecArray | null
  while ((m = fence.exec(trimmed))) {
    const body = m[1]!.trim()
    // 优先契约块；普通 JSON 代码块也接受，只要里面有 paths。
    candidates.push(body)
  }
  if (!candidates.length) {
    // AI 可能在 JSON 前后写了解释：从第一个 { 到最后一个 } 截取。
    const first = trimmed.indexOf('{')
    const last = trimmed.lastIndexOf('}')
    if (first >= 0 && last > first) candidates.push(trimmed.slice(first, last + 1))
    else candidates.push(trimmed)
  }
  const errors: string[] = []
  for (const body of candidates) {
    try {
      const value = JSON.parse(body) as unknown
      if (isRecord(value) && Array.isArray(value.paths)) return { data: value as unknown as LinkAiPatch, source: 'fenced' }
      errors.push('JSON 中缺少 paths 数组')
    } catch (err) {
      errors.push((err as Error).message)
    }
  }
  throw new Error(`没有找到可解析的 paths 数据：${errors[0] ?? '未知错误'}`)
}

export interface LinkAiHeadPosition extends HeadStructure {
  endpoint: boolean
}

function parsePair(
  v: unknown,
  noteIds: ReadonlySet<string>,
  pathId: string,
  where: string,
  positions?: ReadonlyMap<string, LinkAiHeadPosition>,
  checkDirection = true,
): [string, string] {
  if (!Array.isArray(v) || v.length !== 2 || v.some((x) => typeof x !== 'string' || !x))
    throw new Error(`${pathId} 的 ${where} 必须是两个音符 ID 组成的数组`)
  const [a, b] = v as [string, string]
  if (a === b) throw new Error(`${pathId} 存在自环：${a}`)
  for (const id of [a, b]) {
    if (!noteIds.has(id)) throw new Error(`${pathId} 的 ${where} 引用了不存在或不可连接的音符 ID：${id}`)
  }
  if (checkDirection && positions) {
    const ha = positions.get(a)
    const hb = positions.get(b)
    if (ha && hb) {
      const forward = isForwardStructuralEdge(ha, hb)
      if (!forward) throw new Error(`${pathId} 的 ${where} 存在倒流或同刻边：${a} → ${b}`)
    }
  }
  return [a, b]
}

function parseAnchors(v: unknown, pathId: string, side: 'start' | 'end'): LinkAiAnchor[] | undefined {
  if (v === undefined) return undefined
  if (!Array.isArray(v)) throw new Error(`${pathId}.anchors.${side} 必须是数组`)
  const ids = new Set<string>()
  return v.map((a, i) => {
    if (!isRecord(a) || typeof a.id !== 'string' || !a.id || typeof a.y !== 'number' || !Number.isFinite(a.y))
      throw new Error(`${pathId}.anchors.${side}[${i}] 需要字符串 id 和有限数字 y`)
    if (ids.has(a.id)) throw new Error(`${pathId} 的锚点 ID 重复：${a.id}`)
    ids.add(a.id)
    return { id: a.id, y: a.y }
  })
}

/** 校验 AI 返回；不修改当前 store。fingerprint 不一致直接报错。 */
export function validateLinkAiPatch(
  raw: LinkAiPatch,
  opts: {
    noteIds: ReadonlySet<string>
    fingerprint: string
    currentPathIds: ReadonlySet<string>
    positions?: ReadonlyMap<string, LinkAiHeadPosition>
  },
): LinkAiValidation {
  const errors: string[] = []
  const warnings: string[] = []
  if (raw.format !== undefined && raw.format !== LINK_AI_FORMAT)
    errors.push(`format 必须是 ${LINK_AI_FORMAT}`)
  if (raw.version !== undefined && raw.version !== LINK_AI_VERSION)
    errors.push(`不支持的数据版本：${String(raw.version)}`)
  const score = isRecord(raw.score) ? raw.score : null
  if (score?.fingerprint !== undefined && score.fingerprint !== opts.fingerprint)
    errors.push('这份连线数据属于另一首乐谱（score.fingerprint 不一致），已阻止覆盖')
  if (!Array.isArray(raw.paths)) errors.push('缺少 paths 数组')

  const paths: LinkAiPath[] = []
  const pathIds = new Set<string>()
  if (Array.isArray(raw.paths)) {
    raw.paths.forEach((entry, pi) => {
      try {
        if (!isRecord(entry)) throw new Error(`paths[${pi}] 必须是对象`)
        const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : `ai-${pi + 1}`
        if (pathIds.has(id)) throw new Error(`路径 ID 重复：${id}`)
        pathIds.add(id)
        if (entry.trackKey !== undefined && typeof entry.trackKey !== 'string')
          throw new Error(`${id}.trackKey 必须是字符串`)
        // merge 省略 trackKey 时由页面沿用旧路径；replace 新路径才使用 manual:id。
        const trackKey = typeof entry.trackKey === 'string' && entry.trackKey
          ? entry.trackKey
          : ''
        if (entry.name !== undefined && typeof entry.name !== 'string') throw new Error(`${id}.name 必须是字符串`)
        if (entry.color !== undefined && (typeof entry.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(entry.color)))
          throw new Error(`${id}.color 必须是 #RRGGBB`)
        const readPairs = (key: 'auto' | 'manual', required: boolean): Array<[string, string]> => {
          const value = entry[key]
          if (value === undefined && !required) return []
          if (!Array.isArray(value)) throw new Error(`${id}.${key} 必须是数组`)
          return value.map((pair) => parsePair(pair, opts.noteIds, id, key, opts.positions, true))
        }
        const auto = readPairs('auto', false)
        const manual = readPairs('manual', false)
        if (!auto.length && !manual.length) warnings.push(`${id} 没有任何音符连线`)
        const anchors = isRecord(entry.anchors) ? entry.anchors : undefined
        const start = parseAnchors(anchors?.start, id, 'start')
        const end = parseAnchors(anchors?.end, id, 'end')
        const path: LinkAiPath = {
          id, trackKey, auto, manual,
          ...(typeof entry.name === 'string' ? { name: entry.name } : {}),
          ...(typeof entry.color === 'string' ? { color: entry.color } : {}),
          ...(start !== undefined || end !== undefined ? {
            anchors: { ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) },
          } : {}),
        }
        paths.push(path)
      } catch (err) {
        errors.push((err as Error).message)
      }
    })
  }
  const removed: Array<[string, string]> = []
  if (raw.removed !== undefined) {
    if (!Array.isArray(raw.removed)) errors.push('removed 必须是数组')
    else {
      raw.removed.forEach((pair, i) => {
        try { removed.push(parsePair(pair, opts.noteIds, 'removed', `[${i}]`, opts.positions, false)) }
        catch (err) { errors.push((err as Error).message) }
      })
    }
  }
  if (raw.mode !== undefined && raw.mode !== 'replace' && raw.mode !== 'merge')
    errors.push('mode 只能是 replace 或 merge')
  if (raw.policy !== undefined) {
    if (!isRecord(raw.policy)
      || !['voice', 'voiceStable', 'staff'].includes(String(raw.policy.scope))
      || !['onset', 'release'].includes(String(raw.policy.succ)))
      errors.push('policy 必须包含合法的 scope 与 succ')
  }
  if (!errors.length && raw.mode === 'merge') {
    for (const p of paths) if (!opts.currentPathIds.has(p.id)) warnings.push(`merge 模式将新增路径 ${p.id}`)
  }
  return { errors, warnings, paths, removed }
}

export function linkAiMarkdown(data: LinkAiData, xml?: string): string {
  const json = JSON.stringify(data, null, 2)
  return `# ${data.score.name} · 第三页连线数据（LumiScore AI）

请根据下面的完整谱面端点与当前连线，修改 \`paths\`。

## 给 AI 的修改规范

1. 只使用 \`heads[].id\` 中真实存在的音符 ID，禁止编造、改写或重新编号。
2. 每条音符连线是 \`[fromNoteId, toNoteId]\`；\`from\` 必须早于 \`to\`，不能自环。普通同刻和弦音不要互连；倚音可按 \`graceGroup/graceOrder/graceMainId\` 连接相邻装饰步骤及其主音，同一步骤的和弦式倚音成员之间仍不要互连。
3. \`auto\` 与 \`manual\` 都表示最终要保留的音符连线；无法判断来源时统一写入 \`manual\`。倚音的 \`endpoint=true\`，不要因为 \`onset\` 相同就删除其步骤边。
4. 一条路径通常对应一个 MIDI 轨/声部。不要为了“每音一路”随意拆分路径，除非用户明确要求。
5. \`heads\` 已包含 measure/onset/midi/trackKey/time/x/y 及倚音结构；优先参考 \`trackKey\`、时间、装饰步骤和音高，不要仅凭数组顺序猜测。
6. 首尾锚点通常不需要修改：省略 \`anchors\` 时，导入会保留现有锚点并按新边重算自动侧。只有明确知道自己在做什么时才返回 \`anchors.start/end\`。
7. 返回时请原样保留 \`format\`、\`version\`、\`score.fingerprint\`，并把**完整 JSON** 放在一个 \`\`\`json 代码块中。可以在代码块外写简短说明。
8. 默认 \`mode: "replace"\`：返回的 paths 会替换当前全部路径。若只想补充/修改部分路径，设 \`mode: "merge"\`，未列出的路径保留。
9. 不要返回 MusicXML、MIDI 或虚构坐标；本接口只更新第三页连线，不修改乐谱本身。

## 当前数据

\`\`\`json
${json}
\`\`\`

${xml ? `## 完整 MusicXML（仅供核对，不需要原样返回）

\`\`\`xml
${xml}
\`\`\`
` : ''}`
}
