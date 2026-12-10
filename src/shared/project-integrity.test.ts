// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { buildProjectManifest, encodeManifest, verifyProjectManifest } from './project-integrity'

const encoder = new TextEncoder()

describe('project integrity manifest', () => {
  it('builds and verifies SHA-256 for the three core files', async () => {
    const files = {
      'lumiscore.xml': encoder.encode('<score/>'),
      'lumiscore.midi': new Uint8Array([1, 2, 3]),
      'id-map.json': encoder.encode('{"v":1}'),
    }
    const manifest = await buildProjectManifest(files)
    expect(manifest.files.map((entry) => entry.path)).toEqual(['lumiscore.xml', 'lumiscore.midi', 'id-map.json'])
    const checked = await verifyProjectManifest(files, encodeManifest(manifest))
    expect(checked.errors).toEqual([])
  })

  it('rejects a tampered core file', async () => {
    const files = {
      'lumiscore.xml': encoder.encode('<score/>'),
      'lumiscore.midi': new Uint8Array([1, 2, 3]),
      'id-map.json': encoder.encode('{"v":1}'),
    }
    const manifest = await buildProjectManifest(files)
    files['lumiscore.xml'] = encoder.encode('<score changed="true"/>')
    const checked = await verifyProjectManifest(files, encodeManifest(manifest))
    expect(checked.errors.some((error) => error.includes('SHA-256 校验失败：lumiscore.xml'))).toBe(true)
  })
})
