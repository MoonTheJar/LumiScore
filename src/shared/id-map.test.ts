import { Midi } from '@tonejs/midi'
import { describe, expect, it } from 'vitest'
import { buildProjectIdMap, computeSvgBinding, validateProjectIdMap } from './id-map'
import { bytesToBase64 } from './project-integrity'

const xml = `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note id="n1"><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note><note id="n2"><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note></measure></part></score-partwise>`

function midiB64(): string {
  const midi = new Midi()
  midi.addTrack().addNote({ midi: 60, time: 0, duration: 1 })
  midi.tracks[0]!.addNote({ midi: 62, time: 1, duration: 1 })
  return bytesToBase64(new Uint8Array(midi.toArray()))
}

describe('project ID map', () => {
  it('maps XML note IDs to MIDI event indexes', () => {
    const map = buildProjectIdMap(xml, midiB64())
    expect(map.heads).toHaveLength(2)
    expect(map.heads[0]).toMatchObject({ id: 'n1', midi: 60, time: 0, eventIndex: 0 })
    expect(map.heads[1]).toMatchObject({ id: 'n2', midi: 62, time: 1, eventIndex: 1 })
    expect(map.stats.matched).toBe(2)
  })

  it('rejects links that reference IDs outside the map', () => {
    const b64 = midiB64()
    const map = buildProjectIdMap(xml, b64)
    const links = JSON.stringify({ v: 5, paths: [{ id: 'p1', auto: [['n1', 'missing']], manual: [] }] })
    const checked = validateProjectIdMap(JSON.stringify(map), xml, b64, links)
    expect(checked.errors.some((error) => error.includes('missing'))).toBe(true)
  })

  it('accepts a score SVG whose note IDs match the binding', async () => {
    const b64 = midiB64()
    const map = buildProjectIdMap(xml, b64)
    const svg = '<svg><g class="note" id="n1"/><g class="note" id="n2"/></svg>'
    map.svg = await computeSvgBinding(svg)
    // 核心对账要先过：带 svg 绑定的映射与重建结果比较时绑定字段被剥离
    const checked = validateProjectIdMap(JSON.stringify(map), xml, b64, null, map.svg)
    expect(checked.errors).toEqual([])
  })

  it('rejects a tampered score SVG binding and stays sameIdMap-stable otherwise', async () => {
    const b64 = midiB64()
    const map = buildProjectIdMap(xml, b64)
    map.svg = await computeSvgBinding('<svg><g class="note" id="n1"/><g class="note" id="n2"/></svg>')
    const tampered = await computeSvgBinding('<svg><g class="note" id="n1"/><g class="note" id="n9"/></svg>')
    const checked = validateProjectIdMap(JSON.stringify(map), xml, b64, null, tampered)
    expect(checked.errors.some((error) => error.includes('绑定不一致'))).toBe(true)
    const missing = validateProjectIdMap(JSON.stringify(map), xml, b64, null, null)
    expect(missing.errors).toEqual([])
    expect(missing.warnings.some((w) => w.includes('score.svg'))).toBe(true)
  })
})
