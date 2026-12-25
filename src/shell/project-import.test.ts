import { Midi } from '@tonejs/midi'
import { zipSync } from 'fflate'
import { beforeEach, describe, expect, it } from 'vitest'
import { buildProjectIdMap, computeSvgBinding } from '../shared/id-map'
import { buildProjectManifest, bytesToBase64, encodeManifest } from '../shared/project-integrity'
import { applyInspectedProject, inspectProjectZip, type ProjectInspection } from './project-import'

function inspection(): ProjectInspection {
  return {
    legacy: false,
    state: {
      version: 2,
      app: 'QA',
      exportedAt: '',
      step: 5,
      name: 'QA',
      session: { 'lumiscore.name': 'QA' },
      prefs: {},
      surf: null,
      cam: null,
      time: null,
      resources: [],
    },
    core: {
      xml: '<score-partwise/>',
      midiB64: 'AAAA',
      linksRaw: '{"v":5,"paths":[]}',
      origMidiB64: null,
    },
    idMap: null,
    errors: [],
    warnings: [],
    hasPreferences: false,
    soundfonts: {},
    scoreSvg: null,
    scoreSvgStatus: 'none',
  }
}

describe('project import application', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it('keeps v2 core payloads after applying project configuration', () => {
    expect(applyInspectedProject(inspection())).toBe(5)
    expect(sessionStorage.getItem('lumiscore.xml')).toBe('<score-partwise/>')
    expect(sessionStorage.getItem('lumiscore.midi')).toBe('AAAA')
    expect(sessionStorage.getItem('lumiscore.links')).toBe('{"v":5,"paths":[]}')
  })

  it('treats links restored from a project ZIP as an explicit finished result', () => {
    const item = inspection()
    item.core.linksRaw = '{"v":5,"paths":[{"id":"p1","auto":[],"manual":[]}]}'
    applyInspectedProject(item)
    const links = JSON.parse(sessionStorage.getItem('lumiscore.links')!)
    expect(links.paths[0].graceEdgesMigrated).toBe(true)
    expect(links.paths[0].auto).toEqual([])
  })

  it('does not mutate storage when validation has blocking errors', () => {
    const bad = inspection()
    bad.errors.push('SHA-256 校验失败')
    expect(() => applyInspectedProject(bad)).toThrow('SHA-256 校验失败')
    expect(sessionStorage.length).toBe(0)
  })

  it('drops an unbound frozen SVG by default and re-renders', () => {
    sessionStorage.setItem('lumiscore.pathSvg', '<svg>stale previous score</svg>')
    const item = inspection()
    item.scoreSvg = '<svg>unbound</svg>'
    item.scoreSvgStatus = 'unbound'
    applyInspectedProject(item)
    expect(sessionStorage.getItem('lumiscore.pathSvg')).toBeNull()
  })

  it('uses an unbound frozen SVG only when the user explicitly opts in', () => {
    const item = inspection()
    item.scoreSvg = '<svg>unbound</svg>'
    item.scoreSvgStatus = 'unbound'
    applyInspectedProject(item, { allowUnboundSvg: true })
    expect(sessionStorage.getItem('lumiscore.pathSvg')).toBe('<svg>unbound</svg>')
  })

  it('always uses a verified bound SVG without a compatibility opt-in', () => {
    const item = inspection()
    item.scoreSvg = '<svg>bound</svg>'
    item.scoreSvgStatus = 'bound'
    applyInspectedProject(item)
    expect(sessionStorage.getItem('lumiscore.pathSvg')).toBe('<svg>bound</svg>')
  })

  it('never allows a mismatched SVG, even with the compatibility opt-in', () => {
    const bad = inspection()
    bad.scoreSvg = '<svg>tampered</svg>'
    bad.scoreSvgStatus = 'mismatch'
    bad.errors.push('score.svg 与 ID 映射的符头绑定不一致')
    expect(() => applyInspectedProject(bad, { allowUnboundSvg: true })).toThrow('绑定不一致')
    expect(sessionStorage.length).toBe(0)
  })

  it('removes a legacy embedded pathSvg when the user declines unbound SVG compatibility', () => {
    const legacy = inspection()
    legacy.legacy = true
    legacy.state.session['lumiscore.pathSvg'] = '<svg>legacy unbound</svg>'
    legacy.scoreSvg = '<svg>legacy unbound</svg>'
    legacy.scoreSvgStatus = 'unbound'
    applyInspectedProject(legacy)
    expect(sessionStorage.getItem('lumiscore.pathSvg')).toBeNull()
  })
})

const xml = `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes><note id="n1"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note></measure></part></score-partwise>`
function midiB64(): string {
  const midi = new Midi()
  midi.addTrack().addNote({ midi: 60, time: 0, duration: 1 })
  return bytesToBase64(new Uint8Array(midi.toArray()))
}

