import { alignHeadsToEvents } from '../score/midiAlign'
import { parseMidiEvents, type PlayEvent } from '../score/midiEvents'
import { parseXmlHeads, type XmlHead } from './auto-links'
import { sha256Bytes } from './project-integrity'

export interface IdMapHead {
  id: string
  index: number
  part: number
  measure: number
  staff: number
  voice: string
  onset: number
  dur: number
  midi: number | null
  kind: 'rest' | 'grace' | 'tie' | 'sound'
  time: number | null
  eventIndex: number | null
}

/** 冻结谱面 SVG（score.svg / lumiscore.pathSvg）与 ID 映射的绑定：符头 id 集合摘要 */
export interface SvgBinding {
  a: 'sha256-noteids'
  n: number
  h: string
}

export interface ProjectIdMap {
  v: 1
  algo: 'xml-midi-align-v1'
  heads: IdMapHead[]
  nodeIds: string[]
  svg?: SvgBinding
  stats: {
    heads: number
    sounding: number
    matched: number
    midiEvents: number
  }
}

interface LinkPath {
  id?: unknown
  auto?: unknown
  manual?: unknown
}

function isSounding(head: XmlHead): boolean {
  return !head.rest && !head.tieCont && !head.grace && head.midi !== null && !!head.noteId
}

function headKind(head: XmlHead): IdMapHead['kind'] {
  if (head.rest) return 'rest'
  if (head.grace) return 'grace'
  if (head.tieCont) return 'tie'
  return 'sound'
}

function matchEventIndexes(
  heads: XmlHead[],
  events: PlayEvent[],
  times: ReadonlyMap<string, number>,
): Map<string, number> {
  const used = new Set<number>()
  const out = new Map<string, number>()
  for (const head of heads) {
    const time = times.get(head.noteId)
    if (time === undefined || head.midi === null) continue
    let best = -1
    let bestDist = Infinity
    for (let i = 0; i < events.length; i++) {
      if (used.has(i)) continue
      const event = events[i]!
      if (event.midi !== head.midi) continue
      const dist = Math.abs(event.time - time)
      if (dist < bestDist) {
        best = i
        bestDist = dist
      }
    }
    if (best >= 0 && bestDist <= 0.001) {
      used.add(best)
      out.set(head.noteId, best)
    }
  }
  return out
}

export function buildProjectIdMap(xml: string, midiB64: string | null, linksRaw?: string | null): ProjectIdMap {
  const heads = parseXmlHeads(xml)
  const events = parseMidiEvents(midiB64)
  const sounding = heads.filter(isSounding)
  const times = alignHeadsToEvents(sounding, events)
  const eventIndexes = matchEventIndexes(sounding, events, times)
  const nodeIds = heads.map((head) => head.noteId).filter(Boolean)

  // links 不进入核心映射内容：它属于可编辑的第三页参数，只在导入时校验 ID。
  // 这里解析一次是为了让生成器尽早暴露损坏 JSON，而不是等到导入后才失败。
  if (linksRaw) {
    const links = JSON.parse(linksRaw) as { paths?: LinkPath[] }
    if (!Array.isArray(links.paths)) throw new Error('lumiscore.links 缺少 paths 数组')
  }

  return {
    v: 1,
    algo: 'xml-midi-align-v1',
    heads: heads.map((head, index) => ({
      id: head.noteId,
      index,
      part: head.part,
      measure: head.measure,
      staff: head.staff,
      voice: head.voice,
      onset: head.onset,
      dur: head.dur,
      midi: head.midi,
      kind: headKind(head),
      time: times.get(head.noteId) ?? null,
      eventIndex: eventIndexes.get(head.noteId) ?? null,
    })),
    nodeIds,
    stats: {
      heads: heads.length,
      sounding: sounding.length,
      matched: times.size,
      midiEvents: events.length,
    },
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort())
      out[key] = canonical((value as Record<string, unknown>)[key])
    return out
  }
  return value
}

export function sameIdMap(a: ProjectIdMap, b: ProjectIdMap): boolean {
  // svg 绑定是对账之外的附加声明（重建结果不含它），比较核心内容时剥离
  const strip = (m: ProjectIdMap): Omit<ProjectIdMap, 'svg'> => {
    const { svg: _drop, ...rest } = m
    return rest
  }
  return JSON.stringify(canonical(strip(a))) === JSON.stringify(canonical(strip(b)))
}

