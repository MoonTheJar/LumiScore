import { beforeEach, describe, expect, it } from 'vitest'
import { applyProjectState, collectProjectState, type ProjectState } from './project-state'

describe('project state round-trip', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it('honors excluded score payloads in machine-readable state', () => {
    sessionStorage.setItem('lumiscore.name', 'QA')
    sessionStorage.setItem('lumiscore.xml', '<score/>')
    sessionStorage.setItem('lumiscore.midi', 'midi')
    sessionStorage.setItem('lumiscore.midiOrig', 'orig')
    const state = collectProjectState(5, { xml: false, midi: true, origMidi: false })
    expect(state.session['lumiscore.xml']).toBeUndefined()
    expect(state.session['lumiscore.midi']).toBe('midi')
    expect(state.session['lumiscore.midiOrig']).toBeUndefined()
  })

  it('clears same-name local trackPrefs when the package carries none', () => {
    localStorage.setItem('lumiscore.trackPrefs.QA', JSON.stringify({ t0: { sound: { kind: 'synth' } } }))
    const state: ProjectState = {
      version: 2,
      app: 'QA',
      exportedAt: '',
      step: 3,
      name: 'QA',
      session: { 'lumiscore.name': 'QA' },
      prefs: {},
      surf: null,
      cam: null,
      time: null,
      resources: [],
      trackPrefs: null,
    }
    applyProjectState(state)
    expect(localStorage.getItem('lumiscore.trackPrefs.QA')).toBeNull()
  })

  it('collects performance and floating FPS preferences', () => {
    localStorage.setItem('lumiscore.customFpsLimit', '45')
    localStorage.setItem('lumiscore.customDprLimit', '1.25')
    localStorage.setItem('lumiscore.float.fps.pos', '{"x":10,"y":20}')
    const state = collectProjectState(5)
    expect(state.prefs['lumiscore.customFpsLimit']).toBe('45')
    expect(state.prefs['lumiscore.customDprLimit']).toBe('1.25')
    expect(state.prefs['lumiscore.float.fps.pos']).toBe('{"x":10,"y":20}')
  })

  it('round-trips camera smoothing/offset and SVG text preferences', () => {
    const cam = {
      mode: 'timeline', focus: 1.2, r: 4, rx: 52, ry: 0, rz: 0,
      tol: 0.12, smooth: 0.8, tolView: true, off: 2.5, offY: -3,
    }
    localStorage.setItem('lumiscore.cam3d', JSON.stringify(cam))
    localStorage.setItem('lumiscore.svgTextToPath', '0')
    const exported = collectProjectState(5)
    expect(exported.cam).toMatchObject({ smooth: 0.8, tolView: true, off: 2.5, offY: -3 })
    expect(exported.prefs['lumiscore.svgTextToPath']).toBe('0')

    applyProjectState(exported, { preferences: 'replace' })
    expect(JSON.parse(localStorage.getItem('lumiscore.cam3d')!)).toMatchObject(cam)
    expect(localStorage.getItem('lumiscore.svgTextToPath')).toBe('0')
  })

  it('fully replaces managed preferences and scene state', () => {
    localStorage.setItem('lumiscore.theme', 'dark')
    localStorage.setItem('lumiscore.surf3d', '{"old":true}')
    localStorage.setItem('lumiscore.cam3d', '{"old":true}')
    localStorage.setItem('lumiscore.float.old.pos', '{"x":1}')
    const state: ProjectState = {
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
    }
    expect(applyProjectState(state, { preferences: 'replace' })).toBe(5)
    expect(localStorage.getItem('lumiscore.theme')).toBeNull()
    expect(localStorage.getItem('lumiscore.surf3d')).toBeNull()
    expect(localStorage.getItem('lumiscore.cam3d')).toBeNull()
    expect(localStorage.getItem('lumiscore.float.old.pos')).toBeNull()
  })

  it('restores only time fields present in the package', () => {
    sessionStorage.setItem('lumiscore.links', JSON.stringify({ offStart: 9, offEnd: 8, paths: [] }))
    localStorage.setItem('lumiscore.avOffset', '3')
    const state: ProjectState = {
      version: 2,
      app: 'QA',
      exportedAt: '',
      step: 5,
      name: 'QA',
      session: { 'lumiscore.links': JSON.stringify({ offStart: 9, offEnd: 8, paths: [] }) },
      prefs: {},
      surf: { flightMs: 9000 },
      cam: null,
      time: { offStart: 1.2 },
      resources: [],
    }
    applyProjectState(state, { preferences: 'replace' })
    const links = JSON.parse(sessionStorage.getItem('lumiscore.links')!)
    expect(links.offStart).toBe(1.2)
    expect(links.offEnd).toBeUndefined()
    expect(localStorage.getItem('lumiscore.avOffset')).toBeNull()
    expect(JSON.parse(localStorage.getItem('lumiscore.surf3d')!).flightMs).toBe(1200)
  })
})
