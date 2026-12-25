import { describe, expect, it } from 'vitest'
import {
  LINK_AI_FORMAT,
  LINK_AI_VERSION,
  linkAiMarkdown,
  parseLinkAiText,
  scoreFingerprint,
  validateLinkAiPatch,
  type LinkAiData,
} from './link-ai'

const positions = new Map([
  ['n1', { noteId: 'n1', measure: 1, onset: 0, endpoint: true }],
  ['n2', { noteId: 'n2', measure: 1, onset: 1, endpoint: true }],
  ['n3', { noteId: 'n3', measure: 2, onset: 0, endpoint: true }],
])
const noteIds = new Set(positions.keys())
const fp = scoreFingerprint('<score>x</score>')

function validPatch(): any {
  return {
    format: LINK_AI_FORMAT,
    version: LINK_AI_VERSION,
    score: { fingerprint: fp },
    mode: 'replace',
    paths: [{ id: 'p1', trackKey: 't0', auto: [['n1', 'n2']], manual: [['n2', 'n3']] }],
  }
}

function validate(raw: unknown) {
  return validateLinkAiPatch(raw as Parameters<typeof validateLinkAiPatch>[0], {
    noteIds,
    positions,
    fingerprint: fp,
    currentPathIds: new Set(['p1']),
  })
}

