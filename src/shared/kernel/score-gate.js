/*
 * LumiScore 通用乐谱校验闸门 v1.1
 * 浏览器普通脚本 + Node CommonJS；无 UI 依赖。
 *
 * 输入：MusicXML 字符串（MXL 由调用方解压，或用 decodeContainer）
 * 输出：GateReport { status, xml, validation, autocorrect, actions, blockers, logs }
 *
 * status:
 *   ready          可进入后续渲染/MIDI 流程（可能已有安全修正）
 *   needs-consent  没有致命错误，但有需要用户选择的问题/修复
 *   blocked        存在无法安全继续的确定性错误
 *
 * 重要约定：
 *   - 内核不替用户决定“删音/截断溢出”；溢出默认 blocked。
 *   - 补休止符、修单音连音等只生成 action，用户确认后才执行。
 *   - 每次修复后必须重新完整 validate，绝不沿用旧结论。
 */
(function (root, factory) {
  const api = factory(/** @type {any} */ (root).MeasureCheck)
  if (typeof module === 'object' && module.exports) module.exports = api
  else /** @type {any} */ (root).ScoreGate = api
})(typeof globalThis !== 'undefined' ? globalThis : this, function (MeasureCheck) {
  'use strict'

  if (!MeasureCheck && typeof module === 'object' && module.exports) {
    MeasureCheck = require('./measure-core.js')
  }

  const VERSION = '1.1.0'
  const DEFAULT_OPTIONS = Object.freeze({
    autoSafeFixes: true,       // 补装饰音 duration=0、补缺失 type/dot、唯一 note id
    assignNoteIds: true,
    requireTime: false,        // 无拍号默认 needs-consent，而不是直接 blocked
    allowPickupReview: true,   // 未标记弱起仍允许用户确认
    expandRepeats: false,      // 反复展开属于另一项用户可见操作，默认不自动改曲式
    verovio: null,             // 可选：{ loadData(xml): boolean } 或 async verify(xml)
    validateExternal: null,    // 可选：async (xml) => { ok, message, code }
  })

  // ── 基础 DOM ────────────────────────────────────────────────
  function localName(el) {
    return String(el && (el.localName || el.tagName) || '').replace(/^.*:/, '')
  }
  function elements(el, name) {
    return Array.from(el && el.children || []).filter((n) => n.nodeType === 1 && localName(n) === name)
  }
  function first(el, name) { return elements(el, name)[0] || null }
  function text(el) { return el && el.textContent ? el.textContent.trim() : '' }
  function parseXml(xml) {
    if (typeof DOMParser === 'undefined') throw new Error('当前环境没有 DOMParser')
    const doc = new DOMParser().parseFromString(String(xml || ''), 'application/xml')
    const all = doc.getElementsByTagName('*')
    for (let i = 0; i < all.length; i++) {
      if (localName(all[i]) === 'parsererror') {
        const err = /** @type {Error & { code?: string }} */ (new Error('XML 不是格式良好的文档：' + (all[i].textContent || '').slice(0, 220)))
        err.code = 'XML_PARSE'
        throw err
      }
    }
    if (!doc.documentElement || !/^score-(partwise|timewise)$/.test(localName(doc.documentElement))) {
      const err = /** @type {Error & { code?: string }} */ (new Error('根元素不是 score-partwise / score-timewise'))
      err.code = 'NOT_MUSICXML'
      throw err
    }
    return doc
  }
  function serialize(doc) {
    return new XMLSerializer().serializeToString(doc).replace(/<!--[\s\S]*?-->/g, '')
  }
  function allElements(doc, name) {
    return Array.from(doc.getElementsByTagName('*')).filter((el) => localName(el) === name)
  }
  function partsOf(doc) { return allElements(doc, 'part') }
  function measuresOf(part) { return elements(part, 'measure') }
  function notesOf(measure) { return elements(measure, 'note') }

  // 与内核 normalizeMeasures 保持同一顺序：partwise 按文档中的 part 分组；
  // timewise 按 part id 首次出现顺序分组，每组收集各 measure 内的同名 part。
  function partGroups(doc) {
    const root = doc.documentElement
    if (localName(root) === 'score-timewise') {
      const groups = []
      const byId = new Map()
      for (const measure of elements(root, 'measure')) {
        for (const content of elements(measure, 'part')) {
          const id = content.getAttribute('id') || `__part_${groups.length}`
          let group = byId.get(id)
          if (!group) {
            group = { id, contents: [], firstIndex: groups.length }
            byId.set(id, group)
            groups.push(group)
          }
          group.contents.push({ measure, content })
        }
      }
      return groups
    }
    return partsOf(doc).map((part) => ({
      id: part.getAttribute('id') || '',
      contents: measuresOf(part).map((measure) => ({ measure, content: measure })),
    }))
  }

  function contentForPartMeasure(doc, partIndex, measureIndex) {
    const group = partGroups(doc)[partIndex]
    return group && group.contents[measureIndex] || null
  }

  function log(level, code, message, extra) {
    return Object.assign({ level, code, message }, extra || {})
  }

  // ── 安全自动修正（移植主项目 score-preprocess 的安全口径） ─────
  function durToType(beats) {
    const table = [
      [4, 'whole', 0], [3.5, 'half', 2], [3, 'half', 1], [2, 'half', 0],
      [1.75, 'quarter', 2], [1.5, 'quarter', 1], [1, 'quarter', 0],
      [0.875, 'eighth', 2], [0.75, 'eighth', 1], [0.5, 'eighth', 0],
      [0.4375, '16th', 2], [0.375, '16th', 1], [0.25, '16th', 0],
      [0.125, '32nd', 0],
    ]
    for (const [value, type, dots] of /** @type {Array<[number, string, number]>} */ (table)) if (beats + 0.001 >= value) return { type, dots }
    return { type: '32nd', dots: 0 }
  }

  function insertAfter(parent, node, anchor) {
    if (!anchor || anchor.nextSibling) parent.insertBefore(node, anchor ? anchor.nextSibling : parent.firstChild)
    else parent.appendChild(node)
  }

  function autocorrect(doc, options) {
    const logs = []
    let graceFixed = 0
    let typeFixed = 0
    let idsAssigned = 0
    let duplicateIdsFixed = 0
    let divisions = 1
    const usedIds = new Set(Array.from(doc.getElementsByTagName('*')).map((el) => el.getAttribute && el.getAttribute('id')).filter(Boolean))
    const seenNoteIds = new Set()
    let idSeq = 0

    for (const group of partGroups(doc)) {
      divisions = 1
      for (const entry of group.contents) {
        const content = entry.content
        const divEl = allElements(content, 'divisions')[0]
        if (divEl && Number(text(divEl)) > 0) divisions = Number(text(divEl))
        for (const note of notesOf(content)) {
          if (options.assignNoteIds) {
            // 已存在且非空的 id 保留，避免破坏工程中已有的连线/MIDI 绑定；
            // 重复 id 只保留首次出现，后续重复项重新打唯一 id。
            const oldId = note.getAttribute('id')
            if (oldId && seenNoteIds.has(oldId)) {
              let id = `gateN${idSeq++}`
              while (usedIds.has(id)) id = `gateN${idSeq++}`
              note.setAttribute('id', id)
              usedIds.add(id)
              duplicateIdsFixed++
            } else if (!oldId) {
              let id = `gateN${idSeq++}`
              while (usedIds.has(id)) id = `gateN${idSeq++}`
              note.setAttribute('id', id)
              usedIds.add(id)
              idsAssigned++
            }
            const finalId = note.getAttribute('id')
            if (finalId) seenNoteIds.add(finalId)
          }

          const isGrace = !!first(note, 'grace')
          if (isGrace && !first(note, 'duration')) {
            const duration = doc.createElement('duration')
            duration.textContent = '0'
            const voice = first(note, 'voice')
            if (voice) note.insertBefore(duration, voice)
            else {
              const type = first(note, 'type')
              if (type) note.insertBefore(duration, type)
              else note.insertBefore(duration, note.firstChild)
            }
            graceFixed++
          }

          if (!isGrace && !first(note, 'type') && !first(note, 'rest')) {
            const durationEl = first(note, 'duration')
            const ticks = durationEl ? Number(text(durationEl)) : NaN
            if (Number.isFinite(ticks) && ticks > 0) {
              const { type, dots } = durToType(ticks / divisions)
              const typeEl = doc.createElement('type')
              typeEl.textContent = type
              const voice = first(note, 'voice')
              const staff = first(note, 'staff')
              let anchor = voice || null
              if (anchor) insertAfter(note, typeEl, anchor)
              else if (staff) note.insertBefore(typeEl, staff)
              else note.appendChild(typeEl)
              anchor = typeEl
              for (let i = 0; i < dots; i++) {
                const dot = doc.createElement('dot')
                insertAfter(note, dot, anchor)
                anchor = dot
              }
              typeFixed++
            }
          }
        }
      }
    }

    if (graceFixed) logs.push(log('auto', 'AUTO_GRACE_DURATION', `已为 ${graceFixed} 个无 duration 的装饰音补 duration=0；不占小节时值`, { count: graceFixed }))
    if (typeFixed) logs.push(log('auto', 'AUTO_NOTE_TYPE', `已为 ${typeFixed} 个缺少 type 的乐音按 duration 补记谱类型/附点；未改变实际 duration`, { count: typeFixed }))
    if (idsAssigned) logs.push(log('ok', 'AUTO_NOTE_ID', `已为 ${idsAssigned} 个无 id 的音符补唯一 id；已有 id 未改动`, { count: idsAssigned }))
    if (duplicateIdsFixed) logs.push(log('auto', 'AUTO_DUPLICATE_NOTE_ID', `已为 ${duplicateIdsFixed} 个重复 note id 重新分配唯一 id；首次出现的 id 保留`, { count: duplicateIdsFixed }))
    return logs
  }

  // ── 动作定位 ────────────────────────────────────────────────
  function issueLocation(issue) {
    return {
      partIndex: issue.partIndex,
      measureIndex: issue.measureIndex,
      measureNumber: issue.measureNumber,
      noteIndex: issue.noteIndex,
      noteId: issue.noteId,
      voice: issue.voice,
      staff: issue.staff,
    }
  }

  function issueKey(issue) {
    return [
      issue.code, issue.partIndex ?? '', issue.measureIndex ?? '', issue.noteIndex ?? '',
      issue.voice ?? '', issue.staff ?? '', issue.noteId ?? '',
    ].join('|')
  }
  function actionMatchesIssue(action, issue) {
    if (!action || action.issueCode !== issue.code) return false
    const a = action.location || {}
    const b = issueLocation(issue)
    return ['partIndex', 'measureIndex', 'noteIndex', 'voice', 'staff', 'noteId']
      .every((k) => String(a[k] ?? '') === String(b[k] ?? ''))
  }

  function makeAction(issue, action) {
    return Object.assign({
      id: `${action.kind}:${issueKey(issue)}`,
      issueCode: issue.code,
      label: action.label,
      description: action.description || issue.message,
      risk: action.risk || 'confirm', // safe | confirm
      kind: action.kind,
      location: issueLocation(issue),
      params: action.params || {},
    })
  }

  function actionsFor(result) {
    const actions = []
    for (const issue of result.issues) {
      if (issue.severity === 'info') continue
      const loc = issueLocation(issue)

      if (['UNDERFULL', 'FIRST_UNDERFULL', 'LAST_UNDERFULL', 'EMPTY_MEASURE', 'MULTIPLE_REST_EMPTY', 'MEASURE_REPEAT_STOP_EMPTY'].includes(issue.code)) {
        const delta = issue.deltaFraction
        if (delta && delta.n < 0n && ['UNDERFULL', 'FIRST_UNDERFULL', 'LAST_UNDERFULL', 'EMPTY_MEASURE', 'MULTIPLE_REST_EMPTY', 'MEASURE_REPEAT_STOP_EMPTY'].includes(issue.code)) {
          const missing = { n: (-BigInt(delta.n)).toString(), d: delta.d }
          actions.push(makeAction(issue, {
            kind: 'fill-rests',
            label: '在小节末尾补休止符',
            description: `在${issue.partName || '该声部'}第 ${issue.measureNumber} 小节末尾补 ${issue.delta.replace('-', '')} 拍休止；若这里本来是弱起或有意省略结尾，请不要补，改用“保留/确认”。`,
            risk: 'confirm',
            params: { missing },
          }))
        }
        if (issue.code === 'FIRST_UNDERFULL') {
          actions.push(makeAction(issue, {
            kind: 'approve-pickup',
            label: '将首小节标记为弱起',
            description: '给该小节写 implicit="yes"；不会改变任何音符或时值。',
            risk: 'confirm',
          }))
        }

        if (['EMPTY_MEASURE', 'MULTIPLE_REST_EMPTY', 'MEASURE_REPEAT_STOP_EMPTY', 'LAST_UNDERFULL', 'TIE_START_UNMATCHED', 'TIE_START_UNCLOSED', 'SLUR_START_UNCLOSED', 'TUPLET_START_UNCLOSED', 'TIMELINE_UNCERTAIN', 'MID_MEASURE_TIME', 'NO_TIME', 'STAFF_TIME_DIFFERS', 'IMPLICIT_UNDERFULL', 'PART_MEASURE_NUMBER'].includes(issue.code)) {
          actions.push(makeAction(issue, {
            kind: 'accept-review',
            label: '我确认保留这种写法',
            description: '不修改 XML，仅记录你已核对该提示并允许继续；适用于有意省略、反复/Coda 或特殊记谱。',
            risk: 'confirm',
          }))
        }
      }

      if (issue.code === 'TUPLET_DURATION_MISMATCH' && loc.noteIndex >= 0 && issue.expectedFraction) {
        // 仅当目标是单个明确音符时提供；组级错误不自动改一串音。
        actions.push(makeAction(issue, {
          kind: 'set-note-duration',
          label: '按连音理论值修正此音',
          description: `把该音 duration 改为最接近理论值的整数 tick（当前 ${issue.actual}，理论 ${issue.expected}）。`,
          risk: 'confirm',
          params: { expectedFraction: issue.expectedFraction, divisions: issue.divisions, scope: 'note' },
        }))
      }

      if (issue.code === 'GRACE_DURATION') {
        actions.push(makeAction(issue, {
          kind: 'normalize-grace',
          label: '将装饰音时长改为 0',
          description: '保留音高、voice/staff 与位置，只把 duration 改为 0；执行后重新校验。',
          risk: 'confirm',
        }))
      }

      if (issue.severity !== 'error' && (issue.code === 'TIE_STOP_UNMATCHED' || issue.code === 'TIE_PAIR_MISSING_START' || issue.code === 'TIE_START_UNMATCHED')) {
        actions.push(makeAction(issue, {
          kind: 'remove-dangling-tie',
          label: '移除此处悬空的延音线标记',
          description: '只删除该音上无法配对的 tie/tied 标记，不删除音符；若通向反复/Coda，请取消并保留。',
          risk: 'confirm',
        }))
      }

      if (issue.severity !== 'error' && (issue.code === 'SLUR_STOP_UNMATCHED' || issue.code === 'TUPLET_STOP_UNMATCHED')) {
        actions.push(makeAction(issue, {
          kind: 'remove-dangling-notation',
          label: '移除悬空的结束记号',
          description: '只删除无法配对的 stop 记号，不改变音符时值。',
          risk: 'confirm',
        }))
      }

      // 所有 review 都必须有明确的“保留并继续”出口；error 永远不能被确认放行。
      // 同一问题若已有更具体的 accept-review，dedupeActions 会保留先加入的文案。
      if (issue.severity === 'review') {
        actions.push(makeAction(issue, {
          kind: 'accept-review',
          label: '我确认保留这种写法',
          description: '不修改 XML，仅记录你已核对该提示并允许继续；适用于有意省略、反复/Coda 或特殊记谱。',
          risk: 'confirm',
        }))
      }
    }
    return dedupeActions(actions)
  }

  function dedupeActions(actions) {
    const map = new Map()
    for (const a of actions) {
      const key = `${a.kind}|${a.id}`
      if (!map.has(key)) map.set(key, a)
    }
    return [...map.values()]
  }

  // ── 定位 DOM 目标 ──────────────────────────────────────────
  function findPartMeasure(doc, loc) {
    return contentForPartMeasure(doc, loc.partIndex, loc.measureIndex)
  }
  function findMeasure(doc, loc) {
    const entry = findPartMeasure(doc, loc)
    return entry ? entry.measure : null
  }
  function findContent(doc, loc) {
    const entry = findPartMeasure(doc, loc)
    return entry ? entry.content : null
  }
  function findNote(doc, loc) {
    const content = findContent(doc, loc)
    if (!content) return null
    if (loc.noteId) {
      const byId = allElements(content, 'note').find((n) => n.getAttribute('id') === loc.noteId)
      if (byId) return byId
    }
    const notes = notesOf(content)
    return loc.noteIndex >= 0 ? notes[loc.noteIndex] || null : null
  }

  function currentDivisions(doc, targetEntry, beforeNode) {
    let div = 1
    // targetEntry 来自另一次分组查询，不能比较包装对象身份；DOM content 节点稳定。
    const group = partGroups(doc).find((g) => g.contents.some((entry) => entry.content === targetEntry.content))
    if (!group) return div
    for (const entry of group.contents) {
      const isTarget = entry.content === targetEntry.content
      for (const child of Array.from(entry.content.children || [])) {
        if (isTarget && beforeNode && child === beforeNode) break
        if (localName(child) !== 'attributes') continue
        const d = first(child, 'divisions')
        const n = d ? Number(text(d)) : NaN
        if (Number.isFinite(n) && n > 0) div = n
      }
      if (isTarget) break
    }
    return div
  }

  function appendRest(doc, targetEntry, missingQ, voice, staff, issue) {
    const content = targetEntry.content

    // 先确定插入锚点，再读取锚点前的 divisions。小节末尾写给下一小节的
    // divisions / barline 不能影响当前缺口换算，也不能落到休止符之前。
    const hasBackup = elements(content, 'backup').length > 0
    let anchor = null
    if (hasBackup) {
      const candidates = notesOf(content).filter((n) => {
        const v = text(first(n, 'voice')) || '1'
        const s = text(first(n, 'staff'))
        return v === String(voice || '1') && (!staff || s === String(staff))
      })
      anchor = candidates[candidates.length - 1] || null
      if (!anchor) throw new Error('多声部小节中找不到目标声部，请手工选择补休止位置')
      // 若最后一个音符后面已有 forward/backup，不能盲目插到它后面；
      // 保守拒绝并要求人工确认，避免再次改变游标语义。
      let sibling = anchor.nextElementSibling
      while (sibling && !['note', 'backup', 'forward'].includes(localName(sibling))) sibling = sibling.nextElementSibling
      if (sibling && localName(sibling) !== 'note') {
        throw new Error('目标声部后已有 backup/forward，需人工确认休止插入位置')
      }
    } else {
      for (const child of Array.from(content.children || [])) {
        if (['note', 'forward'].includes(localName(child))) anchor = child
      }
    }

    let insertBefore = anchor ? anchor.nextElementSibling : null
    if (!anchor) {
      insertBefore = Array.from(content.children || []).find((child) => ['attributes', 'barline', 'direction'].includes(localName(child))) || null
    }
    const divisions = currentDivisions(doc, targetEntry, insertBefore)
    const ticksNum = Number(missingQ.n) / Number(missingQ.d) * divisions
    if (!Number.isFinite(ticksNum) || ticksNum <= 0) throw new Error('无法换算补休止符的 tick 数')
    const rounded = Math.round(ticksNum)
    if (Math.abs(rounded - ticksNum) > 1e-7) {
      throw new Error(`当前 divisions=${divisions} 无法精确表示缺失时值 ${missingQ.n}/${missingQ.d} 拍；请先调整 divisions 或手工补休止`)
    }

    const note = doc.createElement('note')
    note.appendChild(doc.createElement('rest'))
    const duration = doc.createElement('duration')
    duration.textContent = String(rounded)
    note.appendChild(duration)
    const voiceEl = doc.createElement('voice')
    voiceEl.textContent = String(voice || '1')
    note.appendChild(voiceEl)
    // 不写 type，让下一轮 autocorrect 按实际时长生成正确 type/dot。
    if (staff) {
      const staffEl = doc.createElement('staff')
      staffEl.textContent = String(staff)
      note.appendChild(staffEl)
    }

    if (insertBefore && insertBefore.parentNode) insertBefore.parentNode.insertBefore(note, insertBefore)
    else content.appendChild(note)
    void issue
    return rounded
  }

  // ── 输入归一化 ──────────────────────────────────────────────
  function decodeContainer(bytes, fileName, fflate) {
    const name = String(fileName || '').toLowerCase()
    if (name.endsWith('.mxl') || name.endsWith('.zip') || (bytes[0] === 0x50 && bytes[1] === 0x4b)) {
      if (!fflate || typeof fflate.unzipSync !== 'function') {
        throw Object.assign(new Error('MXL 输入需要 fflate.unzipSync；请注入 options.fflate 或先解压为 XML'), { code: 'MXL_DECODER_MISSING' })
      }
      const files = fflate.unzipSync(bytes)
      let entry = ''
      const container = files['META-INF/container.xml']
      if (container) {
        const text = fflate.strFromU8 ? fflate.strFromU8(container) : new TextDecoder().decode(container)
        entry = (text.match(/full-path="([^"]+)"/) || [])[1] || ''
      }
      if (!entry) entry = Object.keys(files).find((n) => /\.(xml|musicxml)$/i.test(n) && !n.startsWith('META-INF/')) || ''
      if (!entry || !files[entry]) throw Object.assign(new Error('MXL 中没有找到 MusicXML 主文件'), { code: 'MXL_NO_SCORE' })
      return fflate.strFromU8 ? fflate.strFromU8(files[entry]) : new TextDecoder().decode(files[entry])
    }
    return new TextDecoder('utf-8').decode(bytes)
  }

  async function normalizeInput(input, options) {
    if (typeof input === 'string') {
      // Data URL 仅处理 XML 媒体类型，避免把任意 base64 当乐谱。
      if (/^data:(application\/xml|text\/xml|application\/vnd\.recordare\.musicxml\+xml);base64,/i.test(input)) {
        const b64 = input.slice(input.indexOf(',') + 1)
        const bin = atob(b64)
        const bytes = new Uint8Array(bin.length)
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
        return decodeContainer(bytes, options.fileName || '', options.fflate)
      }
      return input
    }
    if (input instanceof ArrayBuffer) input = new Uint8Array(input)
    if (ArrayBuffer.isView(input)) {
      const bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      return decodeContainer(bytes, options.fileName || '', options.fflate)
    }
    if (input && typeof input.arrayBuffer === 'function') {
      const name = input.name || options.fileName || ''
      const bytes = new Uint8Array(await input.arrayBuffer())
      // XML 与 MXL 都按字节解码；ZIP 即使没有 .mxl 文件名也能自动识别。
      return decodeContainer(bytes, name, options.fflate)
    }
    if (input && typeof input.text === 'function') return input.text()
    throw Object.assign(new Error('输入必须是 XML 字符串、Uint8Array、ArrayBuffer、File/Blob 或 MXL 字节'), { code: 'UNSUPPORTED_INPUT' })
  }

  // ── 对外主入口 ──────────────────────────────────────────────
  async function validate(input, options) {
    const opts = Object.assign({}, DEFAULT_OPTIONS, options || {})
    const started = Date.now()
    const logs = []
    let xmlInput = input
    let doc
    try {
      xmlInput = await normalizeInput(input, opts)
      doc = parseXml(xmlInput)
    } catch (err) {
      return {
        version: VERSION,
        status: 'blocked',
        stage: 'structure',
        xml: typeof xmlInput === 'string' ? xmlInput : '',
        decision: 'fail',
        validation: null,
        actions: [],
        blockers: [{ code: err.code || 'XML_PARSE', message: err.message }],
        logs: [log('fatal', err.code || 'XML_PARSE', err.message)],
        durationMs: Date.now() - started,
      }
    }

    const partEls = partsOf(doc)
    if (!partEls.length) {
      return blockedReport(input, 'NO_PART', 'MusicXML 中没有 part，无法构成乐谱')
    }
    const noteCount = partEls.reduce((n, p) => n + allElements(p, 'note').length, 0)
    if (!noteCount) {
      return blockedReport(input, 'NO_NOTE', 'MusicXML 中没有任何音符/休止符，不能作为乐谱导入')
    }
    const measureCount = partEls.reduce((n, p) => n + measuresOf(p).length, 0)
    const timewiseMeasureCount = doc.documentElement && localName(doc.documentElement) === 'score-timewise'
      ? elements(doc.documentElement, 'measure').length
      : 0
    if (!measureCount && !timewiseMeasureCount) {
      return blockedReport(input, 'NO_MEASURE', 'MusicXML 中没有任何 measure，不能构成乐谱')
    }

    let workingXml = new XMLSerializer().serializeToString(doc)
    if (opts.autoSafeFixes) {
      const autoLogs = autocorrect(doc, opts)
      logs.push(...autoLogs)
      workingXml = serialize(doc)
    }

    const validation = MeasureCheck.validateMusicXml(workingXml)
    logs.push(...validation.issues.filter((i) => i.severity === 'error').map((i) => log('fatal', i.code, i.message, i)))
    logs.push(...validation.issues.filter((i) => i.severity === 'review').map((i) => log('review', i.code, i.message, i)))

    // 外部渲染器是可选的第二道闸门；未提供时不假装已经验证过。
    let external = null
    let validateExternal = opts.validateExternal
    if (typeof validateExternal !== 'function' && opts.verovio && typeof opts.verovio.loadData === 'function') {
      const verovio = opts.verovio
      validateExternal = async (checkedXml) => {
        const ok = await verovio.loadData(checkedXml)
        return ok === false
          ? { ok: false, code: 'VRV_REJECT', message: 'Verovio 拒绝加载该 MusicXML' }
          : { ok: true }
      }
    }
    if (typeof validateExternal === 'function') {
      try {
        external = await validateExternal(workingXml)
        if (external && external.ok === false) {
          validation.hasErrors = true
          validation.decision = 'fail'
          validation.passed = false
          const code = external.code || 'EXTERNAL_VALIDATION'
          const message = external.message || '外部渲染器拒绝该乐谱'
          validation.issues.push({ code, severity: 'error', message })
          validation.counts.errors += 1
          validation.counts.issues += 1
          validation.needsReview = validation.counts.review > 0
          logs.push(log('fatal', code, message))
        }
      } catch (err) {
        external = { ok: null, code: 'EXTERNAL_UNAVAILABLE', message: String(err && err.message || err) }
        const issue = {
          code: 'EXTERNAL_UNAVAILABLE',
          severity: 'review',
          message: `外部渲染校验未完成：${external.message}。不能把“校验器不可用”当成“渲染通过”；请修复校验器后重试，或明确承担风险并确认继续。`,
        }
        validation.issues.push(issue)
        validation.counts.review += 1
        validation.counts.issues += 1
        validation.needsReview = true
        if (!validation.hasErrors) validation.decision = 'review'
        validation.passed = false
        logs.push(log('review', 'EXTERNAL_UNAVAILABLE', issue.message))
      }
    }

    const actions = actionsFor(validation)
    const blockers = validation.issues.filter((i) => i.severity === 'error').map((i) => ({
      code: i.code, message: i.message, location: issueLocation(i), issue: i,
    }))
    const reviews = validation.issues.filter((i) => i.severity === 'review')

    // 有些 review 可由用户明确接受（例如弱起）；没有 action 的 review 也必须
    // 由宿主提供“仍然继续”的确认，不能静默变成 pass。
    const status = blockers.length ? 'blocked' : (reviews.length ? 'needs-consent' : 'ready')
    return {
      version: VERSION,
      status,
      stage: 'validated',
      decision: status === 'ready' ? 'pass' : status === 'blocked' ? 'fail' : 'review',
      xml: workingXml,
      originalXml: xmlInput,
      validation,
      actions,
      blockers,
      reviews,
      logs,
      external,
      options: opts,
      durationMs: Date.now() - started,
      summary: {
        measures: validation.measureCount,
        errors: validation.counts.errors,
        reviews: validation.counts.review,
        actions: actions.length,
        autoFixes: logs.filter((l) => l.level === 'auto').length,
      },
    }
  }

  function blockedReport(input, code, message) {
    return {
      version: VERSION,
      status: 'blocked',
      stage: 'structure',
      xml: typeof input === 'string' ? input : '',
      decision: 'fail',
      validation: null,
      actions: [],
      blockers: [{ code, message, location: null }],
      reviews: [],
      logs: [log('fatal', code, message)],
      durationMs: 0,
      summary: { measures: 0, errors: 1, reviews: 0, actions: 0, autoFixes: 0 },
    }
  }

  /**
   * 执行一个修复动作。action 必须来自同一次 GateReport；执行后返回新的
   * GateReport，绝不就地修改旧报告或旧 XML。
   */
  async function applyAction(report, actionId, options) {
    if (!report || !report.xml) throw new Error('applyAction 需要有效的 GateReport')
    const action = report.actions.find((a) => a.id === actionId || a.kind === actionId)
    if (!action) throw new Error(`找不到修复动作：${actionId}`)
    const opts = Object.assign({}, report.options || DEFAULT_OPTIONS, options || {})
    const doc = parseXml(report.xml)
    const loc = action.location
    if (action.kind === 'accept-review') {
      if (!report.reviews.some((issue) => actionMatchesIssue(action, issue))) {
        throw new Error('该待确认项已变化，请重新校验')
      }
      const accepted = acceptReview(report, (issue) => actionMatchesIssue(action, issue))
      accepted.appliedAction = { id: action.id, kind: action.kind, label: action.label }
      return accepted
    }

    const targetEntry = findPartMeasure(doc, loc)
    const measure = targetEntry && targetEntry.measure
    if (!targetEntry || !measure) throw new Error('修复目标小节已不存在，请重新校验')

    if (action.kind === 'approve-pickup') {
      measure.setAttribute('implicit', 'yes')
    } else if (action.kind === 'fill-rests') {
      const missing = action.params.missing
      if (!missing) throw new Error('补休止动作缺少 missing 时值')
      appendRest(doc, targetEntry, missing, loc.voice || '1', loc.staff || '')
    } else if (action.kind === 'set-note-duration') {
      const note = findNote(doc, loc)
      if (!note) throw new Error('修复目标音符已不存在，请重新校验')
      const duration = first(note, 'duration')
      if (!duration) throw new Error('目标音符缺少 duration')
      const divisions = Number(action.params.divisions) > 0
        ? Number(action.params.divisions)
        : currentDivisions(doc, targetEntry)
      const f = action.params.expectedFraction
      const exactTicks = Number(f.n) / Number(f.d) * divisions
      if (!Number.isFinite(exactTicks)) throw new Error('理论时值无法换算')
      const ticks = Math.max(1, Math.round(exactTicks))
      duration.textContent = String(ticks)
    } else if (action.kind === 'normalize-grace') {
      const note = findNote(doc, loc)
      if (!note) throw new Error('目标装饰音不存在')
      let duration = first(note, 'duration')
      if (!duration) {
        duration = doc.createElement('duration')
        const voice = first(note, 'voice')
        if (voice) note.insertBefore(duration, voice)
        else note.insertBefore(duration, note.firstChild)
      }
      duration.textContent = '0'
    } else if (action.kind === 'remove-dangling-tie') {
      const note = findNote(doc, loc)
      if (!note) throw new Error('目标音符不存在')
      for (const tie of elements(note, 'tie')) {
        const type = tie.getAttribute('type')
        if (type === 'start' || type === 'stop') tie.parentNode.removeChild(tie)
      }
      for (const notations of elements(note, 'notations')) {
        for (const tied of elements(notations, 'tied')) tied.parentNode.removeChild(tied)
        if (!notations.children.length) notations.parentNode.removeChild(notations)
      }
    } else if (action.kind === 'remove-dangling-notation') {
      const note = findNote(doc, loc)
      if (!note) throw new Error('目标音符不存在')
      for (const notations of elements(note, 'notations')) {
        for (const name of ['slur', 'tuplet']) {
          for (const mark of elements(notations, name)) {
            if (mark.getAttribute('type') === 'stop') mark.parentNode.removeChild(mark)
          }
        }
        if (!notations.children.length) notations.parentNode.removeChild(notations)
      }
    } else {
      throw new Error(`未知修复动作：${action.kind}`)
    }

    const nextXml = serialize(doc)
    const next = await validate(nextXml, opts)
    next.appliedAction = { id: action.id, kind: action.kind, label: action.label }
    return next
  }

  /** 用户明确接受某个 review（例如保留弱起/反复远端连线）；不修改 XML。 */
  function acceptReview(report, issueCodeOrPredicate, note) {
    if (!report || !report.validation) return report
    const predicate = typeof issueCodeOrPredicate === 'function'
      ? issueCodeOrPredicate
      : (issue) => issue.code === issueCodeOrPredicate
    const accepted = report.reviews.filter(predicate)
    const acceptedKeys = new Set(accepted.map(issueKey))
    const remaining = report.reviews.filter((i) => !acceptedKeys.has(issueKey(i)))
    const acceptedAll = [...(report.acceptedReviews || []), ...accepted.map((i) => ({ issue: i, note: note || '' }))]

    // 已确认的问题从当前问题列表移到 acceptedReviews，并同步计数/小节状态。
    // 这样 UI 的“待确认”不会在放行后仍显示旧值；error 永远不在这里处理。
    const acceptedGlobalKeys = new Set(accepted.map(issueKey))
    const isAccepted = (issue) => issue.severity === 'review' && acceptedGlobalKeys.has(issueKey(issue))
    const validation = report.validation
    const visibleIssues = validation.issues.filter((issue) => !isAccepted(issue))
    const measures = validation.measures.map((measure) => {
      const measureIssues = measure.issues.filter((issue) => !isAccepted(issue))
      let status = measure.status
      if (status === 'review' && !measureIssues.some((issue) => issue.severity === 'review')) {
        status = measureIssues.some((issue) => issue.severity === 'error')
          ? 'error'
          : measureIssues.some((issue) => issue.severity === 'info') ? 'allowed' : 'ok'
      }
      return Object.assign({}, measure, { issues: measureIssues, status })
    })
    const counts = {
      errors: visibleIssues.filter((i) => i.severity === 'error').length,
      review: visibleIssues.filter((i) => i.severity === 'review').length,
      info: visibleIssues.filter((i) => i.severity === 'info').length,
      issues: visibleIssues.length,
    }
    const statusCounts = { ok: 0, allowed: 0, review: 0, error: 0 }
    for (const measure of measures) statusCounts[measure.status]++
    const hasErrors = counts.errors > 0 || report.blockers.length > 0
    const needsReview = remaining.length > 0
    const decision = hasErrors ? 'fail' : needsReview ? 'review' : 'pass'
    const nextValidation = Object.assign({}, validation, {
      decision,
      passed: decision === 'pass',
      hasErrors,
      needsReview,
      counts,
      issues: visibleIssues,
      measures,
      statusCounts,
    })
    const status = hasErrors ? 'blocked' : needsReview ? 'needs-consent' : 'ready'
    const actions = report.actions.filter((action) => !accepted.some((issue) => actionMatchesIssue(action, issue)))
    const acceptedLogs = accepted.length ? [log('ok', 'REVIEW_ACCEPTED',
      `已确认保留 ${accepted.length} 项待确认写法；未修改 XML，错误项不会被确认放行。`,
      { codes: accepted.map((issue) => issue.code), note: note || '' })] : []
    return Object.assign({}, report, {
      status,
      decision,
      validation: nextValidation,
      reviews: remaining,
      actions,
      acceptedReviews: acceptedAll,
      logs: [...report.logs, ...acceptedLogs],
      summary: Object.assign({}, report.summary, { reviews: remaining.length, actions: actions.length }),
    })
  }

  return {
    version: VERSION,
    validate,
    applyAction,
    acceptReview,
    parseXml,
    serialize,
    DEFAULT_OPTIONS,
    rules: [
      { code: 'STRUCT', title: '结构合法性', source: '主项目 checkXmlStructure：XML 可解析、有 part、有音符；根元素与 part-list 遵循 MusicXML 文档结构', url: 'https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/score-partwise/' },
      { code: 'AUTO', title: '安全自动修正', source: '主项目 score-preprocess.ts：装饰音补 0、缺 type/dot、唯一 note id；不改 duration、音高或音符顺序', url: 'https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/type/' },
      { code: 'DURATION', title: 'duration / divisions', source: 'MusicXML：duration 以 divisions 为单位；divisions 为每四分音符的单位数', url: 'https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/divisions/' },
      { code: 'BACKUP', title: 'backup / forward', source: 'MusicXML：用于多声部/多谱表时间协调，不应跨小节或跨 mid-measure divisions 改变', url: 'https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/backup/' },
      { code: 'TUPLET', title: 'time-modification / normal-type', source: 'actual-notes、normal-notes 与 normal-type 的连音时值语义；整数 tick 允许有限量化误差', url: 'https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/time-modification/' },
      { code: 'TIE', title: 'tie / tied / slur / tuplet', source: 'tie 表示声音延音，tied 表示记谱；slur 允许跨音高；start/stop 按轨道配对', url: 'https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/tie/' },
      { code: 'GRACE', title: '装饰音', source: 'MusicXML：grace notes 通常没有 duration，不占小节时间；非零 duration 需确认', url: 'https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/note/' },
      { code: 'PICKUP', title: '弱起与首尾互补', source: 'measure implicit=yes 用于不显示小节号的弱起/反复后半段；首尾互补是常见结束实践而非强制 schema', url: 'https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/measure-timewise/' },
      { code: 'CHORD', title: '和弦与跨谱表和弦', source: 'chord 音不推进时间；副音可以短于前一基音，但不能更长。跨谱表和弦可用同 voice、不同 staff 表示', url: 'https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/chord/' },
      { code: 'CUE', title: 'cue 提示音与 unpitched', source: 'cue 是不播放的提示音但有 duration，cue 内容模型不含 tie；unpitched 用于打击乐音高显示，仍参与时值', url: 'https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/note/' },
      { code: 'REPEAT', title: '反复、 endings 与 time-only', source: '反复播放顺序不同于 XML 线性顺序；反复/Coda 边界的悬空 tie 需确认。measure-repeat 只是记谱，实际音符仍须写入', url: 'https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/measure-repeat/' },
      { code: 'MULTI_REST', title: '多小节休止显示标记', source: 'multiple-rest 表示跨多小节休止的显示方式，不替代各声部实际时间线；空小节仍需确认是否省略声音数据', url: 'https://www.w3.org/2021/06/musicxml40/musicxml-reference/elements/multiple-rest/' },
      { code: 'NOTE_ID', title: 'note id 唯一性', source: 'xs:ID 在整个 XML 文档中必须唯一；重复 id 会破坏音符到连线、点亮与播放事件的绑定', url: 'https://www.w3.org/TR/xmlschema-2/#ID' },
    ],
  }
})
