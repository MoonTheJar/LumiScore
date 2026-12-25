/*
 * MusicXML 结构 / 时值 / 连线校验内核 v2.1
 * 无第三方运行时依赖；浏览器直接挂载 window.MeasureCheck，Node 可 require。
 *
 * 只回答一个问题：每个 part 的小节时间线是否溢出 / 不满。
 * 设计原则：
 *   1. 以 <duration> / 当前 <divisions> 的实际时值为准，不看 <type> 名称；
 *   2. 多声部用 backup / forward 走同一条全局时间线，不把各声部相加；
 *   3. 明确异常 = error；合法特殊结构 = allowed；无法从 XML 证明意图 = review；
 *   4. review 不算通过，避免“无法判定”被静默放行。
 */
function createMeasureCheck() {
  'use strict'

  const VERSION = '2.1.0'
  const RATIONAL_EPSILON = 0n // 全部使用 BigInt 分数，不做浮点容差
  const DECIMAL_TICK_TOLERANCE = frac(1n, 1000n) // 小数 duration 的近似书写；远小于 1/20 拍

  // ── 精确有理数 ──────────────────────────────────────────────
  function gcd(a, b) {
    a = a < 0n ? -a : a
    b = b < 0n ? -b : b
    while (b) {
      const t = a % b
      a = b
      b = t
    }
    return a || 1n
  }

  function frac(n, d) {
    n = BigInt(n)
    d = d === undefined ? 1n : BigInt(d)
    if (d === 0n) throw new Error('分母为 0')
    if (d < 0n) {
      n = -n
      d = -d
    }
    const g = gcd(n, d)
    return { n: n / g, d: d / g }
  }

  const ZERO = frac(0n, 1n)
  const FOUR = frac(4n, 1n)

  function fAdd(a, b) { return frac(a.n * b.d + b.n * a.d, a.d * b.d) }
  function fSub(a, b) { return frac(a.n * b.d - b.n * a.d, a.d * b.d) }
  function fMul(a, b) { return frac(a.n * b.n, a.d * b.d) }
  function fDiv(a, b) { return frac(a.n * b.d, a.d * b.n) }
  function fCmp(a, b) {
    const x = a.n * b.d
    const y = b.n * a.d
    return x < y ? -1 : x > y ? 1 : 0
  }
  function fEq(a, b) { return fCmp(a, b) === 0 }
  function fIsZero(a) { return a.n === 0n }
  function fIsPositive(a) { return a.n > 0n }
  function fMax(a, b) { return fCmp(a, b) >= 0 ? a : b }

  function parseDecimal(text) {
    const s = String(text == null ? '' : text).trim()
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) return null
    const neg = s[0] === '-'
    const unsigned = s.replace(/^[+-]/, '')
    const dot = unsigned.indexOf('.')
    const whole = dot < 0 ? unsigned : unsigned.slice(0, dot)
    const fraction = dot < 0 ? '' : unsigned.slice(dot + 1)
    const digits = (whole || '0') + fraction
    let n = BigInt(digits || '0')
    if (neg) n = -n
    const d = 10n ** BigInt(fraction.length)
    return frac(n, d)
  }

  function parsePositiveInt(text) {
    const s = String(text == null ? '' : text).trim()
    if (!/^\d+$/.test(s)) return null
    const n = Number(s)
    if (!Number.isSafeInteger(n) || n <= 0) return null
    return n
  }

  function parsePlusInts(text) {
    const s = String(text == null ? '' : text).trim()
    if (!s) return null
    const out = []
    for (const piece of s.split('+')) {
      const n = parsePositiveInt(piece.trim())
      if (n === null) return null
      out.push(n)
    }
    return out
  }

  function formatFraction(q) {
    if (q === null || q === undefined) return '—'
    if (q.d === 1n) return q.n.toString()
    const sign = q.n < 0n ? '-' : ''
    const n = sign ? -q.n : q.n
    const whole = BigInt(n / q.d)
    const rem = BigInt(n % q.d)
    // 仅用于展示；比较始终使用原分数。最多 6 位，循环小数附精确分数。
    if (rem === 0n) return sign + whole.toString()
    const dec = Number(rem) / Number(q.d)
    const decText = dec.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')
    const approx = whole === 0n ? decText : `${whole}.${decText.slice(2)}`
    return `${sign}${approx} (${q.n}/${q.d})`
  }

  function fractionToNumber(q) {
    if (!q) return null
    return Number(q.n) / Number(q.d)
  }

  function fractionCeil(q) {
    if (!q) return null
    const n = q.n < 0n ? -q.n : q.n
    let whole = BigInt(n / q.d)
    if (BigInt(n % q.d) !== 0n) whole += 1n
    return q.n < 0n ? -whole : whole
  }

  function fractionRound(q) {
    if (!q) return null
    const n = q.n
    const d = q.d
    const sign = n < 0n ? -1n : 1n
    const abs = n < 0n ? -n : n
    let whole = BigInt(abs / d)
    const rem = BigInt(abs % d)
    if (rem * 2n >= d) whole += 1n
    return sign * whole
  }

  function fractionAbs(q) {
    return q && q.n < 0n ? fSub(ZERO, q) : q
  }

  const NOTE_TYPE_QUARTERS = Object.freeze({
    'maxima': 32, long: 16, breve: 8, whole: 4, half: 2, quarter: 1,
    eighth: 1 / 2, '16th': 1 / 4, '32nd': 1 / 8, '64th': 1 / 16,
    '128th': 1 / 32, '256th': 1 / 64, '512th': 1 / 128, '1024th': 1 / 256,
  })

  function noteTypeQuarters(typeText, dotCount) {
    const baseNumber = NOTE_TYPE_QUARTERS[String(typeText || '').trim()]
    if (baseNumber === undefined) return null
    // 这些分母都是 2 的幂，转成分数不会有浮点误差。
    const base = parseDecimal(String(baseNumber))
    let factor = parseDecimal('1')
    for (let i = 0; i < (dotCount || 0); i++) {
      factor = fAdd(factor, fDiv(ONE, frac(2n ** BigInt(i + 1))))
    }
    return fMul(base, factor)
  }

  function readTimeModification(noteEl) {
    const tm = firstChild(noteEl, 'time-modification')
    if (!tm) return null
    const actual = parsePositiveInt(textOf(firstChild(tm, 'actual-notes')))
    const normal = parsePositiveInt(textOf(firstChild(tm, 'normal-notes')))
    const normalTypeEl = firstChild(tm, 'normal-type')
    const normalType = normalTypeEl ? textOf(normalTypeEl) : null
    const normalDots = children(tm, 'normal-dot').length
    if (!actual || !normal) {
      return { ok: false, actual, normal, normalType, normalDots, error: 'time-modification 的 actual-notes / normal-notes 无效' }
    }
    return { ok: true, actual, normal, normalType, normalDots, el: tm }
  }

  function readPitch(noteEl) {
    const pitch = firstChild(noteEl, 'pitch')
    if (!pitch) return null
    const step = textOf(firstChild(pitch, 'step')).toUpperCase()
    const alterText = textOf(firstChild(pitch, 'alter'))
    const octaveText = textOf(firstChild(pitch, 'octave'))
    const stepSemi = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }
    if (stepSemi[step] === undefined || !/^-?\d+(?:\.\d+)?$/.test(alterText || '0') || !/^-?\d+$/.test(octaveText)) return null
    const alter = parseDecimal(alterText || '0')
    const octave = Number(octaveText)
    if (!Number.isSafeInteger(octave)) return null
    const midi = (octave + 1) * 12 + stepSemi[step] + fractionToNumber(alter)
    return {
      step,
      alter,
      octave,
      midi,
      key: `${step}|${alter.n}/${alter.d}|${octave}`,
      soundingKey: String(Math.round(midi * 1000)), // 仅用于 enharmonic 等价比较的辅助键
    }
  }

  // ── DOM 小工具（兼容默认命名空间 / 带前缀文档） ──────────────
  function localName(el) {
    return String(el && (el.localName || el.tagName) || '').replace(/^.*:/, '')
  }

  function childElements(el) {
    if (!el) return []
    return Array.from(el.children || []).filter((n) => n.nodeType === 1)
  }

  function children(el, name) {
    return childElements(el).filter((n) => localName(n) === name)
  }

  function firstChild(el, name) {
    return children(el, name)[0] || null
  }

  function textOf(el) {
    return el && el.textContent ? el.textContent.trim() : ''
  }

  function attr(el, name) {
    return el && el.getAttribute ? el.getAttribute(name) : null
  }

  // ── 拍号 ────────────────────────────────────────────────────
  function readTimeSignature(timeEl) {
    if (firstChild(timeEl, 'senza-misura')) {
      return { ok: true, unmeasured: true, q: null, label: 'senza misura' }
    }
    const beatsEls = children(timeEl, 'beats')
    const beatTypeEls = children(timeEl, 'beat-type')
    if (!beatsEls.length || beatsEls.length !== beatTypeEls.length) {
      return { ok: false, error: '拍号缺少成对的 beats / beat-type' }
    }

    let total = ZERO
    const labels = []
    for (let i = 0; i < beatsEls.length; i++) {
      const beats = parsePlusInts(textOf(beatsEls[i]))
      const types = parsePlusInts(textOf(beatTypeEls[i]))
      if (!beats || !types) {
        return { ok: false, error: `拍号不是有效正整数：${textOf(beatsEls[i])}/${textOf(beatTypeEls[i])}` }
      }
      labels.push(`${textOf(beatsEls[i])}/${textOf(beatTypeEls[i])}`)
      if (types.length === 1) {
        const den = types[0]
        for (const num of beats) total = fAdd(total, fDiv(fMul(frac(num), FOUR), frac(den)))
      } else if (types.length === beats.length) {
        for (let k = 0; k < beats.length; k++) {
          total = fAdd(total, fDiv(fMul(frac(beats[k]), FOUR), frac(types[k])))
        }
      } else {
        return { ok: false, error: `复合拍号的分子/分母数量不匹配：${textOf(beatsEls[i])}/${textOf(beatTypeEls[i])}` }
      }
    }
    if (!fIsPositive(total)) return { ok: false, error: '拍号总时值必须大于 0' }
    return { ok: true, unmeasured: false, q: total, label: labels.join('+') }
  }

  function readStartMeters(contentEl) {
    let global = null
    const byStaff = new Map()
    for (const el of childElements(contentEl)) {
      const tag = localName(el)
      if (tag === 'note' || tag === 'forward' || tag === 'backup') break
      if (tag !== 'attributes') continue
      for (const timeEl of children(el, 'time')) {
        const parsed = readTimeSignature(timeEl)
        if (!parsed.ok) continue
        const staffNo = attr(timeEl, 'number')
        if (staffNo) {
          // 谱表专用拍号（number="2"）只作用于对应谱表，不能作为全局拍号借给其他声部
          parsed.staff = staffNo
          byStaff.set(staffNo, parsed)
        } else {
          parsed.staff = null
          global = parsed
          byStaff.clear()
        }
      }
    }
    return { global, byStaff }
  }

  // ── 文档规范化：partwise / timewise 统一成“每个 part 的小节序列” ──
  function partNamesFromDoc(root) {
    const names = new Map()
    const list = firstChild(root, 'part-list')
    if (!list) return names
    for (const sp of children(list, 'score-part')) {
      const id = attr(sp, 'id')
      const name = textOf(firstChild(sp, 'part-name'))
      if (id && name) names.set(id, name)
    }
    return names
  }

  function normalizeMeasures(doc, root) {
    const names = partNamesFromDoc(root)
    const groups = []
    const byId = new Map()
    let sequence = 0

    function ensurePart(id, fallbackName) {
      let group = byId.get(id || '')
      if (!group) {
        group = {
          partId: id || `P${groups.length + 1}`,
          partName: (id && names.get(id)) || fallbackName || id || `P${groups.length + 1}`,
          partIndex: groups.length,
          measures: [],
        }
        groups.push(group)
        if (id) byId.set(id, group)
      }
      return group
    }

    const rootTag = localName(root)
    if (rootTag === 'score-partwise') {
      for (const partEl of children(root, 'part')) {
        const id = attr(partEl, 'id')
        const group = ensurePart(id)
        const measures = children(partEl, 'measure')
        for (let mi = 0; mi < measures.length; mi++) {
          const mEl = measures[mi]
          group.measures.push({
            part: group,
            index: mi,
            measureEl: mEl,
            contentEl: mEl,
            number: attr(mEl, 'number') || String(mi + 1),
            implicit: attr(mEl, 'implicit') === 'yes',
            sourceSequence: sequence++,
          })
        }
      }
    } else if (rootTag === 'score-timewise') {
      const scoreMeasures = children(root, 'measure')
      scoreMeasures.forEach((mEl, mi) => {
        const partEls = children(mEl, 'part')
        partEls.forEach((pEl) => {
          const id = attr(pEl, 'id')
          const group = ensurePart(id)
          group.measures.push({
            part: group,
            index: mi,
            measureEl: mEl,
            contentEl: pEl,
            number: attr(mEl, 'number') || String(mi + 1),
            implicit: attr(mEl, 'implicit') === 'yes',
            sourceSequence: sequence++,
          })
        })
      })
    } else {
      return { error: `根元素不是 score-partwise / score-timewise，而是 ${rootTag || '(空)'}` }
    }

    return { groups }
  }

  // ── 主校验 ──────────────────────────────────────────────────
  function validateMusicXml(xml, options) {
    const opts = options || {}
    const startedAt = now()
    const globalIssues = []
    const measures = []

    function globalIssue(code, severity, message, extra) {
      globalIssues.push(Object.assign({ code, severity, message }, extra || {}))
    }

    let doc
    try {
      if (typeof DOMParser === 'undefined') {
        throw new Error('当前环境没有 DOMParser；浏览器可直接使用，Node 测试请先注入 jsdom')
      }
      doc = new DOMParser().parseFromString(String(xml == null ? '' : xml), 'application/xml')
    } catch (err) {
      globalIssue('XML_PARSE', 'error', `XML 解析失败：${errorText(err)}`)
      return buildResult([], globalIssues, startedAt, opts)
    }

    const parseError = findParserError(doc)
    if (parseError) {
      globalIssue('XML_PARSE', 'error', `XML 不是格式良好的文档：${parseError.slice(0, 240)}`)
      return buildResult([], globalIssues, startedAt, opts)
    }
    const root = doc.documentElement
    if (!root) {
      globalIssue('XML_EMPTY', 'error', 'XML 没有根元素')
      return buildResult([], globalIssues, startedAt, opts)
    }

    const rootTag = localName(root)
    const partList = firstChild(root, 'part-list')
    if ((rootTag === 'score-partwise' || rootTag === 'score-timewise') && !partList) {
      globalIssue('MISSING_PART_LIST', 'error', '缺少 MusicXML 必需的 part-list，无法可靠建立声部分谱与音轨映射')
      return buildResult([], globalIssues, startedAt, opts)
    }
    const scorePartIds = new Set(children(partList, 'score-part').map((sp) => attr(sp, 'id')).filter(Boolean))
    if (localName(root) === 'score-partwise') {
      const seenPartIds = new Set()
      for (const partEl of children(root, 'part')) {
        const id = attr(partEl, 'id')
        if (!id) {
          globalIssue('MISSING_PART_ID', 'error', 'part 缺少必需的 id，无法与 part-list / 音轨对应')
        } else if (seenPartIds.has(id)) {
          globalIssue('DUPLICATE_PART_ID', 'error', `part id="${id}" 重复，多个声部会被合并或覆盖`)
        } else {
          seenPartIds.add(id)
          if (scorePartIds.size && !scorePartIds.has(id)) {
            globalIssue('PART_ID_NOT_LISTED', 'error', `part id="${id}" 没有对应的 score-part，声部分谱元数据不完整`)
          }
        }
      }
    }

    let normalized
    try {
      normalized = normalizeMeasures(doc, root)
    } catch (err) {
      globalIssue('INTERNAL', 'error', `读取乐谱结构失败：${errorText(err)}`)
      return buildResult([], globalIssues, startedAt, opts)
    }
    if (normalized.error) {
      globalIssue('NOT_MUSICXML', 'error', normalized.error)
      return buildResult([], globalIssues, startedAt, opts)
    }

    const groups = normalized.groups
    const rawMeasures = []
    for (const group of groups) {
      for (const raw of group.measures) rawMeasures.push(raw)
    }
    if (!rawMeasures.length) {
      globalIssue('NO_MEASURES', 'error', '乐谱中没有任何 measure')
      return buildResult([], globalIssues, startedAt, opts)
    }

    // 某些分谱省略拍号：仅在该声部尚未有拍号时，允许借用其它声部同小节的拍号。
    // 已有拍号的声部绝不被覆盖，避免误伤真正的多拍号 / 复拍音乐。
    // 全局拍号与谱表专用拍号分开记录：number="..." 的拍号只跟随它声明的谱表，
    // 不能跨谱表 / 跨声部变成整行拍号（否则左手 9/8 会把右手 4/4 误判溢出阻断）。
    const scoreMeters = new Map()
    for (const raw of rawMeasures) {
      if (scoreMeters.has(raw.index)) continue
      const m = readStartMeters(raw.contentEl)
      if (m.global || m.byStaff.size) scoreMeters.set(raw.index, m)
    }

    for (const group of groups) {
      let divisions = ONE
      let divisionsKnown = false
      let meter = scoreMeters.get(0)?.global || null
      let staffMeters = new Map(scoreMeters.get(0)?.byStaff || [])
      let borrowed = scoreMeters.has(0)
      let lastStaff = ''

      for (const raw of group.measures) {
        if (!borrowed && !meter && scoreMeters.has(raw.index)) {
          const b = scoreMeters.get(raw.index)
          meter = b.global
          staffMeters = new Map(b.byStaff)
          borrowed = true
        }
        const result = scanMeasure(raw, divisions, meter, divisionsKnown, lastStaff, staffMeters)
        divisions = result.divisionsAfter
        divisionsKnown = result.divisionsKnownAfter
        meter = result.meterAfter
        staffMeters = result.staffMetersAfter
        lastStaff = result.staffAfter
        measures.push(result)
      }
    }

    // note id 是主项目连线、点亮和播放事件的绑定键，重复会造成串轨。
    const noteIds = new Map()
    const allElements = Array.from(doc.getElementsByTagName('*'))
    for (const noteEl of allElements.filter((el) => localName(el) === 'note')) {
      const id = noteEl.getAttribute('id')
      if (!id) continue
      if (noteIds.has(id)) {
        globalIssue('DUPLICATE_NOTE_ID', 'error',
          `note id="${id}" 在文档中重复；连线、点亮和 MIDI 事件可能绑定到错误音符`,
          { noteId: id })
      } else noteIds.set(id, 1)
    }

    // 各 part 小节数不一致：无法可靠判断首尾弱起互补，交人工确认。
    const counts = [...new Set(groups.map((g) => g.measures.length))]
    if (counts.length > 1) {
      globalIssue(
        'PART_MEASURE_COUNT',
        'review',
        `各声部小节数不一致：${groups.map((g) => `${g.partName}=${g.measures.length}`).join('，')}`,
      )
    }

    // 总谱各声部的同序号小节通常共用 number。允许所有 part 统一有常量偏移
    // （某些分谱从不同编号开始），只在相对编号漂移时提示人工核对。
    if (groups.length > 1 && groups.every((g) => g.measures.length)) {
      const reference = groups[0]
      const parseNumber = (m) => /^[+-]?\d+$/.test(String(m.number)) ? Number(m.number) : null
      const refNumbers = reference.measures.map((m) => parseNumber(m))
      for (let gi = 1; gi < groups.length; gi++) {
        const g = groups[gi]
        const n = Math.min(refNumbers.length, g.measures.length)
        const offsets = []
        let nonNumeric = false
        for (let i = 0; i < n; i++) {
          const a = refNumbers[i]
          const b = parseNumber(g.measures[i])
          if (a === null || b === null) { nonNumeric = true; break }
          offsets.push(b - a)
        }
        if (nonNumeric) continue // 排练号/字母编号合法，不做数值猜测。
        const unstable = n < 2 ? offsets[0] !== 0 : offsets.some((x) => x !== offsets[0])
        if (unstable) {
          globalIssue('PART_MEASURE_NUMBER', 'review',
            n < 2
              ? `${g.partName} 与 ${reference.partName} 只有一个可对齐小节，但 number 分别为 ${g.measures[0].number} / ${reference.measures[0].number}；无法证明是统一编号偏移，需核对声部对齐`
              : `${g.partName} 与 ${reference.partName} 的小节编号差发生变化（${offsets.slice(0, 8).join(', ')}…）；可能是省略反复区段或编号错误，需核对声部对齐`,
            { partIndex: g.partIndex, otherPartIndex: reference.partIndex })
        }
      }
    }

    validateTupletGroups(measures)
    validateGlobalNotation(measures)
    applyMusicalContext(measures, groups)
    return buildResult(measures, globalIssues, startedAt, opts)
  }

  const ONE = frac(1n, 1n)

  function scanMeasure(raw, inheritedDivisions, inheritedMeter, inheritedDivisionsKnown, inheritedStaff, inheritedStaffMeters) {
    const content = raw.contentEl
    const issues = []
    let divisions = inheritedDivisions || ONE
    let divisionsKnown = !!inheritedDivisionsKnown
    let meter = inheritedMeter && !inheritedMeter.staff ? inheritedMeter : null
    let expectedMeter = meter
    let expectedKnown = !!meter
    let expected = expectedKnown && expectedMeter && expectedMeter.ok && !expectedMeter.unmeasured
      ? expectedMeter.q
      : null
    let pos = ZERO
    let maxEnd = ZERO
    let timingEvents = 0
    let noteCount = 0
    let forwardCount = 0
    let backupCount = 0
    let invalid = false
    let midMeter = false
    let meterUncertainReason = ''
    let wholeRest = false
    let wholeRestMissingDuration = false
    let prevOnset = null
    let activeVoice = null
    let activeStaff = inheritedStaff || ''
    let meterConflict = false
    let ownStartMeter = false
    let timelineUncertain = false
    const uncertaintyReasons = []
    let staffSpecificMeter = !!(inheritedStaffMeters && inheritedStaffMeters.size)
    const staffMeters = new Map(inheritedStaffMeters || [])
    const startMeters = []
    const timeMarks = []
    const voiceTracks = new Map()
    const noteEvents = []
    const notationMarks = []
    const tupletGroups = new Map()
    let previousMelodicEvent = null
    let previousAnyEvent = null
    // chord 必须依附紧邻的前一个音符/和弦组；backup、forward、attributes
    // 或换 voice 都会使上一小节事件失效。跨 staff 但同 voice 是合法跨谱表和弦。
    let chordBase = null
    let chordRootDuration = null
    let chordBarrier = true

    const resultBase = {
      partIndex: raw.part.partIndex,
      partId: raw.part.partId,
      partName: raw.part.partName,
      measureIndex: raw.index,
      measureNumber: raw.number,
      implicit: raw.implicit,
      sourceSequence: raw.sourceSequence,
      isFirst: raw.index === 0,
      isLast: raw.index === raw.part.measures.length - 1,
      totalMeasuresInPart: raw.part.measures.length,
      raw,
    }

    function addIssue(code, severity, message, extra) {
      const issue = Object.assign({
        code,
        severity,
        message,
        partIndex: resultBase.partIndex,
        partId: resultBase.partId,
        partName: resultBase.partName,
        measureIndex: raw.index,
        measureNumber: raw.number,
      }, extra || {})
      issues.push(issue)
      return issue
    }

    function trackFor(voice, staff) {
      const key = `${staff || activeStaff || '?'}|${voice || activeVoice || '?'}`
      let track = voiceTracks.get(key)
      if (!track) {
        track = {
          key,
          voice: voice || activeVoice || '1',
          staff: staff || activeStaff || '',
          minOnset: pos,
          maxEnd: pos,
          intervals: [],
          events: 0,
        }
        voiceTracks.set(key, track)
      }
      if (voice) activeVoice = voice
      if (staff) activeStaff = staff
      track.events++
      return track
    }

    function noteIssue(code, severity, message, noteEl, extra) {
      const voice = textOf(firstChild(noteEl, 'voice')) || ''
      const staff = textOf(firstChild(noteEl, 'staff')) || ''
      const noteId = noteEl && noteEl.getAttribute('id')
      let noteIndex = -1
      if (noteEl) {
        const siblings = children(content, 'note')
        for (let ni = 0; ni < siblings.length; ni++) if (siblings[ni] === noteEl) { noteIndex = ni; break }
      }
      const location = `${voiceLabel(voice, staff)}${noteId ? ` / id=${noteId}` : ''}`
      return addIssue(code, severity, `${location}：${message}`, Object.assign({
        voice, staff, noteIndex, ...(noteId ? { noteId } : {}),
      }, extra || {}))
    }

    function inspectNoteDuration(event, noteEl) {
      const tm = event.timeMod
      if (tm && !tm.ok) {
        noteIssue('INVALID_TIME_MODIFICATION', 'error', tm.error, noteEl)
        event.durationStatus = 'invalid'
        return
      }

      const typeQ = noteTypeQuarters(event.typeText, event.dots)
      const ticksPerQuarter = event.divisions
      const oneTickQ = fDiv(ONE, ticksPerQuarter)
      let expectedQ = null
      let basis = ''

      if (typeQ && !event.isRest && event.divisionsKnown) {
        expectedQ = typeQ
        basis = `type=${event.typeText}${event.dots ? ` + ${event.dots} dot` : ''}`
        if (tm) {
          if (tm.normalType) {
            // 有 normal-type 时，当前音未必是均分的一份（可能是八分+十六分
            // 等混合节奏）。单音公式不适用，统一交给组级总时值核验。
            expectedQ = null
            event.deferTupletGroupCheck = true
          } else {
            expectedQ = fMul(typeQ, frac(tm.normal, tm.actual))
            basis += ` × ${tm.normal}/${tm.actual}`
          }
        }
      }
      // 没有当前音 type 时不猜单音时值；连音组级检查会在同组类型一致时核验总量。

      event.expectedDuration = expectedQ
      if (!expectedQ || event.restMeasure) return

      const diff = fSub(event.writtenDuration, expectedQ)
      const absDiff = fractionAbs(diff)
      event.durationDiff = diff

      // 量化容差：理论 tick 先取最近整数（误差 ≤ 0.5 tick），导出器还可能
      // 因截断/补偿再差 1 tick，因此允许“到最近整数的距离 + 1 tick”。
      // 这不是固定放宽：理论值本身是整数 tick 时仍只允许 1 tick。
      // 显式小数 duration 是精确书写，不享受整数取整豁免。
      let tolerance = DECIMAL_TICK_TOLERANCE
      if (event.integerTicks) {
        const theoryTicks = fMul(expectedQ, ticksPerQuarter)
        const nearest = frac(fractionRound(theoryTicks), 1n)
        const roundingDistance = fractionAbs(fSub(theoryTicks, nearest))
        tolerance = fDiv(fAdd(roundingDistance, ONE), ticksPerQuarter)
      }
      event.durationTolerance = tolerance
      event.durationMismatch = fCmp(absDiff, tolerance) > 0

      if (event.durationMismatch) {
        const diffTicks = fMul(diff, ticksPerQuarter)
        const isTuplet = !!tm
        const code = isTuplet ? 'TUPLET_DURATION_MISMATCH' : 'NOTE_DURATION_MISMATCH'
        // 普通音符的 type 主要是记谱信息，规范不强制与 duration 完全一致；
        // 因此只对连音的理论时值偏差直接报错，普通类型矛盾交人工确认。
        const severity = isTuplet ? 'error' : 'review'
        noteIssue(code, severity,
          `实际 duration=${textOf(firstChild(noteEl, 'duration'))}（${formatFraction(event.writtenDuration)} 拍）与${basis} 的理论值 ${formatFraction(expectedQ)} 相差 ${formatFraction(diff)} 拍（${formatFraction(diffTicks)} ticks），超过当前 divisions 的量化容差 ${formatFraction(tolerance)} 拍`,
          noteEl, {
            expected: formatFraction(expectedQ),
            actual: formatFraction(event.writtenDuration),
            delta: formatFraction(diff),
            expectedValue: fractionToNumber(expectedQ),
            actualValue: fractionToNumber(event.writtenDuration),
            deltaValue: fractionToNumber(diff),
            actualNotes: tm ? tm.actual : undefined,
            normalNotes: tm ? tm.normal : undefined,
            divisions: fractionToNumber(ticksPerQuarter),
            expectedFraction: expectedQ ? { n: expectedQ.n.toString(), d: expectedQ.d.toString() } : undefined,
          })
      }
    }

    function readNotationMarks(noteEl, event) {
      const notations = children(noteEl, 'notations')
      for (const notation of notations) {
        for (const name of ['tied', 'slur', 'tuplet']) {
          for (const markEl of children(notation, name)) {
            const type = attr(markEl, 'type')
            const number = attr(markEl, 'number') || '1'
            const mark = {
              kind: name,
              type,
              number,
              event,
              element: markEl,
              timeOnly: attr(markEl, 'time-only'),
            }
            notationMarks.push(mark)
            if (!event.notationMarks) event.notationMarks = []
            event.notationMarks.push(mark)
            if (name === 'tuplet') {
              const key = number
              if (!tupletGroups.has(key)) tupletGroups.set(key, [])
              tupletGroups.get(key).push(mark)
            }
          }
        }
      }
    }

    function durationInQuarters(el, what) {
      const durationEl = firstChild(el, 'duration')
      if (!durationEl) return { missing: true, q: null }
      const ticks = parseDecimal(textOf(durationEl))
      if (ticks === null || !fIsPositive(ticks)) {
        return { invalid: true, q: null, raw: textOf(durationEl) }
      }
      return { q: fDiv(ticks, divisions), ticks }
    }

    for (const el of childElements(content)) {
      const tag = localName(el)

      if (tag === 'attributes') {
        // 音符中间的 attributes 不打断同一和弦；只有 backup/forward/换 voice
        // 才会破坏 chord 的相邻关系。这里不设置 chordBarrier。
        const divEl = firstChild(el, 'divisions')
        if (divEl) {
          const nextDiv = parseDecimal(textOf(divEl))
          if (!nextDiv || !fIsPositive(nextDiv)) {
            invalid = true
            addIssue('INVALID_DIVISIONS', 'error', `divisions 无效：${textOf(divEl)}`)
          } else {
            if (timingEvents > 0 && divisionsKnown && !fEq(nextDiv, divisions)) {
              timelineUncertain = true
              uncertaintyReasons.push('divisions 在小节中部改变，前后 tick 的换算需按位置分别处理')
            }
            divisions = nextDiv
            divisionsKnown = true
          }
        }

        const staffDeclaredHere = []
        for (const timeEl of children(el, 'time')) {
          const parsed = readTimeSignature(timeEl)
          const timeStaff = attr(timeEl, 'number') || null
          parsed.staff = timeStaff
          if (!parsed.ok) {
            invalid = true
            addIssue('INVALID_TIME', 'error', parsed.error)
            continue
          }
          if (timeStaff) {
            staffSpecificMeter = true
            staffMeters.set(timeStaff, parsed)
            staffDeclaredHere.push([timeStaff, parsed])
          } else {
            // 全局拍号作用于整行：清掉此前继承的谱表专用拍号，但保留同一 attributes 内已声明的
            staffMeters.clear()
            for (const [k, v] of staffDeclaredHere) staffMeters.set(k, v)
          }
          const sameAsStart = expectedMeter && expectedMeter.ok && parsed.ok &&
            expectedMeter.unmeasured === parsed.unmeasured &&
            (parsed.unmeasured || fEq(expectedMeter.q, parsed.q))
          const mark = {
            meter: parsed,
            eventIndex: timingEvents,
            atStart: timingEvents === 0,
            pos,
            maxEnd,
            sameAsStart,
          }
          timeMarks.push(mark)
          if (timingEvents === 0) {
            // 小节真正开始前（包括第一个音符前）的全局拍号 = 本小节拍号。
            // 谱表专用拍号（number="..."）只描述该谱表：不覆盖全局拍号、不参与
            // 全局起始拍号冲突判断、也不写入跨小节继承的全局拍号。
            if (!timeStaff) {
              if (ownStartMeter && expectedMeter && expectedMeter.ok && parsed.ok && !sameAsStart) {
                meterConflict = true
                addIssue('CONFLICTING_TIME', 'error',
                  `同一小节开头出现互相冲突的拍号：${expectedMeter.label} / ${parsed.label}`)
              }
              expectedMeter = parsed
              // 起始拍号可能与继承自上一小节的拍号不同（例如 9/8 → 4/4）。
              // 必须立即同步 expected：下方 rest measure="yes" 的时值归一化和
              // backup 都发生在扫描过程中，不能仍沿用上一小节的长度。
              expected = parsed.ok && !parsed.unmeasured ? parsed.q : null
              meter = parsed
              ownStartMeter = true
              expectedKnown = true
            }
            startMeters.push(parsed)
          } else {
            // 先记录；扫描结束后根据其后是否还有音乐，区分“小节中部换拍”
            // 与“写在小节末尾、实际给下一小节用的拍号”。谱表专用拍号不改写全局继承。
            if (!timeStaff) meter = parsed
          }
        }
        continue
      }

      if (tag === 'note') {
        timingEvents++
        noteCount++
        const offsetEl = firstChild(el, 'offset')
        if (offsetEl && parseDecimal(textOf(offsetEl)) && !fIsZero(parseDecimal(textOf(offsetEl)))) {
          timelineUncertain = true
          uncertaintyReasons.push(`存在非零 <offset>${textOf(offsetEl)}</offset>，其声音位置与小节时间线需单独确认`)
        }
        const grace = !!firstChild(el, 'grace')
        const chord = !!firstChild(el, 'chord')
        const restEl = firstChild(el, 'rest')
        const isRest = !!restEl
        const restMeasure = isRest && attr(restEl, 'measure') === 'yes'
        const voice = textOf(firstChild(el, 'voice')) || activeVoice || '1'
        const staffText = textOf(firstChild(el, 'staff'))
        const typeText = textOf(firstChild(el, 'type'))
        const dots = children(el, 'dot').length
        const timeMod = readTimeModification(el)
        const pitch = readPitch(el)
        const tieEls = children(el, 'tie')
        const tieTypes = tieEls.map((tieEl) => attr(tieEl, 'type')).filter(Boolean)
        const tieTimeOnly = tieEls.map((tieEl) => attr(tieEl, 'time-only')).filter(Boolean).join(',')
        const track = trackFor(voice, staffText)
        const staff = track.staff
        const hasValidChordBase = chord && !chordBarrier && chordBase && chordBase.voice === voice

        const event = {
          element: el,
          voice,
          staff,
          chord,
          grace,
          isRest,
          restMeasure,
          typeText,
          dots,
          timeMod,
          pitch,
          tieTypes,
          tieTimeOnly,
          onset: pos,
          duration: ZERO,
          end: pos,
          measure: null,
          partIndex: resultBase.partIndex,
          measureIndex: raw.index,
          measureNumber: raw.number,
          sequence: noteEvents.length,
        }

        if (grace) {
          // 装饰音不占时间，但音高/cue tie 等内容模型错误仍需拦截。
          if (tieTypes.length && firstChild(el, 'cue')) {
            invalid = true
            noteIssue('CUE_TIE_FORBIDDEN', 'error', 'cue 装饰音的内容模型不允许 tie', el)
          }
          if (!pitch && !isRest && !firstChild(el, 'unpitched')) {
            invalid = true
            noteIssue('MISSING_PITCH', 'error', '装饰音也必须有 pitch、unpitched 或 rest', el)
          } else if (pitch === null && !isRest && firstChild(el, 'pitch')) {
            invalid = true
            noteIssue('INVALID_PITCH', 'error', '装饰音 pitch 的 step/alter/octave 无效', el)
          }
          // 装饰音通常省略 duration；部分导出器写 0。二者都不占小节时值。
          const durationEl = firstChild(el, 'duration')
          const durationText = textOf(durationEl)
          if (durationEl && durationText && durationText !== '0') {
            noteIssue('GRACE_DURATION', 'review',
              `装饰音写了非零 duration=${durationText}；它不应改变小节时间线，需确认是否误把普通音符标成装饰音`, el)
          }
          if (chord && !hasValidChordBase) {
            noteIssue('ORPHAN_GRACE_CHORD', 'error', '带 chord 的装饰音前没有紧邻且同 voice 的基音，无法确定与哪个音同时发声', el)
          }
          event.onset = hasValidChordBase ? chordBase.onset : pos
          noteEvents.push(event)
          readNotationMarks(el, event)
          if (!chord) {
            prevOnset = pos
            previousMelodicEvent = event
          }
          previousAnyEvent = event
          chordBase = event
          if (!chord) chordRootDuration = ZERO
          chordBarrier = false
          continue
        }

        const dur = durationInQuarters(el, 'note')
        if (dur.missing && restMeasure) {
          // <rest measure="yes"/> 允许省略 duration：它表示整小节休止。
          wholeRest = true
          wholeRestMissingDuration = true
          event.restDurationMissing = true
          noteEvents.push(event)
          readNotationMarks(el, event)
          if (!chord) {
            prevOnset = pos
            track.lastBase = event
            previousMelodicEvent = event
          }
          previousAnyEvent = event
          chordBase = event
          chordBarrier = false
          continue
        }
        if (dur.missing) {
          invalid = true
          noteIssue('MISSING_DURATION', 'error', '缺少 duration，无法证明小节时值', el)
          noteEvents.push(event)
          chordBarrier = true
          continue
        }
        if (dur.invalid) {
          invalid = true
          noteIssue('INVALID_DURATION', 'error', `duration 非正整数/小数：${dur.raw}`, el)
          noteEvents.push(event)
          chordBarrier = true
          continue
        }

        let onset = pos
        if (chord) {
          if (!hasValidChordBase) {
            invalid = true
            track.orphanChord = true
            noteIssue('ORPHAN_CHORD', 'error', 'chord 音符前没有紧邻且同 voice 的基音；跨谱表和弦可复用前音，但不能跨 backup/forward 或换 voice', el)
          } else {
            onset = chordBase.onset
            track.orphanChord = false
          }
        } else {
          prevOnset = pos
        }

        // rest measure="yes" 的语义是“完整小节休止”。部分导出器在 3/4 等
        // 拍号里仍写全音符 duration=4；此时以整小节语义为准，不制造假溢出。
        let audibleDur = dur.q
        if (restMeasure && expected && !midMeter) audibleDur = expected
        const end = fAdd(onset, audibleDur)
        event.onset = onset
        event.duration = audibleDur
        event.writtenDuration = dur.q
        event.end = end
        event.divisions = divisions
        event.divisionsKnown = divisionsKnown
        event.durationTicks = dur.ticks
        event.integerTicks = BigInt(dur.ticks.d) === 1n
        event.cue = !!firstChild(el, 'cue')
        if (event.cue && tieTypes.length) {
          invalid = true
          noteIssue('CUE_TIE_FORBIDDEN', 'error', 'cue 是静音提示音，MusicXML 的 cue 内容模型不允许 tie；请删除 cue 或改用普通音符', el)
        }
        if (chord && hasValidChordBase && chordRootDuration && fCmp(event.writtenDuration, chordRootDuration) > 0) {
          invalid = true
          noteIssue('CHORD_DURATION_OVERFLOW', 'error',
            `和弦副音时长 ${formatFraction(event.writtenDuration)} 拍不能长于根音 ${formatFraction(chordRootDuration)} 拍；副音可以更短，但不能让和弦超出根音终点`, el,
            codeExtra(chordRootDuration, event.writtenDuration, fSub(event.writtenDuration, chordRootDuration)))
        }
        if (!pitch && !isRest && !firstChild(el, 'unpitched')) {
          invalid = true
          noteIssue('MISSING_PITCH', 'error', '音符必须有 pitch、unpitched 或 rest 之一；当前无法确定它是乐音、打击乐还是休止', el)
        } else if (pitch === null && !isRest && firstChild(el, 'pitch')) {
          invalid = true
          noteIssue('INVALID_PITCH', 'error', 'pitch 的 step/alter/octave 无效，无法用于延音线同音高匹配', el)
        }
        noteEvents.push(event)
        readNotationMarks(el, event)

        // 同一声部的非 chord 音符不应在上一音尚未结束时开始。跨谱表/跨声部
        // 使用不同 track，因此不会把钢琴左右手误判成重叠。
        if (!chord && track.lastSoundingEnd && !track.orphanChord && fCmp(onset, track.lastSoundingEnd) < 0) {
          noteIssue('VOICE_OVERLAP', 'error',
            `本音起点 ${formatFraction(onset)} 早于同一声部上一音终点 ${formatFraction(track.lastSoundingEnd)}；若它们应同时发声，应使用 chord 或拆分声部`, el,
            { previousEnd: formatFraction(track.lastSoundingEnd), onset: formatFraction(onset) })
        }
        inspectNoteDuration(event, el)

        maxEnd = fMax(maxEnd, end)
        track.maxEnd = fMax(track.maxEnd, end)
        track.intervals.push({ start: onset, end })
        if (fCmp(onset, track.minOnset) < 0) track.minOnset = onset
        if (!chord) {
          pos = fAdd(pos, audibleDur)
          track.lastBase = event
          track.lastSoundingEnd = end
          previousMelodicEvent = event
        }
        if (restMeasure) {
          wholeRest = true
          track.wholeRest = true
        }
        previousAnyEvent = event
        chordBase = event
        if (!chord) chordRootDuration = event.duration
        chordBarrier = false
        continue
      }

      if (tag === 'forward') {
        chordBase = null
        chordRootDuration = null
        chordBarrier = true
        timingEvents++
        forwardCount++
        const dur = durationInQuarters(el, 'forward')
        if (!dur.q) {
          invalid = true
          addIssue(dur.missing ? 'MISSING_FORWARD_DURATION' : 'INVALID_FORWARD_DURATION', 'error',
            dur.missing ? 'forward 缺少 duration' : `forward 的 duration 无效：${dur.raw || ''}`)
          continue
        }
        pos = fAdd(pos, dur.q)
        maxEnd = fMax(maxEnd, pos)
        // forward 表示当前声部的空白时间，计入该声部的覆盖范围；
        // 否则“音符 + forward 补齐”会被误判成声部提前结束。
        const fwdTrack = trackFor(activeVoice || '1', activeStaff)
        const fwdStart = fSub(pos, dur.q)
        fwdTrack.maxEnd = fMax(fwdTrack.maxEnd, pos)
        fwdTrack.intervals.push({ start: fwdStart, end: pos })
        continue
      }

      if (tag === 'backup') {
        chordBase = null
        chordRootDuration = null
        chordBarrier = true
        timingEvents++
        backupCount++
        const dur = durationInQuarters(el, 'backup')
        if (!dur.q) {
          invalid = true
          addIssue(dur.missing ? 'MISSING_BACKUP_DURATION' : 'INVALID_BACKUP_DURATION', 'error',
            dur.missing ? 'backup 缺少 duration' : `backup 的 duration 无效：${dur.raw || ''}`)
          continue
        }
        if (fCmp(dur.q, pos) > 0) {
          invalid = true
          addIssue('BACKUP_BEFORE_BAR_START', 'error',
            `backup 回退 ${formatFraction(dur.q)}，超过当前已前进的 ${formatFraction(pos)}，会回到小节起点之前`)
          pos = ZERO
        } else {
          pos = fSub(pos, dur.q)
        }
        continue
      }
    }

    // 小节末尾、其后再无音符/forward 的拍号视为下一小节的边界拍号；
    // 只有其后仍有音乐的中部换拍才让本小节进入“无法按单一拍号断言”。
    for (const mark of timeMarks) {
      const hasMusicAfter = mark.eventIndex < timingEvents
      if (!hasMusicAfter || mark.atStart || mark.meter.staff) continue
      // 有些导出器会在 backup 后的第二声部再次复制相同拍号；
      // 只要与本小节起始拍号相同，就不是“中部换拍”，与它出现的位置无关。
      if (expectedMeter && expectedMeter.ok && mark.meter.ok &&
          expectedMeter.unmeasured === mark.meter.unmeasured &&
          (expectedMeter.unmeasured || fEq(expectedMeter.q, mark.meter.q))) {
        continue
      }
      midMeter = true
      meterUncertainReason = '拍号出现在小节中部且其后仍有音乐，无法按单一整小节长度可靠断言'
      break
    }

    expected = expectedKnown && expectedMeter && expectedMeter.ok && !expectedMeter.unmeasured
      ? expectedMeter.q
      : null
    const unmeasured = !!(expectedMeter && expectedMeter.ok && expectedMeter.unmeasured)
    let actual = maxEnd
    const rawActual = maxEnd
    const tupletMelodicEvents = noteEvents.filter((e) => !e.grace && !e.chord && e.timeMod && e.timeMod.ok)
    let measureQuantizationTolerance = ZERO
    if (tupletMelodicEvents.length) {
      // 每个连音音最多 1 tick 的取整误差；只对包含连音的小节放宽总时值。
      measureQuantizationTolerance = fMul(frac(tupletMelodicEvents.length), fDiv(ONE, divisions))
    }
    function withinMeasureTolerance(delta) {
      return fCmp(fractionAbs(delta), measureQuantizationTolerance) <= 0
    }

    // 声部级检查：不能因为另一个声部填满整小节，就忽略当前声部的溢出。
    const trackList = [...voiceTracks.values()]
    const coveredIntervals = trackList
      .flatMap((tr) => tr.intervals)
      .sort((a, b) => fCmp(a.start, b.start) || fCmp(a.end, b.end))
    let coveredEnd = ZERO
    let coverageReachesStart = false
    let coverageHasInternalGap = false
    for (const interval of coveredIntervals) {
      if (fCmp(interval.end, coveredEnd) <= 0) continue
      if (fCmp(interval.start, coveredEnd) > 0 && coverageReachesStart) {
        coverageHasInternalGap = true
      }
      if (fCmp(interval.start, coveredEnd) <= 0) {
        coveredEnd = interval.end
        coverageReachesStart = true
      }
    }
    if (coverageReachesStart && fCmp(coveredEnd, maxEnd) < 0) maxEnd = coveredEnd
    const trackSummary = trackList.map((tr) => ({
      key: tr.key,
      voice: tr.voice,
      staff: tr.staff,
      minOnset: fractionToNumber(tr.minOnset),
      maxEnd: fractionToNumber(tr.maxEnd),
      wholeRest: !!tr.wholeRest,
    }))
    const sameStaffMultiVoice = (() => {
      const byStaff = new Map()
      for (const tr of trackList) {
        const key = tr.staff || '1'
        byStaff.set(key, (byStaff.get(key) || 0) + 1)
      }
      return [...byStaff.values()].some((n) => n > 1)
    })()

    // 谱表专用拍号（含从上一小节继承的）与全局拍号长度不同时（如左手 9/8、右手 4/4），
    // 整小节共用的 expected 不能套到所有声部上；交给 STAFF_TIME_DIFFERS 人工确认而非报溢出阻断。
    const staffMeterList = [...staffMeters.values()].filter((m) => m.ok)
    const staffMeterConflictsGlobal = staffMeterList.length > 0 && !!expectedMeter && expectedMeter.ok &&
      staffMeterList.some((m) => m.staff &&
        (m.unmeasured !== expectedMeter.unmeasured || (!m.unmeasured && !fEq(m.q, expectedMeter.q))))
    const differingStaffMeters = staffMeterConflictsGlobal

    if (expected && !unmeasured && !midMeter && !differingStaffMeters) {
      for (const tr of trackList) {
        if (tr.wholeRest) continue
        if (fCmp(tr.maxEnd, expected) > 0) {
          const over = fSub(tr.maxEnd, expected)
          addIssue('VOICE_OVERFLOW', 'error',
            `${voiceLabel(tr.voice, tr.staff)} 超出小节：终点 ${formatFraction(tr.maxEnd)}，应有 ${formatFraction(expected)}，超出 ${formatFraction(over)}`,
            Object.assign({ voice: tr.voice, staff: tr.staff, track: tr.key },
              codeExtra(expected, tr.maxEnd, over)))
        }
      }

      // 不检查“某声部提前结束”：多声部中一个声部只写前半小节，剩余部分
      // 默认就是休止，其它声部仍可能把整小节填满。把这种常见导出习惯报成
      // 缺拍会误伤合法文件。整小节时间线的 UNDERFULL 已在下方统一检查。
    }

    // 整小节休止以 rest measure="yes" 的语义为准；若其 duration 写短/省略，
    // 不把它误报成缺拍。若同时还有其它声部溢出，maxEnd 仍会抓住溢出。
    if (wholeRest && expected && fCmp(actual, expected) < 0) actual = expected

    const result = Object.assign({}, resultBase, {
      expected,
      actual,
      rawActual,
      divisionsAfter: divisions,
      divisionsKnownAfter: divisionsKnown,
      staffAfter: activeStaff,
      meterAfter: meter,
      staffMetersAfter: staffMeters,
      noteCount,
      forwardCount,
      backupCount,
      wholeRest,
      wholeRestMissingDuration,
      midMeter,
      unmeasured,
      meterConflict,
      voiceTracks: trackSummary,
      noteEvents,
      notationMarks,
      contentEl: raw.contentEl,
      measureEl: raw.measureEl,
      invalid,
      issues,
      status: 'ok',
      expectedText: formatFraction(expected),
      actualText: formatFraction(actual),
      rawActualText: formatFraction(rawActual),
      differenceText: expected ? formatFraction(fSub(actual, expected)) : '—',
      quantizationTolerance: measureQuantizationTolerance,
    })

    if (invalid) {
      result.status = 'error'
    } else if (unmeasured) {
      result.status = 'allowed'
      addIssue('UNMEASURED', 'info', 'senza misura（无拍号/自由节拍），不按固定小节长度检查')
    } else if (midMeter) {
      result.status = 'review'
      addIssue('MID_MEASURE_TIME', 'review', meterUncertainReason)
    } else if (timelineUncertain && fEq(actual, expected)) {
      result.status = 'review'
      addIssue('TIMELINE_UNCERTAIN', 'review', [...new Set(uncertaintyReasons)].join('；'))
    } else if (staffSpecificMeter && staffMeterList.length > 0 &&
      (staffMeterConflictsGlobal || !expectedMeter || !expectedMeter.ok)) {
      const lengths = new Set(staffMeterList.filter((m) => !m.unmeasured).map((m) => formatFraction(m.q)))
      if (expected && !unmeasured) lengths.add(formatFraction(expected))
      if (lengths.size > 1) {
        const labels = [...new Set([
          expectedMeter && expectedMeter.ok ? expectedMeter.label : null,
          ...staffMeterList.map((m) => m.label),
        ].filter(Boolean))]
        result.status = 'review'
        addIssue('STAFF_TIME_DIFFERS', 'review',
          `不同谱表使用不同拍号（${labels.join(' / ')}），不能用单一小节长度断言整体溢出或不满；需按谱表分别确认`)
      } else if (!expected) {
        result.status = 'review'
        addIssue('NO_TIME', 'review', '拍号只作用于指定谱表，尚未找到适用于整行的拍号')
      }
    } else if (!expected) {
      result.status = 'review'
      addIssue('NO_TIME', 'review', '尚无有效拍号，无法判断本小节应有的时值；未按默认 4/4 猜测')
    } else if (fCmp(actual, expected) > 0 && !withinMeasureTolerance(fSub(actual, expected))) {
      const over = fSub(actual, expected)
      result.status = 'error'
      addIssue('OVERFLOW', 'error',
        `时值溢出：实有 ${formatFraction(actual)}，应有 ${formatFraction(expected)}，超出 ${formatFraction(over)}`,
        codeExtra(expected, actual, over))
    } else if (fCmp(actual, expected) < 0 && !withinMeasureTolerance(fSub(expected, actual))) {
      const deficit = fSub(expected, actual)
      result.underfull = true
      result.deficit = deficit
      result.status = 'review' // 由 applyMusicalContext 按首尾/弱起规则最终定级
      addIssue('UNDERFULL_PENDING', 'review',
        `时值不满：实有 ${formatFraction(actual)}，应有 ${formatFraction(expected)}，缺少 ${formatFraction(deficit)}`,
        codeExtra(expected, actual, fSub(actual, expected)))
    } else if (wholeRestMissingDuration) {
      result.status = 'allowed'
      addIssue('WHOLE_REST', 'info', '整小节休止省略 duration，按整小节休止处理')
    }

    return result
  }

  function validateTupletGroups(measures) {
    // 连续、同轨道、同 time-modification 的非和弦旋律音视为一个连音组。
    // 不强行要求它与 <tuplet> 显示记号一一对应：很多导出只写 time-modification。
    for (const m of measures) {
      let run = []
      let lastKey = ''
      for (const ev of m.noteEvents) {
        if (ev.grace || ev.chord || ev.isRest || !ev.timeMod || !ev.timeMod.ok) {
          checkRun(run)
          run = []
          lastKey = ''
          continue
        }
        const key = [ev.staff, ev.voice, ev.timeMod.actual, ev.timeMod.normal].join('|')
        if (key !== lastKey) {
          checkRun(run)
          run = []
        }
        run.push({ m, ev })
        lastKey = key
      }
      checkRun(run)
    }

    function checkRun(run) {
      if (run.length < 2) return
      const first = run[0].ev
      const declared = readGroupDeclaredActual(run)
      const tupletType = readGroupTupletType(run)
      const normalQ = first.timeMod.normalType
        ? noteTypeQuarters(first.timeMod.normalType, first.timeMod.normalDots)
        : null
      const uniformTypeQ = noteTypeQuarters(first.typeText, first.dots)
      const mixedTypes = new Set(run.map(({ ev }) => `${ev.typeText}|${ev.dots}`)).size > 1

      // 整组理论长度：优先 normal-type（它描述 normal-notes 的类型）；
      // 否则在类型统一时，用当前 type × normal-notes。
      let theoryTotal = null
      if (normalQ) theoryTotal = fMul(normalQ, frac(first.timeMod.normal))
      else if (!mixedTypes && uniformTypeQ) theoryTotal = fMul(uniformTypeQ, frac(first.timeMod.normal))
      else if (tupletType && declared === run.length) {
        const q = noteTypeQuarters(tupletType, 0)
        if (q) theoryTotal = fMul(q, frac(first.timeMod.normal))
      }
      if (!theoryTotal) return

      let actualSum = ZERO
      let tolerance = ZERO
      let prevEnd = null
      for (const { ev } of run) {
        actualSum = fAdd(actualSum, ev.writtenDuration)
        tolerance = fAdd(tolerance, fDiv(ONE, ev.divisions || ONE))
        if (prevEnd && !fEq(prevEnd, ev.onset)) return // 有空档：不把多组硬并成一组。
        prevEnd = ev.end
      }
      const diff = fSub(actualSum, theoryTotal)
      if (fCmp(fractionAbs(diff), tolerance) <= 0) return
      // 有逐音 type 检查时，避免同一偏差在组级重复刷屏；混合类型没有逐音
      // 可靠理论值，因此即使存在 type 也输出组级问题。
      if (!mixedTypes && !first.deferTupletGroupCheck && run.every(({ ev }) => ev.typeText)) return
      const m = run[0].m
      globalIssueForEvent(m, first, 'TUPLET_GROUP_DURATION_MISMATCH', 'error',
        `连音组 ${first.timeMod.actual}:${first.timeMod.normal} 共 ${run.length} 音，实际总时值 ${formatFraction(actualSum)} 拍，理论 ${formatFraction(theoryTotal)} 拍，相差 ${formatFraction(diff)} 拍，超过整组量化容差`,
        {
          expected: formatFraction(theoryTotal), actual: formatFraction(actualSum),
          delta: formatFraction(diff), count: run.length,
        })
    }
  }

  function readGroupDeclaredActual(run) {
    for (const { ev } of run) {
      for (const mark of ev.notationMarks || []) {
        if (mark.kind !== 'tuplet' || mark.type !== 'start') continue
        const actual = firstChild(mark.element, 'tuplet-actual')
        const n = parsePositiveInt(textOf(firstChild(actual, 'tuplet-number')))
        if (n) return n
      }
    }
    return null
  }

  function readGroupTupletType(run) {
    let found = null
    for (const { ev } of run) {
      const marks = ev.notationMarks || []
      const starts = marks.filter((x) => x.kind === 'tuplet' && x.type === 'start')
      if (!starts.length) continue
      for (const mark of starts) {
        const actual = firstChild(mark.element, 'tuplet-actual')
        const type = textOf(firstChild(actual, 'tuplet-type'))
        if (type) {
          if (found && found !== type) return null
          found = type
        }
      }
    }
    return found
  }

  function globalIssueForEvent(m, event, code, severity, message, extra) {
    const issue = {
      code,
      severity,
      message,
      partIndex: m.partIndex,
      partId: m.partId,
      partName: m.partName,
      measureIndex: m.measureIndex,
      measureNumber: m.measureNumber,
      voice: event.voice,
      staff: event.staff,
    }
    if (event.element) {
      const noteId = event.element.getAttribute('id')
      if (noteId) issue.noteId = noteId
      if (m.contentEl) {
        const siblings = children(m.contentEl, 'note')
        for (let ni = 0; ni < siblings.length; ni++) if (siblings[ni] === event.element) { issue.noteIndex = ni; break }
      }
    }
    Object.assign(issue, extra || {})
    m.issues.push(issue)
    return issue
  }

  function validateGlobalNotation(measures) {
    const byPart = new Map()
    for (const m of measures) {
      if (!byPart.has(m.partIndex)) byPart.set(m.partIndex, [])
      byPart.get(m.partIndex).push(m)
    }

    for (const partMeasures of byPart.values()) {
      const tracks = new Map()
      const allEntries = []
      for (const m of partMeasures) {
        for (const event of m.noteEvents) {
          const key = `${event.staff || '?'}|${event.voice || '?'}`
          if (!tracks.has(key)) tracks.set(key, [])
          const item = { m, event }
          tracks.get(key).push(item)
          allEntries.push(item)
        }
      }

      const tieIndex = buildTieGroupIndex(allEntries)
      for (const current of allEntries) {
        const ev = current.event
        if (ev.grace || ev.isRest || !ev.pitch || ev.cue) continue
        const starts = ev.tieTypes.includes('start')
        const stops = ev.tieTypes.includes('stop')
        if (!starts && !stops) continue
        const selfRepeatTie = starts && stops
        if (selfRepeatTie) continue

        if (starts) {
          const candidate = findTieChordCandidate(current, tieIndex, 'forward')
          if (!candidate) {
            globalIssueForEvent(current.m, ev, 'TIE_START_UNMATCHED', 'review',
              `延音线 start 后没有找到相邻的同音高 stop（${pitchLabel(ev.pitch)}）；可能通向反复/Coda，也可能漏写 stop`)
          } else {
            if (!candidate.event.tieTypes.includes('stop')) {
              globalIssueForEvent(current.m, ev, 'TIE_PAIR_MISSING_STOP', 'error',
                `延音线 start 指向的相邻同音高音符没有 stop：${pitchLabel(ev.pitch)}，小节 ${candidate.m.measureNumber}`)
            }
            checkTieAdjacency(current, candidate, 'start')
          }
        }

        if (stops) {
          const candidate = findTieChordCandidate(current, tieIndex, 'backward')
          if (!candidate) {
            const repeatBoundary = hasRepeatOrJumpContext(partMeasures, current.m) || !!ev.tieTimeOnly
            globalIssueForEvent(current.m, ev, 'TIE_STOP_UNMATCHED', repeatBoundary ? 'review' : 'error',
              repeatBoundary
                ? `反复/跳转或 time-only 边界的延音线 stop 未在当前线性顺序中找到同音高 start（${pitchLabel(ev.pitch)}）；可能通向反复/Coda，需确认`
                : `延音线 stop 前没有找到相邻的同音高 start（${pitchLabel(ev.pitch)}）`)
          } else {
            if (!candidate.event.tieTypes.includes('start')) {
              const repeatBoundary = hasRepeatOrJumpContext(partMeasures, current.m) || !!ev.tieTimeOnly
              globalIssueForEvent(current.m, ev, 'TIE_PAIR_MISSING_START', repeatBoundary ? 'review' : 'error',
                repeatBoundary
                  ? `反复/跳转边界处相邻同音高音符没有 tie start：${pitchLabel(ev.pitch)}，小节 ${candidate.m.measureNumber}；需结合反复顺序确认`
                  : `延音线 stop 对应的相邻同音高音符没有 start：${pitchLabel(ev.pitch)}，小节 ${candidate.m.measureNumber}`)
            }
            checkTieAdjacency(candidate, current, 'stop')
          }
        }
      }

      validateSlurAndTupletPairs(partMeasures, tracks)
    }
  }

  function hasRepeatOrJumpContext(partMeasures, m) {
    const index = partMeasures.indexOf(m)
    const measuresToCheck = index > 0 ? [partMeasures[index - 1], m] : [m]
    for (const item of measuresToCheck) {
    for (const root of [item.raw.contentEl, item.raw.measureEl]) {
      if (!root) continue
      for (const barline of children(root, 'barline')) {
        if (firstChild(barline, 'repeat') || firstChild(barline, 'ending')) return true
      }
      for (const direction of children(root, 'direction')) {
        const words = textOf(firstChild(direction, 'words')) + ' ' +
          children(direction, 'direction-type').map((d) => textOf(firstChild(d, 'words'))).join(' ')
        if (/\b(?:D\.?\s*C\.?|D\.?\s*S\.?|da\s+capo|dal\s+segno|coda|fine)\b/i.test(words)) return true
        if (children(direction, 'sound').some((s) => attr(s, 'dacapo') === 'yes' || attr(s, 'dalsegno') || attr(s, 'tocoda') || attr(s, 'fine'))) return true
      }
    }
    }
    return false
  }

  function buildTieGroupIndex(allEntries) {
    const byTrack = new Map()
    for (const item of allEntries) {
      const ev = item.event
      if (ev.grace || ev.cue) continue // 装饰音不占时间；cue 不参与音响延音。
      const trackKey = `${ev.staff || '?'}|${ev.voice || '?'}`
      if (!byTrack.has(trackKey)) byTrack.set(trackKey, [])
      byTrack.get(trackKey).push(item)
    }

    const index = new Map()
    for (const [trackKey, entries] of byTrack) {
      // 以 (小节, onset) 建立和弦组；rest / unpitched 也保留为“屏障”，
      // 防止延音线越过空隙去配更远的同音高。
      const groups = []
      const groupMap = new Map()
      for (const item of entries) {
        const ev = item.event
        const key = `${ev.measureIndex}|${ev.onset.n}/${ev.onset.d}`
        let group = groupMap.get(key)
        if (!group) {
          group = { m: item.m, onset: ev.onset, items: [] }
          groupMap.set(key, group)
          groups.push(group)
        }
        group.items.push(item)
      }
      groups.sort((a, b) => a.m.measureIndex - b.m.measureIndex || fCmp(a.onset, b.onset))
      const itemGroup = new Map()
      for (const group of groups) for (const item of group.items) itemGroup.set(item, group)
      index.set(trackKey, { groups, itemGroup })
    }
    return index
  }

  function findTieChordCandidate(current, index, direction) {
    const ev = current.event
    const trackKey = `${ev.staff || '?'}|${ev.voice || '?'}`
    const track = index.get(trackKey)
    if (!track) return null
    const currentGroup = track.itemGroup.get(current)
    if (!currentGroup) return null
    const gi = track.groups.indexOf(currentGroup)
    const nextGroup = track.groups[gi + (direction === 'forward' ? 1 : -1)]
    if (!nextGroup) return null
    return nextGroup.items.find((item) =>
      item.event.pitch && item.event.pitch.soundingKey === ev.pitch.soundingKey) || null
  }

  function checkTieAdjacency(fromItem, toItem, originCode) {
    const a = fromItem.event
    const b = toItem.event
    if (!a.end || !b.onset) return
    const sameMeasure = fromItem.m === toItem.m
    if (sameMeasure) {
      if (!fEq(a.end, b.onset)) {
        globalIssueForEvent(toItem.m, b, 'TIE_NOT_ADJACENT', 'error',
          `延音线两端之间有空隙或重叠：前音终点 ${formatFraction(a.end)}，后音起点 ${formatFraction(b.onset)}`)
      }
    } else if (toItem.m.measureIndex === fromItem.m.measureIndex + 1) {
      // 跨小节延音通常要求前音结束于小节末尾、后音从新小节起点进入。
      // 弱起或非等长小节没有统一的 4/4 原点，不能套用固定小节长度。
      const fromFull = fromItem.m.expected && fEq(fromItem.m.actual, fromItem.m.expected)
      if (fromFull && !fIsZero(b.onset)) {
        globalIssueForEvent(toItem.m, b, 'TIE_NOT_AT_BAR_START', 'error',
          `跨小节延音线的后音没有从新小节起点开始，而是在 ${formatFraction(b.onset)} 拍处进入`)
      }
    }
    void originCode
  }

  function pitchLabel(pitch) {
    return `${pitch.step}${pitch.alter.n === 0n ? '' : ` alter=${formatFraction(pitch.alter)}`}${pitch.octave}`
  }

  function validateSlurAndTupletPairs(partMeasures, tracks) {
    const stacks = new Map()
    const tupletSpans = []
    for (const m of partMeasures) {
      for (const mark of m.notationMarks) {
        if (mark.kind === 'tied') continue
        if (mark.type === 'continue') continue // 跨系统/跨页的延续标记，不是新的未闭合起点。
        if (mark.type !== 'start' && mark.type !== 'stop') {
          globalIssueForEvent(m, mark.event, 'INVALID_NOTATION_TYPE', 'error',
            `${mark.kind} 的 type 无效：${mark.type || '(空)'}`)
          continue
        }
        const trackKey = `${mark.event.staff || '?'}|${mark.event.voice || '?'}`
        const key = `${mark.kind}|${mark.number}|${trackKey}`
        const globalKey = `${mark.kind}|${mark.number}`
        if (mark.type === 'start') {
          if (!stacks.has(key)) stacks.set(key, [])
          stacks.get(key).push(mark)
        } else if (mark.type === 'stop') {
          let stack = stacks.get(key)
          let matchedKey = key
          if (!stack || !stack.length) {
            // 跨谱表/跨声部圆滑线：允许用 kind+number 找到唯一未闭合 start。
            const candidates = [...stacks.entries()].filter(([k, v]) =>
              k.startsWith(globalKey + '|') && v.length)
            if (candidates.length === 1) {
              matchedKey = candidates[0][0]
              stack = candidates[0][1]
            }
          }
          if (!stack || !stack.length) {
            globalIssueForEvent(m, mark.event, `${mark.kind.toUpperCase()}_STOP_UNMATCHED`, 'error',
              `${mark.kind} number=${mark.number} 的 stop 没有对应 start（${trackKey}）`)
          } else {
            const start = stack.pop()
            if (mark.kind === 'tuplet') tupletSpans.push({ start, stop: mark, trackKey, matchedKey })
          }
        }
      }
    }
    for (const [key, stack] of stacks) {
      if (!stack.length) continue
      const mark = stack[stack.length - 1]
      const m = findMeasureForMark(partMeasures, mark)
      globalIssueForEvent(m, mark.event,
        `${mark.kind.toUpperCase()}_START_UNCLOSED`, 'review',
        `${mark.kind} number=${mark.number} 的 start 到乐谱结束仍未找到 stop；可能跨反复/Coda，也可能漏写`)
    }

    for (const span of tupletSpans) {
      const declared = readTupletDeclaredNumber(span.start.element) ||
        readTupletDeclaredNumber(span.stop.element)
      if (!declared) continue
      const entries = tracks.get(span.trackKey) || []
      const i = entries.findIndex((x) => x.event === span.start.event)
      const j = entries.findIndex((x) => x.event === span.stop.event)
      if (i < 0 || j < 0 || j < i) continue
      const events = entries.slice(i, j + 1).filter((x) => !x.event.grace && !x.event.chord)
      if (events.length !== declared) {
        const m = findMeasureForMark(partMeasures, span.stop)
        globalIssueForEvent(m, span.stop.event, 'TUPLET_COUNT_MISMATCH', 'error',
          `连音组声明 ${declared} 个实际音符，但 start/stop 范围内只有 ${events.length} 个（不含和弦重复音与装饰音）`,
          { expected: String(declared), actual: String(events.length), delta: String(events.length - declared) })
      }
    }
  }

  function readTupletDeclaredNumber(tupletEl) {
    const actual = firstChild(tupletEl, 'tuplet-actual')
    if (!actual) return null
    return parsePositiveInt(textOf(firstChild(actual, 'tuplet-number')))
  }

  function findMeasureForMark(partMeasures, target) {
    for (const m of partMeasures) if (m.notationMarks.includes(target)) return m
    return partMeasures[partMeasures.length - 1]
  }

  function applyMusicalContext(measures, groups) {
    // 收集所有声部的首小节缺口与末小节缺口，允许跨声部互相证明
    // （总谱里可能只有一个声部显式写了弱起，其它声部是整小节休止）。
    const firstCandidates = []
    const lastCandidates = []
    for (const m of measures) {
      if (!m.underfull || m.invalid || m.midMeter || !m.expected) continue
      if (m.noteCount === 0 && m.forwardCount === 0) continue
      const item = {
        m,
        expected: m.expected,
        deficit: m.deficit,
        actual: m.actual,
      }
      if (m.isFirst && m.totalMeasuresInPart > 1) firstCandidates.push(item)
      if (m.isLast && m.totalMeasuresInPart > 1) lastCandidates.push(item)
    }

    const matchedFirst = new Set()
    const matchedLast = new Set()
    for (const f of firstCandidates) {
      for (const l of lastCandidates) {
        if (f.m === l.m) continue
        if (f.m.partIndex !== l.m.partIndex) continue
        if (!fEq(f.expected, l.expected)) continue
        // 首实有 + 末实有 = 一个完整小节。
        // 例：4/4 首小节 1（缺 3），末小节 3（缺 1）。
        if (!fEq(f.actual, l.deficit) || !fEq(l.actual, f.deficit)) continue
        matchedFirst.add(f.m)
        matchedLast.add(l.m)
        break
      }
    }

    for (const m of measures) {
      if (!m.underfull || m.invalid || m.midMeter || !m.expected) continue
      const pending = m.issues.find((i) => i.code === 'UNDERFULL_PENDING')
      const deficit = m.deficit
      const extra = codeExtra(m.expected, m.actual, fSub(m.actual, m.expected))

      function replacePending(code, severity, message) {
        m.issues = m.issues.filter((i) => i !== pending)
        addContextIssue(m, code, severity, message, extra)
        if (severity === 'error') m.status = 'error'
        else if (severity === 'review') m.status = 'review'
        else m.status = 'allowed'
      }

      const empty = m.noteCount === 0 && m.forwardCount === 0 && !m.wholeRest
      if (empty) {
        const multiRest = findMeasureStyle(m, 'multiple-rest')
        const repeatStyle = findMeasureStyle(m, 'measure-repeat')
        if (multiRest) {
          replacePending('MULTIPLE_REST_EMPTY', 'review',
            `空小节写有 multiple-rest（声明 ${textOf(multiRest) || '?'} 小节），但没有实际休止/forward 时值；显示标记不能替代声音时间线，需确认是否由分谱合并休止或漏写`)
          continue
        }
        if (repeatStyle && attr(repeatStyle, 'type') === 'stop') {
          replacePending('MEASURE_REPEAT_STOP_EMPTY', 'review',
            '空小节只有 measure-repeat stop 显示记号；反复记谱不会自动复制实际音符，需确认该分谱是否省略了实际音乐')
          continue
        }
        replacePending('EMPTY_MEASURE', 'review',
          `空小节没有任何音符、休止或 forward 时值；可能是省略的整小节休止，也可能是漏写，需确认（缺少 ${formatFraction(deficit)}）`)
        continue
      }

      if (m.isFirst && matchedFirst.has(m)) {
        replacePending('PICKUP_COMPLEMENT', 'allowed',
          `首小节不满但与末小节互补：首小节 ${formatFraction(m.actual)} + 末小节 ${formatFraction(fSub(m.expected, deficit))} = ${formatFraction(m.expected)}，按弱起/首尾互补放行`)
        continue
      }

      if (m.isFirst && (m.implicit || m.measureNumber === '0')) {
        replacePending('PICKUP', 'allowed',
          `首小节已标记 implicit=yes / number=0，实有 ${formatFraction(m.actual)}，按合法弱起放行；溢出仍会单独报错`)
        continue
      }

      if (m.isFirst && m.totalMeasuresInPart === 1) {
        replacePending('UNDERFULL', 'error',
          `全曲只有这一小节且时值不满：实有 ${formatFraction(m.actual)}，应有 ${formatFraction(m.expected)}，缺少 ${formatFraction(deficit)}；没有其它小节可构成弱起互补`)
        continue
      }

      if (m.isFirst) {
        replacePending('FIRST_UNDERFULL', 'review',
          `首小节不满（缺少 ${formatFraction(deficit)}）。可能是未标记的弱起，也可能是漏写；若末小节补足相同缺口会自动按首尾互补放行，否则需确认`)
        continue
      }

      if (m.isLast && matchedLast.has(m)) {
        replacePending('FINAL_PICKUP_COMPLEMENT', 'allowed',
          `末小节不满且与首小节弱起互补：缺少的 ${formatFraction(deficit)} 正好等于首小节缺口，按合法结束小节放行`)
        continue
      }

      if (m.isLast) {
        const finalBarline = hasFinalBarline(m.raw)
        replacePending('LAST_UNDERFULL', 'review',
          `末小节不满（缺少 ${formatFraction(deficit)}）。${finalBarline ? '有终止线，' : ''}可能是弱起互补或末尾省略休止，也可能漏写；没有找到与首小节互补的证据，需确认`)
        continue
      }

      if (m.implicit) {
        replacePending('IMPLICIT_UNDERFULL', 'review',
          `implicit=yes 的中间小节不满（缺少 ${formatFraction(deficit)}）。可能是反复分段等合法记谱，也可能是漏写，需确认`)
        continue
      }

      replacePending('UNDERFULL', 'error',
        `小节时值不满：实有 ${formatFraction(m.actual)}，应有 ${formatFraction(m.expected)}，缺少 ${formatFraction(deficit)}`)
    }

    // 有错误时状态保持 error；review 不应被后续逻辑覆盖。
    for (const m of measures) {
      if (m.status === 'error') continue
      if (m.issues.some((i) => i.severity === 'error')) m.status = 'error'
      else if (m.issues.some((i) => i.severity === 'review')) m.status = 'review'
      else if (m.issues.some((i) => i.severity === 'info')) m.status = 'allowed'
    }

    // 防止 groups 参数被未来扩展遗漏；当前上下文只依赖平铺 measures。
    void groups
    void RATIONAL_EPSILON
  }

  function addContextIssue(m, code, severity, message, extra) {
    m.issues.push(Object.assign({
      code,
      severity,
      partIndex: m.partIndex,
      partId: m.partId,
      partName: m.partName,
      measureIndex: m.measureIndex,
      measureNumber: m.measureNumber,
    }, extra || {}, { message }))
  }

  function findMeasureStyle(m, name) {
    for (const root of [m.raw.contentEl, m.raw.measureEl]) {
      if (!root) continue
      for (const attrs of children(root, 'attributes')) {
        for (const style of children(attrs, 'measure-style')) {
          const found = firstChild(style, name)
          if (found) return found
        }
      }
    }
    return null
  }

  function hasFinalBarline(raw) {
    const contents = [raw.contentEl, raw.measureEl]
    for (const root of contents) {
      for (const barline of children(root, 'barline')) {
        const style = textOf(firstChild(barline, 'bar-style')).toLowerCase()
        if (style === 'light-heavy') return true
      }
    }
    return false
  }

  function codeExtra(expected, actual, delta) {
    return {
      expected: formatFraction(expected),
      actual: formatFraction(actual),
      delta: formatFraction(delta),
      expectedValue: fractionToNumber(expected),
      actualValue: fractionToNumber(actual),
      deltaValue: fractionToNumber(delta),
      expectedFraction: expected ? { n: expected.n.toString(), d: expected.d.toString() } : null,
      actualFraction: actual ? { n: actual.n.toString(), d: actual.d.toString() } : null,
      deltaFraction: delta ? { n: delta.n.toString(), d: delta.d.toString() } : null,
    }
  }

  function voiceLabel(voice, staff) {
    const v = voice ? `声部 ${voice}` : '声部未知'
    return staff ? `${v} / 谱表 ${staff}` : v
  }

  function findParserError(doc) {
    const all = doc.getElementsByTagName('*')
    for (let i = 0; i < all.length; i++) {
      if (localName(all[i]) === 'parsererror') {
        return all[i].textContent || 'parsererror'
      }
    }
    return ''
  }

  function errorText(err) {
    if (!err) return '未知错误'
    return String(err.message || err).slice(0, 240)
  }

  function now() {
    return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
  }

  function buildResult(measures, globalIssues, startedAt, opts) {
    const issues = [...globalIssues]
    for (const m of measures) {
      for (const issue of m.issues) {
        issues.push(Object.assign({}, issue, {
          expected: issue.expected !== undefined ? issue.expected : m.expectedText,
          actual: issue.actual !== undefined ? issue.actual : m.actualText,
          delta: issue.delta !== undefined ? issue.delta : m.differenceText,
        }))
      }
    }

    const errorCount = issues.filter((i) => i.severity === 'error').length
    const reviewCount = issues.filter((i) => i.severity === 'review').length
    const infoCount = issues.filter((i) => i.severity === 'info').length
    const statusCounts = { ok: 0, allowed: 0, review: 0, error: 0 }
    for (const m of measures) statusCounts[m.status] = (statusCounts[m.status] || 0) + 1

    const hasErrors = errorCount > 0
    const needsReview = reviewCount > 0
    const decision = hasErrors ? 'fail' : needsReview ? 'review' : 'pass'
    const durationMs = Math.max(0, now() - startedAt)

    return {
      version: VERSION,
      decision,
      passed: decision === 'pass',
      hasErrors,
      needsReview,
      measureCount: measures.length,
      partCount: new Set(measures.map((m) => m.partId + '\u0000' + m.partIndex)).size,
      statusCounts,
      counts: {
        errors: errorCount,
        review: reviewCount,
        info: infoCount,
        issues: issues.length,
      },
      issues,
      measures: measures.map(stripInternal),
      durationMs,
      options: opts || {},
    }
  }

  function stripInternal(m) {
    // 不把 DOM 元素暴露给 UI / JSON；保留可审计的小节数据。
    return {
      partIndex: m.partIndex,
      partId: m.partId,
      partName: m.partName,
      measureIndex: m.measureIndex,
      measureNumber: m.measureNumber,
      implicit: m.implicit,
      isFirst: m.isFirst,
      isLast: m.isLast,
      status: m.status,
      expected: m.expectedText,
      actual: m.actualText,
      rawActual: m.rawActualText,
      delta: m.differenceText,
      expectedValue: fractionToNumber(m.expected),
      actualValue: fractionToNumber(m.actual),
      noteCount: m.noteCount,
      forwardCount: m.forwardCount,
      backupCount: m.backupCount,
      wholeRest: m.wholeRest,
      midMeter: m.midMeter,
      voiceTracks: m.voiceTracks,
      issues: m.issues.map((i) => Object.assign({}, i)),
    }
  }

  return {
    version: VERSION,
    validateMusicXml,
    // 供集成方复用：拍号 / 分数格式化不需要重新实现。
    parseTimeSignature: readTimeSignature,
    formatFraction,
    _fraction: { make: frac, add: fAdd, sub: fSub, div: fDiv, cmp: fCmp, eq: fEq },
  }
}

const MeasureCheck = createMeasureCheck()
if (typeof module === 'object' && module.exports) module.exports = MeasureCheck
if (typeof window !== 'undefined') {
  /** @type {Window & { MeasureCheck?: unknown }} */ (window).MeasureCheck = MeasureCheck
}
