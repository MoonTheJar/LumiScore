import { beforeEach, describe, expect, it } from 'vitest'
import { migrateTrackPrefsName, patchTrackPref, readTrackPrefs, trackPrefsKey } from './track-prefs'

describe('track-prefs 跨页与改名迁移', () => {
  beforeEach(() => localStorage.clear())

  it('改曲名时旧偏好并入新 key 且清理旧 key；新 key 已有同轨设置优先', () => {
    patchTrackPref('Old', 0, { sound: { kind: 'online', sfName: 'violin' }, volume: 1.2 })
    patchTrackPref('Old', 1, { muted: true })
    patchTrackPref('New', 1, { volume: 0.5 })

    expect(migrateTrackPrefsName('Old', 'New')).toBe('New')
    expect(readTrackPrefs('New').t0?.sound).toEqual({ kind: 'online', sfName: 'violin' })
    expect(readTrackPrefs('New').t0?.volume).toBe(1.2)
    expect(readTrackPrefs('New').t1?.muted).toBe(true)
    expect(readTrackPrefs('New').t1?.volume).toBe(0.5)
    expect(localStorage.getItem(trackPrefsKey('Old'))).toBeNull()
  })
})
