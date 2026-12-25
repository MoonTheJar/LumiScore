import { describe, expect, it } from 'vitest'
import {
  QUALITY_HEIGHT,
  bitrateFor,
  evenWidth,
  forcedCodecFor,
  h264CandidatesFor,
  planVideoConfig,
} from './video-export-plan'

const policy = (tier: number, exportMaxHeight: number, exportMaxFps: number) => ({
  tier,
  exportMaxHeight,
  exportMaxFps,
})

describe('video export plan', () => {
  it('selects H.264 candidates by level limits instead of probing Baseline 3.1 everywhere', () => {
    const hd = h264CandidatesFor(1920, 1080, 30)
    expect(hd.map((c) => c.codecString)).toEqual([
      'avc1.640028',
      'avc1.640032',
      'avc1.640033',
      'avc1.640034',
    ])
    expect(hd.some((c) => c.codecString === 'avc1.42E01F')).toBe(false)

    const uhd60 = h264CandidatesFor(3840, 2160, 60)
    expect(uhd60.map((c) => c.codecString)).toEqual(['avc1.640034'])

    const sd = h264CandidatesFor(1280, 720, 30)
    expect(sd[0]!.codecString).toBe('avc1.42E01F')
  })

  it('forcedCodecFor chooses the smallest level covering the frame size and fps', () => {
    expect(forcedCodecFor(3840, 2160, 60).codecString).toBe('avc1.640034')
    expect(forcedCodecFor(1920, 1080, 60).codecString).toBe('avc1.640032')
    expect(forcedCodecFor(1920, 1080, 30).codecString).toBe('avc1.640028')
  })

  it('caps by the device policy (Device & performance) and reports policyCapped', async () => {
    const seen: Array<{ width: number; height: number; fps: number }> = []
    const plan = await planVideoConfig({
      wantHeight: QUALITY_HEIGHT['2160p'],
      wantFps: 60,
      aspect: 16 / 9,
      bitrateMul: 1,
      policy: policy(2, 1080, 30),
      probe: async (cfg) => {
        seen.push(cfg)
        return true
      },
    })
    expect(plan).not.toBeNull()
    expect(plan).toMatchObject({
      w: 1920,
      h: 1080,
      fps: 30,
      degraded: true,
      policyCapped: true,
      browserCapped: false,
      forced: false,
    })
    expect(seen[0]).toMatchObject({ width: 1920, height: 1080, fps: 30 })
  })

  it('keeps 4K60 when policy allows it and the browser encoder supports it', async () => {
    const plan = await planVideoConfig({
      wantHeight: 2160,
      wantFps: 60,
      aspect: 16 / 9,
      policy: policy(5, 2160, 60),
      probe: async () => true,
    })
    expect(plan).toMatchObject({
      w: 3840,
      h: 2160,
      fps: 60,
      degraded: false,
      policyCapped: false,
      browserCapped: false,
      forced: false,
    })
    expect(plan!.bitrate).toBe(bitrateFor(2160, 60))
  })

  it('degrades only as far as the browser encoder requires and flags browserCapped', async () => {
    const plan = await planVideoConfig({
      wantHeight: 2160,
      wantFps: 60,
      aspect: 16 / 9,
      policy: policy(5, 2160, 60),
      probe: async (cfg) => cfg.height <= 1080,
    })
    expect(plan).toMatchObject({
      w: 1920,
      h: 1080,
      fps: 60,
      degraded: true,
      policyCapped: false,
      browserCapped: true,
    })
  })

  it('keeps the requested quality/fps when the user ignores the risk (no degradation)', async () => {
    let probed = 0
    const plan = await planVideoConfig({
      wantHeight: 2160,
      wantFps: 60,
      aspect: 16 / 9,
      policy: policy(2, 1080, 30),
      forceOriginal: true,
      probe: async () => {
        probed++
        return false
      },
    })
    expect(probed).toBe(0)
    expect(plan).toMatchObject({
      w: 3840,
      h: 2160,
      fps: 60,
      degraded: false,
      policyCapped: false,
      browserCapped: false,
      forced: true,
    })
  })

  it('returns null when no H.264 candidate is supported within the policy cap', async () => {
    const plan = await planVideoConfig({
      wantHeight: 1080,
      wantFps: 30,
      aspect: 16 / 9,
      policy: policy(3, 1080, 60),
      probe: async () => false,
    })
    expect(plan).toBeNull()
  })

  it('keeps even widths for portrait/wide aspects and clamps to 4096', () => {
    expect(evenWidth(1080, 9 / 16)).toBe(608)
    expect(evenWidth(2160, 32 / 9)).toBe(4096)
  })
})
