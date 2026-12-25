// ScoreGate 内核移植回归：用例取自测试台 test-gate.cjs 的代表性子集。
// 内核本体是 UMD 普通脚本（src/shared/kernel/ 原样复制），这里同时验证
// 适配层在 vitest（SSR/CJS interop）运行态下能拿到完整 API。
import { describe, expect, it } from 'vitest'
import ScoreGate, { acceptGateReview, applyGateAction, validateGate } from './score-gate'

const attrs = '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'
const q = (step = 'C'): string =>
  `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>quarter</type></note>`
const measure = (n: number, body: string, attr = ''): string =>
  `<measure number="${n}">${attr}${body}</measure>`
const score = (measures: string): string =>
  `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>P</part-name></score-part></part-list><part id="P1">${measures}</part></score-partwise>`
const full = q('C') + q('D') + q('E') + q('F')

describe('ScoreGate 内核（移植自测试台）', () => {
  it('适配层在 vitest 运行态拿到完整 API（三重取法）', () => {
    expect(typeof ScoreGate.validate).toBe('function')
    expect(typeof ScoreGate.applyAction).toBe('function')
    expect(typeof validateGate).toBe('function')
    expect(typeof applyGateAction).toBe('function')
    expect(typeof acceptGateReview).toBe('function')
  })

  it('干净谱直通 ready', async () => {
    const r = await validateGate(score(measure(1, full, attrs)))
    expect(r.status).toBe('ready')
    expect(r.summary.measures).toBe(1)
  })

  it('中间小节缺 2 拍：blocked + 补休止 action，逐条确认后通过', async () => {
    const r = await validateGate(score(measure(1, full, attrs) + measure(2, q('C') + q('D')) + measure(3, full)))
    expect(r.status).toBe('blocked')
    const a = r.actions.find((x) => x.kind === 'fill-rests' && x.location.measureNumber === '2')
    expect(a).toBeTruthy()
    const next = await applyGateAction(r, a!.id)
    expect(next.status).toBe('ready')
    const m2 = next.xml.match(/<measure number="2">[\s\S]*?<\/measure>/)?.[0] ?? ''
    const added = [...m2.matchAll(/<rest\/>[\s\S]*?<duration>(\d+)<\/duration>/g)]
      .reduce((sum, x) => sum + Number(x[1]), 0)
    expect(added).toBe(8)
  })

  it('9/8 → 4/4 后整小节休止按新拍号归一化，backup 不把下一声部推过小节', async () => {
    const attrs98 = '<attributes><divisions>4</divisions><time><beats>9</beats><beat-type>8</beat-type></time></attributes>'
    const attrs44 = attrs
    const wholeRest44 = '<note><rest measure="yes"/><duration>16</duration><voice>1</voice><staff>1</staff></note>'
    const backup = '<backup><duration>16</duration></backup>'
    // 8 个八分音符底座 + 和弦副音，每个 duration=2（divisions=4），合计 4/4。
    let bass = ''
    for (let i = 0; i < 8; i++) {
      bass += `<note><pitch><step>B</step><octave>2</octave></pitch><duration>2</duration><voice>5</voice><staff>2</staff><type>eighth</type></note>`
      bass += `<note><chord/><pitch><step>B</step><octave>3</octave></pitch><duration>2</duration><voice>5</voice><staff>2</staff><type>eighth</type></note>`
    }
    const wholeRest98 = '<note><rest measure="yes"/><duration>18</duration><voice>1</voice><staff>1</staff></note>'
    const m102 = measure(102, wholeRest98, attrs98)
    const m103 = measure(103, wholeRest44 + backup + bass, attrs44)
    const r = await validateGate(score(m102 + m103), { autoSafeFixes: false, assignNoteIds: false, expandRepeats: false })
    expect(r.status).toBe('ready')
    expect(r.blockers).toEqual([])
    const m = r.validation?.measures.find((m) => m.measureNumber === '103')
    expect(m?.actualValue).toBe(4)
    expect(m?.issues.some((i) => i.code === 'VOICE_OVERFLOW' || i.code === 'OVERFLOW')).toBe(false)
  })

  it('仅作用于指定谱表的拍号不改写其他谱表的整小节休止长度', async () => {
    const attrs98Staff2 = '<attributes><time number="2"><beats>9</beats><beat-type>8</beat-type></time></attributes>'
    const wholeRest44 = '<note><rest measure="yes"/><duration>16</duration><voice>1</voice><staff>2</staff></note>'
    const m1 = measure(1, full, attrs)
    const m2 = measure(2, wholeRest44, attrs98Staff2)
    const r = await validateGate(score(m1 + m2), { autoSafeFixes: false, assignNoteIds: false, expandRepeats: false })
    const m = r.validation?.measures.find((x) => x.measureNumber === '2')
    expect(m?.expected).toBe('4')
    expect(m?.actual).toBe('4')
    expect(m?.issues.some((i) => i.code === 'OVERFLOW' || i.code === 'VOICE_OVERFLOW')).toBe(false)
    expect(r.blockers).toEqual([])
  })

  it('谱表专用拍号不跨小节泄漏成整行拍号，不再误阻断后续小节', async () => {
    // 第一小节全局 4/4，谱表 2 单独 2/4；第二小节省略拍号但仍是 4/4 内容。
    // 旧实现把谱表 2 的 2/4 当成整行拍号继承到第二小节 → 4/4 内容被判 OVERFLOW 阻断。
    const attrsStaff24 = '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><time number="2"><beats>2</beats><beat-type>4</beat-type></time></attributes>'
    const r = await validateGate(score(measure(1, full, attrsStaff24) + measure(2, full)), {
      autoSafeFixes: false,
      assignNoteIds: false,
      expandRepeats: false,
    })
    expect(r.blockers).toEqual([])
    expect(r.status).not.toBe('blocked')
    const m2 = r.validation?.measures.find((m) => m.measureNumber === '2')
    expect(m2?.expected).toBe('4')
    expect(m2?.actual).toBe('4')
    expect(m2?.issues.some((i) => i.code === 'OVERFLOW' || i.code === 'VOICE_OVERFLOW')).toBe(false)
  })

  it('谱表专用拍号仍按谱表持续生效：后续小节左手 9/8 不被判溢出阻断', async () => {
    const attrsStaff98 = '<attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time><time number="2"><beats>9</beats><beat-type>8</beat-type></time></attributes>'
    const backup = '<backup><duration>16</duration></backup>'
    let staff2 = ''
    for (let i = 0; i < 9; i++) {
      staff2 += `<note><pitch><step>B</step><octave>2</octave></pitch><duration>2</duration><voice>2</voice><staff>2</staff><type>eighth</type></note>`
    }
    const r = await validateGate(score(measure(1, full, attrsStaff98) + measure(2, full + backup + staff2)), {
      autoSafeFixes: false,
      assignNoteIds: false,
      expandRepeats: false,
    })
    expect(r.blockers).toEqual([])
    expect(r.status).not.toBe('blocked')
    const m2 = r.validation?.measures.find((m) => m.measureNumber === '2')
    expect(m2?.issues.some((i) => i.code === 'OVERFLOW' || i.code === 'VOICE_OVERFLOW')).toBe(false)
  })

  it('分谱借用拍号时不把其它声部的谱表专用拍号当成整行拍号', async () => {
    const staffOnly = '<attributes><divisions>4</divisions><time number="2"><beats>2</beats><beat-type>4</beat-type></time></attributes>'
    const xml = `<?xml version="1.0"?><score-partwise version="4.0"><part-list>`
      + `<score-part id="P1"><part-name>RH</part-name></score-part><score-part id="P2"><part-name>LH</part-name></score-part></part-list>`
      + `<part id="P1">${measure(1, full, staffOnly)}</part>`
      + `<part id="P2">${measure(1, full)}</part></score-partwise>`
    const r = await validateGate(xml, { autoSafeFixes: false, assignNoteIds: false, expandRepeats: false })
    expect(r.blockers).toEqual([])
    expect(r.status).not.toBe('blocked')
  })

  it('溢出不提供删音/截断/确认放行，保持 blocked', async () => {
    const r = await validateGate(score(measure(1, full + q('G'), attrs)))
    expect(r.status).toBe('blocked')
    expect(r.actions.some((a) => /truncate|delete|remove-note/.test(a.kind))).toBe(false)
    expect(r.actions.some((a) => a.kind === 'accept-review')).toBe(false)
    const forced = acceptGateReview(r, () => true)
    expect(forced.status).toBe('blocked')
  })

  it('未标记首小节弱起：needs-consent，确认后放行且不影响其余待确认', async () => {
    const r = await validateGate(score(measure(1, q('C'), attrs) + measure(2, full)))
    expect(r.status).toBe('needs-consent')
    const accepted = acceptGateReview(r, 'FIRST_UNDERFULL')
    expect(accepted.status).toBe('ready')
    expect(accepted.validation?.counts.review ?? -1).toBe(0)
  })

  it('无 part / 无音符 / 无 measure 均在结构阶段拦截', async () => {
    const noPart = await validateGate('<?xml version="1.0"?><score-partwise version="4.0"><part-list/></score-partwise>')
    expect(noPart.status).toBe('blocked')
    expect(noPart.blockers[0]?.code).toBe('NO_PART')
    const noNote = await validateGate(score(measure(1, '', attrs)))
    expect(noNote.status).toBe('blocked')
    expect(noNote.blockers[0]?.code).toBe('NO_NOTE')
    const noMeasure = await validateGate(score(q('C')))
    expect(noMeasure.status).toBe('blocked')
    expect(noMeasure.blockers[0]?.code).toBe('NO_MEASURE')
  })

  it('关闭 autoSafeFixes/assignNoteIds 后纯校验不做任何修复（主项目管线模式）', async () => {
    const xml = score(measure(1, full, attrs))
    const r = await validateGate(xml, { autoSafeFixes: false, assignNoteIds: false, expandRepeats: false })
    expect(r.status).toBe('ready')
    // gate 输出会经 DOM 序列化（去掉 XML 声明头），正文必须逐字不变
    expect(r.xml).toBe(xml.replace(/^<\?xml[^>]*\?>/, ''))
    expect(r.logs.some((l) => l.code.startsWith('AUTO_'))).toBe(false)
  })
})
