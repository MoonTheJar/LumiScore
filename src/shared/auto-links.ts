// ── 自动连线纯函数核心（零 DOM 渲染依赖）──────────────────────────────────────
// 六策略 = scope('voice' | 'voiceStable' | 'staff') × succ('onset' | 'release')。
// 索引即节点 id：heads 数组下标（rest 占位但不参与成链，tieCont 延续音也剔除）。

export type AutoScope = 'voice' | 'voiceStable' | 'staff'
export type AutoSucc = 'onset' | 'release'
export interface AutoPolicy { scope: AutoScope; succ: AutoSucc }
export interface AutoEdge { from: number; to: number; kind: 'strong'; why: string }
export interface AutoGraph { edges: AutoEdge[]; chain: AutoEdge[]; terminals: Set<number> }

export const DEFAULT_AUTO_POLICY: AutoPolicy = { scope: 'voiceStable', succ: 'onset' }

export interface GraceMigrationPath {
  trackKey: string
  auto: Array<[string, string]>
  manual: Array<[string, string]>
  graceEdgesMigrated?: boolean
}

/**
 * 0.2.0 之前的存档不会包含新放行的倚音同拍位边。只给尚未迁移的路径补一次；
 * 完成标记由调用方随 store 持久化。之后的 AI replace / 工程导入即使刻意没有
 * 某条边，也不会在下次进入时被这里重新加回。
 */
