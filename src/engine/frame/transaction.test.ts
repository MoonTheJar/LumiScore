import { describe, expect, it } from 'vitest'
import { TransactionalEditor } from './transaction'
import type { ProjectSpec } from './spec'

function spec(revision = 0): ProjectSpec {
  return {
    schemaVersion: 1,
    revision,
    scoreId: 'score',
    seed: 1,
    score: { xml: '<score/>', symbolEdits: { o: [], h: [], x: {}, f: [], s: {}, bw: [], fb: {} }, links: {}, trajShape: {} },
    surf: {
      viewRadius: 10,
      mat: {
        score: { source: 'preset', preset: 'paper', tex: '', color: null, inkColor: null, texScale: 4 },
        ground: { source: 'preset', preset: 'paper', tex: '', color: null, inkColor: null, texScale: 4 },
        ball: { source: 'preset', preset: 'flat', tex: '', color: null, inkColor: null, texScale: 4 },
      },
      matTune: {
        score: { rough: 0.5, metal: 0, trans: 1 },
        ground: { rough: 0.5, metal: 0, trans: 1 },
        ball: { rough: 0.5, metal: 0, trans: 1 },
      },
      selectedObject: 'score',
      brightBall: 1,
      glowBall: 0,
      brightLit: 1,
      glowLit: 0,
      brightGround: 1,
      groundWidth: 10,
      groundWidthAuto: false,
      groundFade: 1,
      glowGround: 0,
      brightSky: 1,
      glowSky: 0,
      bloomStrength: 1,
      selectiveBloom: true,
      scoreGlow: 0,
      lighting: { ambient: 1, ambientColor: 0xffffff, keyColor: 0xffffff, keyIntensity: 0, keyAzimuth: 0, keyElevation: 0, env: 0 },
      device: 'auto',
      rt: false,
      fpsLimit: 60,
      showFps: true,
      rise: 0.1,
      theme: 'auto',
      sceneTheme: 'auto',
      fx: {
        flashEnabled: true, flash: 1, ringEnabled: true, ring: 1, ringSpread: 1, ringDur: 0.5,
        ringWidth: 0.1, ringSoft: 2, ringWave: 0, sparkCount: 10, sparkEnabled: true, sparkSpeed: 1, sparkSize: 1,
      },
      ballSize: 1,
      flightMs: 700,
      bloomThreshold: 0.2,
      bloomAutoThreshold: false,
      bloomRadius: 0.5,
      ballLightIntensity: 0,
      trailPct: 100,
      litEnabled: true,
      litFollowBall: true,
      litColor: 0xffffff,
      litTie: 'stream',
      litSlur: 'off',
      litFingering: 'off',
      litChordMark: 'off',
      litLyric: 'off',
      waterOn: false,
      waterAmp: 0,
      waterSpeed: 0,
      waterWaveLen: 1,
      waterColor: 0xffffff,
      trajShape: 'parabola',
      jumpHeight: 0.1,
      termLeadGap: 90,
      termTailGap: 90,
      termLeadHFollow: true,
      termTailHFollow: true,
      termLeadH: 1,
      termTailH: 1,
      trackLine: { style: 'solid', opacity: 1, color: 0xffffff, followTrack: true },
      startLine: { style: 'solid', opacity: 1, color: 0xffffff },
      endLine: { style: 'solid', opacity: 1, color: 0xffffff },
      pathNames: [],
      pathColors: [],
      pathDefaultColors: [],
      selectedPaths: [],
      pathNums: {},
      pathStrs: {},
      repair: { patrolOn: false, autoApply: false, intervalSec: 30, onBoot: false, onSetting: false, onVisible: false, onContext: false },
    // 事务测试只读取少量 surf 字段，无需构造完整的最新版场景设置。
    } as unknown as ProjectSpec['surf'],
    camera: { mode: 'timeline', focusX: 0, focusY: 0, radius: 100, rot: [52, 0, 0], freePose: [0, 300, 300, 0, 0, 0], followTargetId: null, tol: 0, smooth: 0.45, tolView: true, off: 0, offY: 0 },
    time: { avOffsetSec: 0, axisLead: 0.7, axisTail: 0.7, speed: 1 },
    device: {
      tier: 3, detectedTier: 3, mode: 'balanced', renderer: 'auto', maxFps: 60, maxDpr: 1.5,
      bloom: true, water: true, raytrace: true, particles: 360, trailPct: 200, exportMaxFps: 60,
      exportMaxHeight: 2160, scoreBatch: 8, warmup: 'idle', uiSuggestion: 'rich',
    },
  }
}

describe('TransactionalEditor', () => {
  it('commits immutable revisions and classifies structural changes', () => {
    const invalidated: string[][] = []
    const editor = new TransactionalEditor(spec(), { invalidate: (tags) => invalidated.push(tags) })
    editor.transact('radius', (draft) => { draft.camera.radius = 120 })
    expect(editor.spec.revision).toBe(1)
    expect(editor.spec.camera.radius).toBe(120)
    expect(Object.isFrozen(editor.spec.camera)).toBe(true)
    editor.transact('color', (draft) => { draft.surf.mat.score.color = 0x123456 })
    expect(invalidated).toContainEqual(['material'])
  })

  it('queues edits while locked and replays them in order', () => {
    const editor = new TransactionalEditor(spec(), { invalidate: () => {} })
    editor.setLocked(true)
    editor.transact('first', (draft) => { draft.camera.radius = 110 })
    editor.transact('second', (draft) => { draft.camera.radius = 120 })
    expect(editor.spec.camera.radius).toBe(100)
    editor.setLocked(false)
    editor.replayPending()
    expect(editor.spec.camera.radius).toBe(120)
    expect(editor.spec.revision).toBe(2)
  })
})