async function projectZip(options: { bindSvg: boolean; tamperSvg?: boolean; embedPathSvg?: boolean; includeSvg?: boolean; malformedSvg?: boolean }): Promise<Uint8Array> {
  const midi = midiB64()
  const map = buildProjectIdMap(xml, midi)
  const svg = '<svg><g class="note" id="n1"/></svg>'
  if (options.bindSvg) map.svg = await computeSvgBinding(svg)
  const project = {
    version: 2,
    app: 'QA',
    exportedAt: '',
    step: 5,
    name: 'QA',
    session: options.embedPathSvg ? { 'lumiscore.pathSvg': '<svg>bypass</svg>' } : {},
    prefs: {},
    surf: null,
    cam: null,
    time: null,
    resources: [],
  }
  const files: Record<string, Uint8Array> = {
    'lumiscore.xml': new TextEncoder().encode(xml),
    'lumiscore.midi': Uint8Array.from(atob(midi), (c) => c.charCodeAt(0)),
    'id-map.json': new TextEncoder().encode(JSON.stringify(map)),
    'project.json': new TextEncoder().encode(JSON.stringify(project)),
  }
  if (options.includeSvg !== false)
    files['score.svg'] = new TextEncoder().encode(
      options.malformedSvg ? '<svg><g class="note" id="n1"></svg>'
        : options.tamperSvg ? '<svg><g class="note" id="n9"/></svg>'
          : svg,
    )
  files['manifest.json'] = encodeManifest(await buildProjectManifest(files))
  return zipSync(files)
}

describe('inspectProjectZip / score.svg binding policy', () => {
  it('marks an unbound SVG as unbound and applies only after explicit opt-in', async () => {
    const checked = await inspectProjectZip(await projectZip({ bindSvg: false }))
    expect(checked).not.toBeNull()
    expect(checked!.errors).toEqual([])
    expect(checked!.scoreSvgStatus).toBe('unbound')
    expect(checked!.warnings.some((w) => w.includes('未做符头一致性校验'))).toBe(true)
    applyInspectedProject(checked!)
    expect(sessionStorage.getItem('lumiscore.pathSvg')).toBeNull()
    applyInspectedProject(checked!, { allowUnboundSvg: true })
    expect(sessionStorage.getItem('lumiscore.pathSvg')).toContain('g class="note"')
  })

  it('marks a valid bound SVG as bound', async () => {
    const checked = await inspectProjectZip(await projectZip({ bindSvg: true }))
    expect(checked!.errors).toEqual([])
    expect(checked!.scoreSvgStatus).toBe('bound')
    applyInspectedProject(checked!)
    expect(sessionStorage.getItem('lumiscore.pathSvg')).toContain('g class="note"')
  })

  it('blocks a mismatched SVG and rejects embedded pathSvg bypasses', async () => {
    const tampered = await inspectProjectZip(await projectZip({ bindSvg: true, tamperSvg: true }))
    expect(tampered!.scoreSvgStatus).toBe('mismatch')
    expect(tampered!.errors.some((e) => e.includes('绑定不一致'))).toBe(true)
    expect(() => applyInspectedProject(tampered!, { allowUnboundSvg: true })).toThrow('绑定不一致')

    const embedded = await inspectProjectZip(await projectZip({ bindSvg: true, embedPathSvg: true }))
    expect(embedded!.errors.some((e) => e.includes('不应重复内嵌 lumiscore.pathSvg'))).toBe(true)
  })

  it('blocks a malformed score.svg with a readable parse error instead of crashing', async () => {
    sessionStorage.clear()
    const checked = await inspectProjectZip(await projectZip({ bindSvg: false, malformedSvg: true }))
    expect(checked).not.toBeNull()
    expect(checked!.scoreSvg).toBeNull()
    expect(checked!.errors.some((e) => e.includes('score.svg 无法解析'))).toBe(true)
    expect(() => applyInspectedProject(checked!)).toThrow()
    expect(sessionStorage.getItem('lumiscore.xml')).toBeNull()
  })

  it('treats a v2 package with only a legacy embedded SVG as unbound, not a hard failure', async () => {
    const checked = await inspectProjectZip(await projectZip({
      bindSvg: false,
      includeSvg: false,
      embedPathSvg: true,
    }))
    expect(checked!.errors).toEqual([])
    expect(checked!.scoreSvgStatus).toBe('unbound')
    applyInspectedProject(checked!)
    expect(sessionStorage.getItem('lumiscore.pathSvg')).toBeNull()
    applyInspectedProject(checked!, { allowUnboundSvg: true })
    expect(sessionStorage.getItem('lumiscore.pathSvg')).toBe('<svg>bypass</svg>')
  })
})