/** 从冻结谱面 SVG 提取符头 id 集合并摘要；Verovio 把 XML <note id> 原样带到 g.note@id */
export async function computeSvgBinding(svgText: string): Promise<SvgBinding> {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml')
  if (doc.querySelector('parsererror')) throw new Error('score.svg 不是合法 SVG')
  const ids = Array.from(doc.querySelectorAll('g.note[id]')).map((g) => g.id)
  const digest = await sha256Bytes(new TextEncoder().encode(ids.join('\n')))
  return { a: 'sha256-noteids', n: ids.length, h: digest }
}

export interface IdMapValidation {
  errors: string[]
  warnings: string[]
  map: ProjectIdMap | null
}

export function validateProjectIdMap(
  raw: string,
  xml: string,
  midiB64: string | null,
  linksRaw?: string | null,
  svgBinding?: SvgBinding | null,
): IdMapValidation {
  const errors: string[] = []
  const warnings: string[] = []
  let map: ProjectIdMap | null = null
  try {
    map = JSON.parse(raw) as ProjectIdMap
    if (!map || map.v !== 1 || map.algo !== 'xml-midi-align-v1' || !Array.isArray(map.heads) || !Array.isArray(map.nodeIds))
      throw new Error('ID 映射格式或版本不正确')
    const rebuilt = buildProjectIdMap(xml, midiB64, linksRaw)
    if (!sameIdMap(map, rebuilt)) errors.push('ID 映射与 XML/MIDI 重新计算的结果不一致')
    const ids = map.nodeIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
    if (ids.length !== map.nodeIds.length) errors.push('ID 映射包含空音符 ID')
    if (new Set(ids).size !== ids.length) errors.push('ID 映射包含重复音符 ID')
    // SVG 绑定：id-map 声明了 score.svg 对应关系时，包内 SVG 必须能对上
    if (map.svg) {
      if (!svgBinding) warnings.push('ID 映射声明了谱面 SVG 绑定，但包内没有 score.svg（谱面将重新渲染）')
      else if (map.svg.h !== svgBinding.h || map.svg.n !== svgBinding.n)
        errors.push('score.svg 与 ID 映射的符头绑定不一致（谱面被改动或乐谱不匹配）')
    } else if (svgBinding) {
      // 仅警告还不够：调用方默认必须丢弃该 SVG；若用户显式选择兼容采用，
      // 导入确认文案必须明确「未校验一致性」，不能声称它会重新渲染却又使用。
      warnings.push('包内有 score.svg，但 ID 映射没有它的绑定信息：默认不采用并重新渲染；如手动选择兼容采用，该谱面未做符头一致性校验')
    }
  } catch (err) {
    errors.push(`ID 映射无法校验：${(err as Error)?.message || String(err)}`)
  }

  if (linksRaw) {
    try {
      const links = JSON.parse(linksRaw) as { paths?: LinkPath[]; removed?: unknown }
      const ids = new Set(map?.nodeIds ?? [])
      const missing = new Set<string>()
      const checkEdge = (edge: unknown): void => {
        if (!Array.isArray(edge) || edge.length !== 2 || edge.some((id) => typeof id !== 'string')) {
          errors.push('连线数据包含非法边：必须是两个音符 ID')
          return
        }
        if (edge[0] === edge[1]) errors.push(`连线数据包含自环：${edge[0]}`)
        for (const id of edge) if (!ids.has(id)) missing.add(id)
      }
      for (const path of links.paths ?? []) {
        if (typeof path.id !== 'string' || !path.id) errors.push('连线路径缺少合法 ID')
        for (const edge of Array.isArray(path.auto) ? path.auto : []) checkEdge(edge)
        for (const edge of Array.isArray(path.manual) ? path.manual : []) checkEdge(edge)
      }
      for (const edge of Array.isArray(links.removed) ? links.removed : []) checkEdge(edge)
      if (missing.size) errors.push(`连线引用了 ID 映射中不存在的音符：${[...missing].join(', ')}`)
    } catch (err) {
      errors.push(`连线数据无法解析：${(err as Error)?.message || String(err)}`)
    }
  }

  if (map && map.stats.matched < map.stats.sounding)
    warnings.push(`有 ${map.stats.sounding - map.stats.matched} 个可发声符头未匹配到 MIDI 事件`)
  return { errors, warnings, map }
}
