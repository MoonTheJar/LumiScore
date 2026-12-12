import { describe, expect, it, vi } from 'vitest'
import {
  ENGINE_FILES,
  ENGINE_SOURCES,
  engineFileUrls,
  engineSourceOrder,
  probeEngineSource,
  probeEngineSources,
} from './engine-source'

const ROOT = 'https://app.example/base/'

function headResponse(status: number): Response {
  return new Response(null, { status })
}

function fetchBySource(
  handler: (sourceId: string, file: string, method: string) => Response | Promise<Response>,
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const source = ENGINE_SOURCES.find((s) => url.startsWith(s.base ?? `${ROOT}webmscore/`))
    if (!source) throw new Error(`unexpected url ${url}`)
    const file = ENGINE_FILES.find((f) => url.endsWith(f))
    if (!file) throw new Error(`unexpected engine file ${url}`)
    return handler(source.id, file, init?.method ?? 'GET')
  }) as typeof fetch
}

describe('engineSourceOrder', () => {
  it('keeps local first by default', () => {
    expect(engineSourceOrder().map((s) => s.id)).toEqual([
      'local', 'jsdelivr', 'fastly', 'unpkg',
    ])
  })

  it('moves a manual source to the front without losing the fallback order', () => {
    expect(engineSourceOrder('fastly').map((s) => s.id)).toEqual([
      'fastly', 'local', 'jsdelivr', 'unpkg',
    ])
  })

  it('ignores unknown ids and does not mutate the public list', () => {
    expect(engineSourceOrder('nope').map((s) => s.id)).toEqual(ENGINE_SOURCES.map((s) => s.id))
    expect(ENGINE_SOURCES[0]!.id).toBe('local')
  })
})

describe('engineFileUrls', () => {
  it('uses the corrected mem.wasm name for the bundled source', () => {
    const urls = engineFileUrls(ENGINE_SOURCES[0]!, ROOT)
    expect(urls['webmscore.lib.mem.wasm']).toBe(`${ROOT}webmscore/webmscore.lib.mem.wasm`)
    expect(Object.values(urls).some((u) => u.endsWith('webmscore.lib.js.mem'))).toBe(false)
  })

  it('uses the exact pinned npm version for every mirror', () => {
    for (const source of ENGINE_SOURCES.slice(1)) {
      const urls = engineFileUrls(source, ROOT)
      for (const file of ENGINE_FILES) {
        expect(urls[file]).toBe(`${source.base}${file}`)
        expect(urls[file]).toContain('webmscore@1.2.1')
      }
    }
  })
})

describe('probeEngineSource', () => {
  it('passes only when all three files respond successfully', async () => {
    const fetchImpl = fetchBySource(() => headResponse(200))
    const result = await probeEngineSource(ENGINE_SOURCES[0]!, ROOT, fetchImpl)
    expect(result.ok).toBe(true)
    expect(result.files).toHaveLength(3)
    expect(result.files.every((f) => f.ok)).toBe(true)
  })

  it('attributes a 404 to the exact file and source', async () => {
    const fetchImpl = fetchBySource((_id, file) =>
      headResponse(file === 'webmscore.lib.mem.wasm' ? 404 : 200))
    const result = await probeEngineSource(ENGINE_SOURCES[0]!, ROOT, fetchImpl)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('webmscore.lib.mem.wasm')
    expect(result.reason).toContain('404')
    expect(result.files.find((f) => f.file === 'webmscore.lib.mem.wasm')?.status).toBe(404)
  })

  it('treats 405 HEAD as unsupported and confirms with a ranged GET', async () => {
    const get = vi.fn(async () => new Response(null, { status: 206 }))
    const fetchImpl = fetchBySource((_id, _file, method) =>
      method === 'HEAD' ? headResponse(405) : get())
    const result = await probeEngineSource(ENGINE_SOURCES[1]!, ROOT, fetchImpl)
    expect(result.ok).toBe(true)
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('records network failures instead of throwing', async () => {
    const fetchImpl = (async () => { throw new TypeError('Failed to fetch') }) as typeof fetch
    const result = await probeEngineSource(ENGINE_SOURCES[0]!, ROOT, fetchImpl)
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('Failed to fetch')
    expect(result.files.every((f) => f.status === 0)).toBe(true)
  })
})

describe('probeEngineSources', () => {
  it('stops at the first usable source and returns earlier failures for diagnostics', async () => {
    const fetchImpl = fetchBySource((id) => headResponse(id === 'jsdelivr' ? 200 : 404))
    const { found, results } = await probeEngineSources(ROOT, null, fetchImpl)
    expect(found?.id).toBe('jsdelivr')
    expect(results.map((r) => r.source.id)).toEqual(['local', 'jsdelivr'])
    expect(results[0]!.ok).toBe(false)
  })

  it('tries every source when none is usable', async () => {
    const fetchImpl = fetchBySource(() => headResponse(500))
    const { found, results } = await probeEngineSources(ROOT, null, fetchImpl)
    expect(found).toBeNull()
    expect(results).toHaveLength(ENGINE_SOURCES.length)
    expect(results.every((r) => !r.ok)).toBe(true)
  })
})
