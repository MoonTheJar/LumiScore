import { describe, expect, it } from 'vitest'
import { checkXmlStructure, expandRepeatsXml } from './score-preprocess'

function scoreWith(inner: string): string {
  return `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${inner}</part></score-partwise>`
}

function measure(number: number, extras = '', divisions = 1, step = 'C'): string {
  return `<measure number="${number}"><attributes><divisions>${divisions}</divisions></attributes><note><pitch><step>${step}</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>${extras}</measure>`
}

describe('expandRepeatsXml / 等长但非恒等顺序', () => {
  it('D.C. 跳回后在 Fine 停止：order=[0,0,1]，长度等于原 3 小节仍须展开清理', () => {
    const xml = scoreWith([
      measure(1, '<sound dacapo="yes"/>', 1, 'C'),
      measure(2, '<sound fine="yes"/>', 1, 'D'),
      measure(3, '', 1, 'E'),
    ].join(''))
    const out = expandRepeatsXml(xml)
    expect(out.repeat.length).toBeGreaterThan(0)
    const doc = new DOMParser().parseFromString(out.xml, 'application/xml')
    const measures = Array.from(doc.getElementsByTagName('measure'))
    expect(measures).toHaveLength(3)
    expect(measures.map((m) => m.getAttribute('number'))).toEqual(['1', '2', '3'])
    // 展开后的顺序是原 1、原 1、原 2：第三小节不应出现。
    expect(Array.from(doc.getElementsByTagName('step')).map((s) => s.textContent)).toEqual(['C', 'C', 'D'])
    const soundAttrs = Array.from(doc.getElementsByTagName('sound')).flatMap((s) =>
      ['dacapo', 'dalsegno', 'tocoda', 'coda', 'segno', 'fine'].map((a) => s.getAttribute(a)),
    )
    expect(soundAttrs.every((v) => v === null)).toBe(true)
  })

  it('无反复且顺序恒等时保持原样', () => {
    const xml = scoreWith(measure(1) + measure(2))
    const out = expandRepeatsXml(xml)
    expect(out.repeat).toEqual([])
    expect(out.xml).toBe(xml)
  })
})

describe('checkXmlStructure / 非时值基本结构', () => {
  it('接受正常的 pitch / rest / unpitched 与正整数 divisions', () => {
    const xml = scoreWith([
      '<measure number="1"><attributes><divisions>2</divisions></attributes><note><rest/><duration>1</duration></note><note><unpitched/><duration>1</duration></note></measure>',
    ].join(''))
    expect(checkXmlStructure(xml)).toEqual([])
  })

  it('拒绝没有小节的 part、非法 divisions 和缺少音高类型的 note', () => {
    expect(checkXmlStructure(scoreWith('')).some((e) => /measure/i.test(e))).toBe(true)
    const badDiv = scoreWith(measure(1, '', 0))
    expect(checkXmlStructure(badDiv).some((e) => e.includes('divisions'))).toBe(true)
    const badNote = scoreWith('<measure number="1"><attributes><divisions>1</divisions></attributes><note><duration>1</duration></note></measure>')
    expect(checkXmlStructure(badNote).some((e) => /pitch|乐音/i.test(e))).toBe(true)
  })

  it('不检查小节总时值/voice 是否填满（留给专门的时值流程）', () => {
    const underfilled = scoreWith('<measure number="1"><attributes><divisions>4</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note></measure>')
    expect(checkXmlStructure(underfilled)).toEqual([])
  })
})