describe('link-ai Markdown 解析', () => {
  it('接收整份 Markdown 说明中的 JSON 代码块', () => {
    const md = `# AI 返回\n\n已按要求修改：\n\n\`\`\`json\n${JSON.stringify(validPatch())}\n\`\`\`\n\n以上。`
    const parsed = parseLinkAiText(md)
    expect(parsed.source).toBe('fenced')
    expect(parsed.data.paths).toHaveLength(1)
  })

  it('接收裸 JSON 和前后带解释的 JSON', () => {
    expect(parseLinkAiText(JSON.stringify(validPatch())).data.mode).toBe('replace')
    const wrapped = `结果如下：${JSON.stringify(validPatch())} 请查收`
    expect(parseLinkAiText(wrapped).data.paths).toHaveLength(1)
  })

  it('没有 paths 或 JSON 损坏时明确报错', () => {
    expect(() => parseLinkAiText('')).toThrow('为空')
    expect(() => parseLinkAiText('```json\n{"ok":true}\n```')).toThrow('paths')
    expect(() => parseLinkAiText('not json at all')).toThrow()
  })

  it('导出包含规范、完整 heads、当前 paths 与 MusicXML', () => {
    const data: LinkAiData = {
      format: LINK_AI_FORMAT,
      version: 1,
      score: { name: '测试', fingerprint: fp, noteCount: 3 },
      rules: { edge: 'e', paths: 'p', scope: 's', anchors: 'a' },
      heads: [],
      paths: [],
    }
    const md = linkAiMarkdown(data, '<score>full xml</score>')
    expect(md).toContain('修改规范')
    expect(md).toContain(fp)
    expect(md).toContain('<score>full xml</score>')
    expect(md.match(/^```json/gm)).toHaveLength(1)
  })
})

describe('link-ai 覆盖前校验', () => {
  it('合法数据通过并保留边', () => {
    const result = validate(validPatch())
    expect(result.errors).toEqual([])
    expect(result.paths[0]!.auto).toEqual([['n1', 'n2']])
    expect(result.paths[0]!.manual).toEqual([['n2', 'n3']])
  })

  it('指纹不一致时拒绝，防止覆盖另一首谱', () => {
    const raw = validPatch()
    raw.score.fingerprint = 'other-score'
    expect(validate(raw).errors.join('\n')).toContain('另一首乐谱')
  })

  it('未知 ID、自环、倒流/同刻边、重复路径均报错', () => {
    const unknown = validPatch()
    unknown.paths[0]!.auto = [['n1', 'missing']]
    expect(validate(unknown).errors.join('\n')).toContain('不存在')

    const loop = validPatch()
    loop.paths[0]!.auto = [['n1', 'n1']]
    expect(validate(loop).errors.join('\n')).toContain('自环')

    const backward = validPatch()
    backward.paths[0]!.auto = [['n2', 'n1']]
    expect(validate(backward).errors.join('\n')).toContain('倒流')

    const sameTime = validPatch()
    sameTime.paths[0]!.auto = [['n1', 'n1']]
    expect(validate(sameTime).errors.length).toBeGreaterThan(0)

    const dup = validPatch()
    dup.paths.push({ ...dup.paths[0]! })
    expect(validate(dup).errors.join('\n')).toContain('重复')
  })

  it('接受合法复倚音同拍位步骤，仍拒绝普通同刻和弦与同步骤倚音互连', () => {
    const gracePositions = new Map([
      ['g1', { noteId: 'g1', measure: 1, onset: 1, endpoint: true, grace: true, graceRole: 'BRIDGE' as const, graceMainId: 'm1', graceOrder: 0, graceGroup: 'g' }],
      ['g1c', { noteId: 'g1c', measure: 1, onset: 1, endpoint: true, grace: true, chord: true, graceRole: 'BRIDGE' as const, graceMainId: 'm1', graceOrder: 0, graceGroup: 'g' }],
      ['g2', { noteId: 'g2', measure: 1, onset: 1, endpoint: true, grace: true, graceRole: 'BRIDGE' as const, graceMainId: 'm1', graceOrder: 1, graceGroup: 'g' }],
      ['m1', { noteId: 'm1', measure: 1, onset: 1, endpoint: true, grace: false, chord: false }],
      ['m1c', { noteId: 'm1c', measure: 1, onset: 1, endpoint: true, grace: false, chord: true }],
    ])
    const ids = new Set(gracePositions.keys())
    const raw = validPatch()
    raw.paths[0]!.auto = [['g1', 'g2'], ['g2', 'm1']]
    raw.paths[0]!.manual = []
    const ok = validateLinkAiPatch(raw as any, {
      noteIds: ids, positions: gracePositions, fingerprint: fp, currentPathIds: new Set(['p1']),
    })
    expect(ok.errors).toEqual([])

    raw.paths[0]!.auto = [['g1', 'g1c']]
    const sameStep = validateLinkAiPatch(raw as any, {
      noteIds: ids, positions: gracePositions, fingerprint: fp, currentPathIds: new Set(['p1']),
    })
    expect(sameStep.errors.join('\n')).toContain('同刻边')

    raw.paths[0]!.auto = [['m1', 'm1c']]
    const chord = validateLinkAiPatch(raw as any, {
      noteIds: ids, positions: gracePositions, fingerprint: fp, currentPathIds: new Set(['p1']),
    })
    expect(chord.errors.join('\n')).toContain('同刻边')
  })

  it('非法颜色/锚点与 policy 被拒绝；merge 新路径只给警告', () => {
    const color = validPatch()
    color.paths[0]!.color = 'red'
    expect(validate(color).errors.join('\n')).toContain('#RRGGBB')

    const anchors = validPatch()
    anchors.paths[0]!.anchors = { start: [{ id: 'a', y: NaN }] }
    expect(validate(anchors).errors.length).toBeGreaterThan(0)

    const policy = validPatch()
    policy.policy = { scope: 'bad', succ: 'onset' }
    expect(validate(policy).errors.join('\n')).toContain('policy')

    const merge = validPatch()
    merge.mode = 'merge'
    merge.paths[0]!.id = 'p-new'
    const result = validate(merge)
    expect(result.errors).toEqual([])
    expect(result.warnings.join('\n')).toContain('新增路径')
  })

  it('指纹稳定且不同 XML 不同', () => {
    expect(scoreFingerprint('<a/>')).toBe(scoreFingerprint('<a/>'))
    expect(scoreFingerprint('<a/>')).not.toBe(scoreFingerprint('<b/>'))
  })
})