export function migrateLegacyGraceEdges(
  paths: GraceMigrationPath[],
  candidatesByTrack: ReadonlyMap<string, ReadonlyArray<readonly [string, string]>>,
  heads: readonly XmlHead[],
  removed: ReadonlyArray<readonly [string, string]>,
): boolean {
  const headById = new Map(heads.map((h) => [h.noteId, h]))
  const pairKey = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`)
  const removedKeys = new Set(removed.map(([a, b]) => pairKey(a, b)))
  let changed = false
  for (const path of paths) {
    if (path.graceEdgesMigrated === true) continue
    const present = new Set([...path.auto, ...path.manual].map(([a, b]) => pairKey(a, b)))
    for (const pair of candidatesByTrack.get(path.trackKey) ?? []) {
      const a = headById.get(pair[0])
      const b = headById.get(pair[1])
      if (!a || !b || (!a.grace && !b.grace)) continue
      const key = pairKey(pair[0], pair[1])
      if (present.has(key) || removedKeys.has(key)) continue
      path.auto.push([pair[0], pair[1]])
      present.add(key)
      changed = true
    }
    path.graceEdgesMigrated = true
  }
  return changed
}

export interface XmlHead {
  part: number; measure: number; staff: number; voice: string
  onset: number // 四分音符数（跨小节累计）
  dur: number // 四分音符数
  chord: boolean
  /** 同一步骤和弦的基础音 ID；根音自身也指向自己，无法确定时为 null。 */
  chordRootId: string | null
  rest: boolean; grace: boolean
  graceRole: 'PRE' | 'POST' | 'BRIDGE' | 'UNKNOWN' | null
  graceMainId: string | null
  /** 同一连续倚音段内的步骤序号；和弦式倚音的多个成员共享一个序号。 */
  graceOrder: number
  /** 连续倚音段身份（part|staff|voice|段首文档下标），仅倚音有值。 */
  graceGroup: string | null
  tieStart: boolean; tieStop: boolean; tieCont: boolean
  midi: number | null
  noteId: string
}

const STEP_SEMI: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
function midiOf(step: string, oct: number, alter: number): number {
  return (oct + 1) * 12 + (STEP_SEMI[step] ?? 0) + alter
}

function timeSigQuarters(beatsTxt: string, beatTypeTxt: string): number | null {
  const bs = beatsTxt.split('+').map((s) => parseInt(s.trim(), 10))
  const tss = beatTypeTxt.split('+').map((s) => parseInt(s.trim(), 10))
  if (!bs.length || bs.some((v) => !Number.isInteger(v) || v <= 0)) return null
  if (!tss.length || tss.some((v) => !Number.isInteger(v) || v <= 0)) return null
  let total = 0
  if (tss.length === 1) {
    for (const b of bs) total += (4 * b) / tss[0]!
  } else if (tss.length === bs.length) {
    for (let i = 0; i < bs.length; i++) total += (4 * bs[i]!) / tss[i]!
  } else return null
  return total
}
function measureTimeSigs(mEl: Element): { beats: string; beatType: string }[] {
  const sigs: { beats: string; beatType: string }[] = []
  for (const at of Array.from(mEl.getElementsByTagName('attributes'))) {
    const b = at.getElementsByTagName('beats')[0]?.textContent?.trim()
    const ty = at.getElementsByTagName('beat-type')[0]?.textContent?.trim()
    if (b && ty) sigs.push({ beats: b, beatType: ty })
  }
  return sigs
}
function isPickupMeasure(mEl: Element): boolean {
  return mEl.getAttribute('implicit') === 'yes' || mEl.getAttribute('number') === '0'
}

/** MusicXML → Head 列表（与渲染 g.note@id 一一对应；rest 保留占位） */
export function parseXmlHeads(xml: string): XmlHead[] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const out: XmlHead[] = []
  const parts = Array.from(doc.getElementsByTagName('part'))
  parts.forEach((part, pi) => {
    let div = 4
    let measureStart = 0
    let lastBarQ = 4
    const measures = Array.from(part.getElementsByTagName('measure'))
    const vx = new Map<string, number>()
    const vLastOnset = new Map<string, number>()
    const vStaff = new Map<string, number>()
    measures.forEach((m, mi) => {
      const pickup = isPickupMeasure(m)
      for (const at of Array.from(m.getElementsByTagName('attributes'))) {
        const d = at.getElementsByTagName('divisions')[0]
        if (d?.textContent) { const v = parseInt(d.textContent, 10); if (v > 0) div = v }
      }
      const sigs = measureTimeSigs(m)
      if (sigs.length) {
        let q = 0
        for (const s of sigs) q += timeSigQuarters(s.beats, s.beatType) ?? lastBarQ
        lastBarQ = q
      }
      const barQ = lastBarQ
      const prevVx = new Map(vx)
      const firstPos = new Map<string, number>()
      let g = measureStart
      let backedUp = false
      let lastSV = '1|1'
      for (const k of Array.from(m.children)) {
        const tag = k.tagName
        if (tag === 'backup') {
          const bd = k.getElementsByTagName('duration')[0]?.textContent
          if (bd) { g -= parseInt(bd, 10) / div; backedUp = true }
          continue
        }
        if (tag === 'forward') {
          const fd = k.getElementsByTagName('duration')[0]?.textContent
          if (fd) {
            const q = parseInt(fd, 10) / div
            g += q
            const lv = vx.get(lastSV)
            if (lv !== undefined) vx.set(lastSV, lv + q)
          }
          continue
        }
        if (tag !== 'note') continue
        const durEl = k.getElementsByTagName('duration')[0]
        const durTicks = durEl?.textContent ? parseInt(durEl.textContent, 10) : div
        const chord = k.getElementsByTagName('chord').length > 0
        const rest = k.getElementsByTagName('rest').length > 0
        const grace = k.getElementsByTagName('grace').length > 0
        const qdur = grace ? 0 : durTicks / div
        const voiceEl = k.getElementsByTagName('voice')[0]
        const staffEl = k.getElementsByTagName('staff')[0]
        const v = voiceEl?.textContent?.trim() || '1'
        let s: number
        if (staffEl) { s = parseInt(staffEl.textContent ?? '1', 10) || 1; vStaff.set(v, s) }
        else s = vStaff.get(v) ?? 1
        const sv = `${s}|${v}`
        lastSV = sv
        let pos: number
        if (chord) {
          pos = vLastOnset.get(sv) ?? Math.max(measureStart, g)
        } else {
          const carried = vx.get(sv)
          pos = carried !== undefined && carried >= measureStart - 1e-6
            ? carried
            : (backedUp ? Math.max(g, measureStart) : measureStart)
          if (!prevVx.has(sv) || prevVx.get(sv)! < measureStart - 1e-6) firstPos.set(sv, Math.max(pos, measureStart))
          vx.set(sv, pos + qdur)
          vLastOnset.set(sv, pos)
          g += qdur
        }
        let tieStart = false, tieStop = false
        for (const tt of Array.from(k.getElementsByTagName('tie'))) {
          if (tt.getAttribute('type') === 'start') tieStart = true
          if (tt.getAttribute('type') === 'stop') tieStop = true
        }
        let midi: number | null = null
        const pEl = k.getElementsByTagName('pitch')[0]
        if (pEl) {
          const step = pEl.getElementsByTagName('step')[0]?.textContent?.trim() ?? null
          const o = parseInt(pEl.getElementsByTagName('octave')[0]?.textContent ?? '0', 10)
          const alter = parseInt(pEl.getElementsByTagName('alter')[0]?.textContent ?? '0', 10)
          if (step && Number.isFinite(o)) midi = midiOf(step, o, alter)
        }
        out.push({
          part: pi, measure: mi + 1, staff: s, voice: v,
          onset: pos, dur: qdur,
          chord, chordRootId: null, rest, grace,
          graceRole: null, graceMainId: null, graceOrder: 0, graceGroup: null,
          tieStart, tieStop, tieCont: false,
          midi, noteId: k.getAttribute('id') ?? '',
        })
      }
      let advance = barQ
      if (pickup) {
        let mx = 0
        for (const [v, end] of vx) {
          const start = prevVx.has(v) ? prevVx.get(v)! : firstPos.get(v)!
          if (Number.isFinite(start)) mx = Math.max(mx, end - start)
        }
        if (mx > 0) advance = mx
      }
      measureStart += advance
    })
  })
  // 和弦根音只用于识别“倚音所依附的主音和弦”，不改变 onset 或声部归属。
  const chordRootAt = new Map<string, XmlHead>()
  for (const h of out) {
    const lane = `${h.part}|${h.staff}|${h.voice}`
    if (!h.chord) chordRootAt.set(lane, h)
    const root = chordRootAt.get(lane)
    if (root && root.measure === h.measure && Math.abs(root.onset - h.onset) < 1e-6) {
      h.chordRootId = root.noteId || null
    }
  }
  // 倚音拓扑三层标注
  const lm = new Map<string, number[]>()
  out.forEach((h, i) => {
    if (h.rest) return
    const key = `${h.part}|${h.staff}|${h.voice}`
    const a = lm.get(key) ?? []
    a.push(i); lm.set(key, a)
  })
  for (const idxs of lm.values()) {
    let i = 0
    while (i < idxs.length) {
      if (!out[idxs[i]!]!.grace) { i++; continue }
      let j = i
      while (j < idxs.length && out[idxs[j]!]!.grace) j++
      const seg = idxs.slice(i, j)
      const nextMain = j < idxs.length ? out[idxs[j]!]! : null
      const prevMain = i > 0 ? out[idxs[i - 1]!]! : null
      let role: XmlHead['graceRole'] = 'UNKNOWN'
      if (nextMain && prevMain) role = 'BRIDGE'
      else if (nextMain) role = 'PRE'
      else if (prevMain) role = 'POST'
      let main = role === 'POST' ? prevMain : nextMain
      if (main?.chord) {
        // POST 的 prevMain 可能是和弦最后一个 <chord/> 副音。回溯到同簇基础音，
        // 让 graceMainId 始终代表整个主音和弦，而不是某一个副音。
        for (let k = i - 1; k >= 0; k--) {
          const candidate = out[idxs[k]!]!
          if (candidate.grace || candidate.onset !== main.onset) break
          if (!candidate.chord) { main = candidate; break }
        }
      }
      // graceOrder 表示“第几个装饰步骤”，不是 XML 数组下标：同一步骤里的
      // <chord/> 副符头共享序号，复倚音的下一个非 chord 符头才递增。
      let step = 0
      seg.forEach((si, k) => {
        const h = out[si]!
        if (k > 0 && !h.chord) step++
        h.graceRole = role
        h.graceMainId = main ? main.noteId : null
        h.graceOrder = step
        h.graceGroup = `${h.part}|${h.staff}|${h.voice}|${seg[0]}`
      })
      i = j
    }
  }
  // tie 链合并：stop 音标 tieCont（不产生独立节点/端点/演奏事件）
  const openTie = new Map<string, XmlHead>()
  for (const h of out) {
    if (h.rest) continue
    const key = `${h.part}|${h.staff}|${h.voice}|${h.midi}`
    if (h.tieStart && !h.tieStop) openTie.set(key, h)
    else if (h.tieStop) {
      if (openTie.has(key)) h.tieCont = true
      if (!h.tieStart) openTie.delete(key)
    }
  }
  return out
}

/** 自动连线/AI 共用的最小结构信息；XmlHead 可直接传入。 */
export interface HeadStructure {
  noteId?: string
  part?: number
  measure: number
  staff?: number
  voice?: string
  onset: number
  chord?: boolean
  chordRootId?: string | null
  grace?: boolean
  graceRole?: XmlHead['graceRole']
  graceMainId?: string | null
  graceOrder?: number
  graceGroup?: string | null
}

function sameLane(a: HeadStructure, b: HeadStructure): boolean {
  // AI 的旧数据可能不带 part/staff/voice；缺字段时不因此误拒，完整数据必须同轨。
  if (a.part !== undefined && b.part !== undefined && a.part !== b.part) return false
  if (a.staff !== undefined && b.staff !== undefined && a.staff !== b.staff) return false
  if (a.voice !== undefined && b.voice !== undefined && a.voice !== b.voice) return false
  return true
}

function sameGraceStep(a: HeadStructure, b: HeadStructure): boolean {
  if (!a.grace || !b.grace || a.graceOrder !== b.graceOrder) return false
  if (a.graceGroup && b.graceGroup) return a.graceGroup === b.graceGroup
  return sameLane(a, b) && a.measure === b.measure && Math.abs(a.onset - b.onset) < 1e-6
}

/** 同拍位的两个音是否是“同一步骤的和弦成员”（不能互相串线）。 */
export function isSameGraceChordStep(a: HeadStructure, b: HeadStructure): boolean {
  return sameGraceStep(a, b)
}

/**
 * 同 measure/onset 时，哪些边仍代表真实的先后顺序。
 * 普通同刻音是和弦/多声部同时发声，仍然禁止互连；倚音则共用主音拍位，
 * 必须按 graceGroup + graceOrder / graceMainId 恢复装饰步骤。
 */
export function isAllowedSameOnsetEdge(a: HeadStructure, b: HeadStructure): boolean {
  if (a === b) return false
  if (!a.grace && !b.grace) return false

  if (a.grace && b.grace) {
    // 旧 AI/外部数据若没有任何步骤信息，不能仅凭 grace 标志放开同刻边。
    const hasStepEvidence = a.graceOrder !== undefined || b.graceOrder !== undefined
      || !!a.graceGroup || !!b.graceGroup
    if (!hasStepEvidence) return false
    if (sameGraceStep(a, b)) return false
    if (a.graceRole === 'POST' && b.graceRole === 'POST'
      && a.graceMainId && b.graceMainId && a.graceMainId !== b.graceMainId) return false
    const sameGroup = a.graceGroup && b.graceGroup
      ? a.graceGroup === b.graceGroup
      : sameLane(a, b)
    return !!sameGroup && (b.graceOrder ?? 0) > (a.graceOrder ?? 0)
  }

  // 前/夹心倚音的最后一步 → 它所依附的主音（含主音和弦成员）。
  if (a.grace && !b.grace) {
    if (a.graceRole !== 'PRE' && a.graceRole !== 'BRIDGE') return false
    if (a.graceMainId && b.noteId === a.graceMainId) return true
    if (a.graceMainId && b.chordRootId !== undefined) return b.chordRootId === a.graceMainId
    return sameLane(a, b) && !!b.chord
  }

  // 主音 → 它的后倚音；主音和弦的其他成员也可接到同一后倚音组。
  if (!a.grace && b.grace) {
    if (b.graceRole !== 'POST') return false
    if (b.graceMainId && a.noteId === b.graceMainId) return true
    if (b.graceMainId && a.chordRootId !== undefined) return a.chordRootId === b.graceMainId
    return sameLane(a, b) && (!!a.chord || !b.graceMainId)
  }
  return false
}

/** 结构时间上的严格向前；允许倚音在同一 XML 拍位内按装饰顺序向前。 */
export function isForwardStructuralEdge(a: HeadStructure, b: HeadStructure): boolean {
  if (a === b) return false
  if (a.measure !== b.measure) return a.measure < b.measure
  if (b.onset > a.onset + 1e-6) return true
  if (b.onset < a.onset - 1e-6) return false
  return isAllowedSameOnsetEdge(a, b)
}

/** 自动图旧过滤的精确替代：只放行有结构依据的倚音同刻边。 */
export function isBlockedSameOnsetEdge(a: HeadStructure, b: HeadStructure): boolean {
  const sameOnset = a.measure === b.measure && Math.abs(a.onset - b.onset) < 1e-6
  return sameOnset && !isAllowedSameOnsetEdge(a, b)
}

/** 第三页/AI 共同的端点资格：倚音是独立节点；tie 延续、休止和无音高节点仍排除。 */
export function isLinkableHead(h: XmlHead): boolean {
  return !!h.noteId && !h.rest && !h.tieCont && h.midi !== null
}

function medianNumber(xs: number[]): number {
  if (!xs.length) return NaN
  const a = [...xs].sort((x, y) => x - y)
  return a[Math.floor(a.length / 2)]!
}

/**
 * 整理倚音的秒级时间，不改变任何普通音符时间。
 * - timemap 已给出严格递增且位于主音正确一侧的时间时，原样保留；
 * - 否则按 graceOrder 在前后主音之间分配细微间隔，保证复倚音可分辨；
 * - 同一 graceOrder 的和弦成员共享一个时间，绝不被排成琶音。
 * 返回新 Map；缺少可依据的主音/相邻音符时间且自身也无有效时间时不造时间。
 */
export function normalizeGraceTimes(
  hs: readonly XmlHead[],
  times: ReadonlyMap<string, number>,
): Map<string, number> {
  const out = new Map(times)
  const byId = new Map<string, XmlHead>()
  hs.forEach((h) => { if (h.noteId) byId.set(h.noteId, h) })
  const lane = (h: XmlHead): string => `${h.part}|${h.staff}|${h.voice}`
  const groups = new Map<string, { h: XmlHead; index: number }[]>()
  hs.forEach((h, index) => {
    if (!h.grace || !h.noteId) return
    const key = h.graceGroup ?? `fallback|${lane(h)}|${h.measure}|${h.onset}|${h.graceRole}`
    const a = groups.get(key) ?? []
    a.push({ h, index }); groups.set(key, a)
  })

  for (const entries of groups.values()) {
    entries.sort((a, b) => a.index - b.index)
    const first = entries[0]!.h
    const lastIndex = entries[entries.length - 1]!.index
    let prev: XmlHead | null = null
    for (let i = entries[0]!.index - 1; i >= 0; i--) {
      const h = hs[i]!
      if (!h.rest && !h.grace && lane(h) === lane(first)) { prev = h; break }
    }
    let next: XmlHead | null = null
    for (let i = lastIndex + 1; i < hs.length; i++) {
      const h = hs[i]!
      if (!h.rest && !h.grace && lane(h) === lane(first)) { next = h; break }
    }
    const main = (first.graceMainId && byId.get(first.graceMainId))
      || (first.graceRole === 'POST' ? prev : next)
      || (first.graceRole === 'POST' ? next : prev)
    const mainT = main?.noteId ? times.get(main.noteId) : undefined
    const prevT = prev?.noteId ? times.get(prev.noteId) : undefined
    const nextT = next?.noteId ? times.get(next.noteId) : undefined

    const steps = new Map<number, XmlHead[]>()
    for (const { h } of entries) {
      const a = steps.get(h.graceOrder) ?? []
      a.push(h); steps.set(h.graceOrder, a)
    }
    const ordered = [...steps.entries()].sort((a, b) => a[0] - b[0])
    const actual: number[] = []
    let actualComplete = true
    for (const [, members] of ordered) {
      const ts = members.map((h) => (h.noteId ? times.get(h.noteId) : undefined))
        .filter((t): t is number => t !== undefined && Number.isFinite(t))
      if (!ts.length) { actualComplete = false; break }
      actual.push(medianNumber(ts))
    }
    const role = first.graceRole
    let actualValid = actualComplete && actual.length === ordered.length
    if (actualValid) {
      for (let k = 1; k < actual.length; k++) {
        if (actual[k]! <= actual[k - 1]! + 1e-5) { actualValid = false; break }
      }
      if (actualValid && mainT !== undefined) {
        // 与主音完全同刻也要重建；否则单倚音没有可感知的进入窗口。
        if (role === 'POST' && actual[0]! <= mainT + 1e-5) actualValid = false
        if (role === 'POST' && actual[0]! < mainT - 0.02) actualValid = false
        if ((role === 'PRE' || role === 'BRIDGE') && actual[actual.length - 1]! >= mainT - 1e-5) actualValid = false
        if ((role === 'PRE' || role === 'BRIDGE') && actual[actual.length - 1]! > mainT + 0.02) actualValid = false
      }
    }

    const assign = (stepIndex: number, t: number): void => {
      for (const h of ordered[stepIndex]![1]) if (h.noteId) out.set(h.noteId, t)
    }
    if (actualValid) {
      actual.forEach((t, k) => {
        assign(k, t)
      })
      continue
    }

    const count = ordered.length
    const beforeMain = role !== 'POST'
    if (beforeMain && mainT !== undefined) {
      const start = prevT !== undefined && prevT < mainT
        ? prevT
        : mainT - (count + 1) * 0.035
      const avail = Math.max(0, mainT - start)
      const delta = avail > 1e-6 ? Math.min(0.035, avail / (count + 1)) : 0.002
      for (let k = 0; k < count; k++) assign(k, mainT - (count - k) * delta)
    } else if (!beforeMain && mainT !== undefined) {
      const end = nextT !== undefined && nextT > mainT
        ? nextT
        : mainT + (count + 1) * 0.035
      const avail = Math.max(0, end - mainT)
      const delta = avail > 1e-6 ? Math.min(0.035, avail / (count + 1)) : 0.002
      for (let k = 0; k < count; k++) assign(k, mainT + (k + 1) * delta)
    } else if (beforeMain && prevT !== undefined) {
      for (let k = 0; k < count; k++) assign(k, prevT + (k + 1) * 0.02)
    } else if (!beforeMain && nextT !== undefined) {
      for (let k = 0; k < count; k++) assign(k, nextT - (count - k) * 0.02)
    } else if (actualComplete && actual.length) {
      // 整份谱只有装饰音、没有可参考主音时，也至少保证步骤互不重叠。
      const base = Math.min(...actual)
      for (let k = 0; k < count; k++) assign(k, base + k * 0.02)
    }
  }
  return out
}

/**
 * 两组端口的多对多配对（纯函数）。S/T 为符头在 hs 中的下标；返回实际节点对。
 * 先按音高均匀映射，再分别补齐未覆盖的 source / target。
 * 单独导出是为了让「数量不等 + 有端口未覆盖」的分支可直接回归。
 */
export function matchPortPairs(
  S0: readonly number[],
  T0: readonly number[],
  guard: (s: number, t: number) => boolean,
  pitchAt: (i: number) => number,
): Array<[number, number]> {
  const byP = (a: number, b: number): number => pitchAt(a) - pitchAt(b) || a - b
  const S = [...new Set(S0)].sort(byP)
  const T = [...new Set(T0)].sort(byP)
  if (!S.length || !T.length) return []
  const N = S.length, M = T.length
  const pairs = new Set<string>()
  const add = (si: number, ti: number): void => {
    const s = S[si]!, t = T[ti]!
    if (s === t || !guard(s, t)) return
    pairs.add(`${si}>${ti}`)
  }
  for (let si = 0; si < N; si++) add(si, Math.min(M - 1, Math.floor(((2 * si + 1) * M) / (2 * N))))
  for (let ti = 0; ti < M; ti++) add(Math.min(N - 1, Math.floor(((2 * ti + 1) * N) / (2 * M))), ti)
  const cover = (dir: 's' | 't'): void => {
    const A = dir === 's' ? N : M
    const B = dir === 's' ? M : N
    const ratio = B / A
    const has = (a: number, b: number): boolean => (dir === 's' ? pairs.has(`${a}>${b}`) : pairs.has(`${b}>${a}`))
    const ok = (a: number, b: number): boolean => {
      // dir='t' 时 a 是 T 的下标、b 是 S 的下标；方向必须保持 S→T。
      // 旧实现误取 T[b]/S[a]：b 可达 N-1（N≠M 时越界 → undefined），
      // 且 guard 的端点顺序被颠倒，补边判断与实际写入的边不一致。
      const s = dir === 's' ? S[a]! : S[b]!
      const t = dir === 's' ? T[b]! : T[a]!
      return s !== t && guard(s, t)
    }
    const put = (a: number, b: number): void => { if (dir === 's') pairs.add(`${a}>${b}`); else pairs.add(`${b}>${a}`) }
    for (let a = 0; a < A; a++) {
      let covered = false
      for (let b = 0; b < B; b++) if (has(a, b)) { covered = true; break }
      if (covered) continue
      const ideal = (a + 0.5) * ratio - 0.5
      let pick = -1, best = Infinity
      for (let b2 = 0; b2 < B; b2++) {
        if (!ok(a, b2)) continue
        const d = Math.abs(b2 - ideal)
        if (d < best) { best = d; pick = b2 }
      }
      if (pick >= 0) put(a, pick)
    }
  }
  cover('s'); cover('t')
  const out: Array<[number, number]> = []
  pairs.forEach((k) => {
    const [si, ti] = k.split('>').map(Number) as [number, number]
    out.push([S[si]!, T[ti]!])
  })
  return out
}

// ── 自动图 ────────────────────────────────────────────────────
export function computeAutoGraph(hs: (XmlHead | null)[], policy: AutoPolicy): AutoGraph {
  const edges: AutoEdge[] = []
  const chain: AutoEdge[] = []
  const terminals = new Set<number>()
  const seen = new Set<string>()
  const outNodes = new Set<number>()
  const inNodes = new Set<number>()
  const allOutlets = new Set<number>()
  const push = (from: number, to: number, why: string, isChain = false): void => {
    if (from === to) return
    const k = `${from}>${to}`
    if (seen.has(k)) return
    seen.add(k)
    edges.push({ from, to, kind: 'strong', why })
    outNodes.add(from); inNodes.add(to)
    if (isChain) chain.push(edges[edges.length - 1]!)
  }
  const items: number[] = []
  hs.forEach((h, i) => { if (h && !h.rest && !h.tieCont) items.push(i) })

  const byDoc = (a: number, b: number): number =>
    hs[a]!.measure - hs[b]!.measure || hs[a]!.onset - hs[b]!.onset || a - b
  const groupsOf = (idxs: number[]): number[][] => {
    const sorted = [...idxs].sort(byDoc)
    const groups: number[][] = []
    for (const i of sorted) {
      const g0 = groups[groups.length - 1]
      if (g0 && hs[g0[0]!]!.measure === hs[i]!.measure && Math.abs(hs[g0[0]!]!.onset - hs[i]!.onset) < 1e-6) { g0.push(i); continue }
      groups.push([i])
    }
    return groups
  }
  const pitchOf = (i: number): number => hs[i]!.midi ?? 0
  const portSort = (a: number, b: number): number => pitchOf(a) - pitchOf(b) || a - b
  interface GrInfo { onset: number; sound: number[]; ins: number[]; outs: { node: number; owner: number }[] }

  const connectPorts = (
    S0: number[], T0: number[], base: string, isChain = true,
    guard: (s: number, t: number) => boolean,
    pitchAt: (i: number) => number = pitchOf,
  ): void => {
    const matched = matchPortPairs(S0, T0, guard, pitchAt)
    if (!matched.length) return
    const usedS = new Set<number>(), usedT = new Set<number>()
    for (const [s, t] of matched) { usedS.add(s); usedT.add(t) }
    const why = (): string => {
      const n = usedS.size, m = usedT.size
      if (n === 1 && m > 1) return `${base}·拆分（1→${m} 条并行）`
      if (n > 1 && m === 1) return `${base}·合并（${n}→1）`
      if (n > 1 && m > 1) return n === m ? `${base}·声线对接（${n} 条按音高各自进行）` : `${base}·拆分/合并（${n}→${m}，低音对低音）`
      return base
    }
    const w = why()
    for (const [s, t] of matched) push(s, t, w, isChain)
  }

  const docBefore = (s: number, t: number): boolean => {
    const a = hs[s]!, b = hs[t]!
    return a.measure < b.measure || (a.measure === b.measure && b.onset >= a.onset - 1e-6)
  }
  const docStrictBefore = (s: number, t: number): boolean => {
    const a = hs[s]!, b = hs[t]!
    return a.measure < b.measure || (a.measure === b.measure && b.onset > a.onset + 1e-6)
  }

  const processStream = (
    idxs: number[],
    opts: { firstStart: boolean; baseOn: string; baseRel: string },
  ): GrInfo[] => {
    const groups = groupsOf(idxs)
    const infos: GrInfo[] = []
    const ownerOf = new Map<number, number>()
    for (const G of groups) {
      const sound = G.filter((i) => !hs[i]!.grace).sort(portSort)
      const pre = G.filter((i) => hs[i]!.graceRole === 'PRE' || hs[i]!.graceRole === 'BRIDGE')
        .sort((a, b) => hs[a]!.graceOrder - hs[b]!.graceOrder || portSort(a, b))
      const posts = G.filter((i) => hs[i]!.graceRole === 'POST')
        .sort((a, b) => hs[a]!.graceOrder - hs[b]!.graceOrder || portSort(a, b))
      const rep = sound[0]
      const byGraceStep = (items: number[]): number[][] => {
        const map = new Map<number, number[]>()
        for (const i of items) {
          const order = hs[i]!.graceOrder
          const a = map.get(order) ?? []
          a.push(i); map.set(order, a)
        }
        return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v)
      }
      const graceGuard = (s: number, t: number): boolean => isAllowedSameOnsetEdge(hs[s]!, hs[t]!)
      const preSteps = byGraceStep(pre)
      const preLabel = pre.some((i) => hs[i]!.graceRole === 'BRIDGE') ? '夹心倚音' : '前倚音'
      for (let k = 1; k < preSteps.length; k++) {
        connectPorts(preSteps[k - 1]!, preSteps[k]!, `${preLabel}步骤串行`, false, graceGuard)
      }
      if (preSteps.length && sound.length) {
        connectPorts(
          preSteps[preSteps.length - 1]!, sound,
          sound.length > 1 ? `${preLabel}→主音和弦` : `${preLabel}→主音`,
          false, graceGuard,
        )
      }

      // 后倚音必须按 graceMainId 挂回各自的主音；和弦式后倚音同一步共享端口，
      // 不同步骤之间才串行，避免把同时发声的和弦成员互相连接。
      const tailsOf = new Map<number, number[]>()
      const postOwners = new Map<number, number>()
      if (rep !== undefined) {
        const byOwner = new Map<number, number[]>()
        for (const p of posts) {
          const gid = hs[p]!.graceMainId
          let owner = gid ? sound.find((mm) => hs[mm]!.noteId === gid) : undefined
          if (owner === undefined) owner = rep
          postOwners.set(p, owner)
          const list = byOwner.get(owner) ?? []
          list.push(p); byOwner.set(owner, list)
        }
        for (const [owner, items] of byOwner) {
          const steps = byGraceStep(items)
          let prev: number[] = [owner]
          for (let k = 0; k < steps.length; k++) {
            connectPorts(prev, steps[k]!, k === 0 ? '主音→后倚音' : '后倚音步骤串行', false, graceGuard)
            prev = steps[k]!
          }
          tailsOf.set(owner, prev)
        }
      }
      const postSteps = byGraceStep(posts)
      if (rep === undefined) {
        // 缺少主音的末尾倚音簇：仍按装饰步骤连接，不按和弦成员逐个串。
        for (let k = 1; k < postSteps.length; k++) {
          connectPorts(postSteps[k - 1]!, postSteps[k]!, '无主音簇步骤串行', false, graceGuard)
        }
      }
      const firstPre = preSteps[0] ?? []
      const firstPost = postSteps[0] ?? []
      const lastPost = postSteps[postSteps.length - 1] ?? []
      const ins: number[] = firstPre.length ? [...firstPre]
        : sound.length ? [...sound]
        : firstPost.length ? [...firstPost] : [...G]
      const outs: { node: number; owner: number }[] = sound.length
        ? sound.flatMap((s) => (tailsOf.get(s) ?? [s]).map((node) => ({ node, owner: s })))
        : lastPost.map((node) => ({ node, owner: postOwners.get(node) ?? node }))
      for (const o of outs) ownerOf.set(o.node, o.owner)
      infos.push({ onset: hs[G[0]!]!.onset, sound, ins, outs })
    }
    if (opts.firstStart && infos.length) {
      const g0 = infos[0]!
      const root = g0.sound[0]
      if (root !== undefined) for (const p of g0.sound) if (p !== root && !inNodes.has(p)) push(root, p, '起始和弦（并行起线）')
    }
    const pitchAtOut = (n: number): number => pitchOf(ownerOf.has(n) ? ownerOf.get(n)! : n)
    if (policy.succ === 'onset') {
      for (let gi = 0; gi < infos.length - 1; gi++) {
        connectPorts(infos[gi]!.outs.map((o) => o.node), infos[gi + 1]!.ins, opts.baseOn, true, docBefore, pitchAtOut)
      }
    } else {
      for (let gi = 0; gi < infos.length; gi++) {
        const byT = new Map<number, number[]>()
        for (const o of infos[gi]!.outs) {
          const rel = hs[o.owner]!.onset + hs[o.owner]!.dur
          let j = -1
          for (let k = gi + 1; k < infos.length; k++) {
            if (infos[k]!.onset >= rel - 1e-6) { j = k; break }
          }
          if (j >= 0) { const a = byT.get(j) ?? []; a.push(o.node); byT.set(j, a) }
        }
        for (const [j, S] of byT) connectPorts(S, infos[j]!.ins, opts.baseRel, true, docBefore, pitchAtOut)
      }
    }
    for (let gi = 1; gi < infos.length; gi++) {
      for (const t of infos[gi]!.ins) {
        if (inNodes.has(t)) continue
        let pick: number | null = null, bd = Infinity
        for (let k = gi - 1; k >= 0; k--) {
          for (const o of infos[k]!.outs) {
            if (!docBefore(o.node, t)) continue
            const d = Math.abs(pitchOf(o.node) - pitchOf(t))
            if (d < bd) { bd = d; pick = o.node }
          }
          if (pick !== null) break
        }
        if (pick !== null) push(pick, t, '声线补链（跨小节游标校正）', true)
      }
    }
    for (const g0 of infos) for (const o of g0.outs) allOutlets.add(o.node)
    return infos
  }
  const bucket = (map: Map<string, number[]>, k: string, i: number): void => {
    const a = map.get(k) ?? []
    a.push(i); map.set(k, a)
  }

  if (policy.scope === 'staff') {
    const streams = new Map<string, number[]>()
    for (const i of items) bucket(streams, `${hs[i]!.part}|${hs[i]!.staff}`, i)
    for (const idxs of streams.values()) {
      processStream(idxs, { firstStart: true, baseOn: '同谱表连续（下一音开始，可跨声部）', baseRel: '同谱表·演奏完成→最近的下一音' })
    }
  } else {
    const staves = new Map<string, number[]>()
    for (const i of items) bucket(staves, `${hs[i]!.part}|${hs[i]!.staff}`, i)
    for (const arr of staves.values()) {
      if (policy.scope === 'voice') {
        const streams = new Map<string, number[]>()
        for (const i of arr) bucket(streams, hs[i]!.voice, i)
        for (const idxs of streams.values()) {
          processStream(idxs, { firstStart: true, baseOn: '声部连续（下一音开始）', baseRel: '演奏完成→最近的下一音' })
        }
        continue
      }
      // voiceStable
      const measVoices = new Map<number, Set<string>>()
      for (const i of arr) {
        const h = hs[i]!
        const s = measVoices.get(h.measure) ?? new Set<string>()
        s.add(h.voice); measVoices.set(h.measure, s)
      }
      const measList = [...measVoices.keys()].sort((a, b) => a - b)
      const regimes: { meas: Set<number>; voices: Set<string> }[] = []
      const regimeOf = new Map<number, number>()
      for (const mn of measList) {
        const vs = measVoices.get(mn)!
        const last = regimes[regimes.length - 1]
        const same = !!last && last.voices.size === vs.size && [...vs].every((v) => last.voices.has(v))
        if (same) last!.meas.add(mn)
        else regimes.push({ meas: new Set([mn]), voices: new Set(vs) })
        regimeOf.set(mn, regimes.length - 1)
      }
      const sub = new Map<string, number[]>()
      for (const i of arr) bucket(sub, `${hs[i]!.voice}@${regimeOf.get(hs[i]!.measure)!}`, i)
      const infoMap = new Map<string, GrInfo[]>()
      for (const [key, idxs] of sub) {
        infoMap.set(key, processStream(idxs, {
          firstStart: key.endsWith('@0'),
          baseOn: '声部连续（下一音开始）',
          baseRel: '演奏完成→最近的下一音',
        }))
      }
      const ownerAt = new Map<number, number>()
      for (const infos of infoMap.values()) for (const G of infos) for (const o of G.outs) ownerAt.set(o.node, o.owner)
      const pitchAtB = (n: number): number => pitchOf(ownerAt.has(n) ? ownerAt.get(n)! : n)
      for (let ri = 0; ri < regimes.length - 1; ri++) {
        const R = regimes[ri]!, R2 = regimes[ri + 1]!
        const tail = (v: string): GrInfo | null => { const a = infoMap.get(`${v}@${ri}`); return a && a.length ? a[a.length - 1]! : null }
        const head = (v: string): GrInfo | null => { const a = infoMap.get(`${v}@${ri + 1}`); return a && a.length ? a[0]! : null }
        const label = `声部变化（${R.voices.size} 声部 → ${R2.voices.size} 声部）`
        for (const v of [...R.voices].filter((x) => R2.voices.has(x)).sort()) {
          const A = tail(v), B = head(v)
          if (A && B) connectPorts(A.outs.map((o) => o.node), B.ins, `声部「${v}」连续（跨稳定段）`, true, docBefore, pitchAtB)
        }
        const dying = [...R.voices].filter((v) => !R2.voices.has(v)).sort()
        const headPorts = [...R2.voices].flatMap((v) => head(v)?.ins ?? [])
        for (const v of dying) {
          const A = tail(v)
          if (!A) continue
          for (const o of A.outs) {
            let best: { t: number; meas: number; onset: number; d: number } | null = null
            for (const t of headPorts) {
              if (!docBefore(o.node, t)) continue
              const cand = { t, meas: hs[t]!.measure, onset: hs[t]!.onset, d: Math.abs(pitchOf(o.node) - pitchOf(t)) }
              if (!best || cand.meas < best.meas || (cand.meas === best.meas && cand.onset < best.onset)
                || (cand.meas === best.meas && cand.onset === best.onset && cand.d < best.d)) best = cand
            }
            if (best) push(o.node, best.t, `${label}·合并`, true)
          }
        }
        for (const t of headPorts) {
          if (inNodes.has(t)) continue
          const tv = hs[t]!.voice
          const score = (s: number) => ({ s, meas: hs[s]!.measure, onset: hs[s]!.onset, d: Math.abs(pitchOf(s) - pitchOf(t)) })
          const better = (c: { meas: number; onset: number; d: number }, b: { meas: number; onset: number; d: number } | null): boolean =>
            !b || c.meas > b.meas || (c.meas === b.meas && c.onset > b.onset)
            || (c.meas === b.meas && c.onset === b.onset && c.d < b.d)
          let pick: { s: number; meas: number; onset: number; d: number } | null = null
          for (const v of R.voices) {
            const A = tail(v)
            if (!A) continue
            for (const o of A.outs) {
              if (o.node === t || !docBefore(o.node, t)) continue
              const c = score(o.node)
              if (better(c, pick)) pick = c
            }
          }
          if (!pick) {
            for (const v of R2.voices) {
              if (v === tv) continue
              const a = infoMap.get(`${v}@${ri + 1}`)
              if (!a) continue
              for (const G of a) {
                for (const o of G.outs) {
                  if (o.node === t || !docBefore(o.node, t) || hs[o.node]!.measure > hs[t]!.measure) continue
                  const c = score(o.node)
                  if (better(c, pick)) pick = c
                }
              }
            }
          }
          if (!pick) {
            const mine = head(tv)
            const root = mine ? mine.ins[0] : null
            if (root !== undefined && root !== null && root !== t && !inNodes.has(t)) pick = score(root)
          }
          if (pick) push(pick.s, t, `${label}·拆分`, true)
        }
      }
      for (let ri = 0; ri < regimes.length; ri++) {
        for (const v of regimes[ri]!.voices) {
          const a = infoMap.get(`${v}@${ri}`)
          if (!a?.length) continue
          const existedBefore = ri > 0 && regimes.slice(0, ri).some((R0) => R0.voices.has(v))
          const existsAfter = ri < regimes.length - 1 && regimes.slice(ri + 1).some((R0) => R0.voices.has(v))
          if (!existedBefore) {
            const G0 = a[0]!
            for (const t of G0.ins) {
              if (inNodes.has(t)) continue
              let pick: { s: number; meas: number; onset: number; d: number } | null = null
              for (const v2 of regimes[ri]!.voices) {
                if (v2 === v) continue
                const b = infoMap.get(`${v2}@${ri}`)
                if (!b) continue
                for (const H of b) {
                  for (const o of H.outs) {
                    if (o.node === t || !docStrictBefore(o.node, t)) continue
                    const c = { s: o.node, meas: hs[o.node]!.measure, onset: H.onset, d: Math.abs(pitchOf(o.node) - pitchOf(t)) }
                    if (!pick || c.meas > pick.meas || (c.meas === pick.meas && c.onset > pick.onset)
                      || (c.meas === pick.meas && c.onset === pick.onset && c.d < pick.d)) pick = c
                  }
                }
              }
              if (pick) push(pick.s, t, `声部「${v}」进入（从中段最近的声线并行拆出）`, true)
            }
          }
          if (!existsAfter) {
            const Gz = a[a.length - 1]!
            for (const o of Gz.outs) {
              if (outNodes.has(o.node)) continue
              let pick: { t2: number; meas: number; onset: number; d: number } | null = null
              for (const v2 of regimes[ri]!.voices) {
                if (v2 === v) continue
                const b = infoMap.get(`${v2}@${ri}`)
                if (!b) continue
                for (const H of b) {
                  for (const t2 of H.ins) {
                    if (!docStrictBefore(o.node, t2)) continue
                    const c = { t2, meas: hs[t2]!.measure, onset: H.onset, d: Math.abs(pitchOf(o.node) - pitchOf(t2)) }
                    if (!pick || c.meas < pick.meas || (c.meas === pick.meas && c.onset < pick.onset)
                      || (c.meas === pick.meas && c.onset === pick.onset && c.d < pick.d)) pick = c
                  }
                }
              }
              if (pick) push(o.node, pick.t2, `声部「${v}」退出（并入中段最近的继续线）`, true)
            }
          }
        }
      }
    }
  }
  for (const o of allOutlets) if (!outNodes.has(o)) terminals.add(o)
  return { edges, chain, terminals }
}

// ── 策略持久化（按谱名） ────────────────────────────────────────
export function policyStoreKey(scoreName: string): string {
  return `lumiscore.policy.${scoreName}`
}
export function loadAutoPolicy(scoreName: string): AutoPolicy {
  try {
    const o = JSON.parse(localStorage.getItem(policyStoreKey(scoreName)) ?? 'null')
    if (o && (o.scope === 'voice' || o.scope === 'voiceStable' || o.scope === 'staff')
      && (o.succ === 'onset' || o.succ === 'release')) return { scope: o.scope, succ: o.succ }
  } catch { /* 默认 */ }
  return { ...DEFAULT_AUTO_POLICY }
}
export function saveAutoPolicy(scoreName: string, p: AutoPolicy): void {
  try { localStorage.setItem(policyStoreKey(scoreName), JSON.stringify(p)) } catch { /* noop */ }
}

export const pairEq = (a: string, b: string, x: string, y: string): boolean =>
  (a === x && b === y) || (a === y && b === x)
