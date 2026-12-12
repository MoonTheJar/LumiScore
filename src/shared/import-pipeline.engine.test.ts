import { describe, expect, it, vi } from 'vitest'
import { runImportPipeline, type ExternalConverter } from './import-pipeline'
import type { ImportModalHandle } from './import-modal'

function xmlFile(): File {
  const xml = `<?xml version="1.0"?>
<score-partwise version="4.0">
  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
  <part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    <note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>
  </measure></part>
</score-partwise>`
  const bytes = new TextEncoder().encode(xml)
  const file = new File([bytes], 'score.musicxml', { type: 'application/xml' })
  // jsdom 的 File 尚未实现 arrayBuffer()，用同一份字节补齐测试环境差异。
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
  })
  return file
}

function modalStub(): ImportModalHandle & { finishes: { mode: string; hint?: string }[] } {
  const finishes: { mode: string; hint?: string }[] = []
  return {
    finishes,
    setStage: vi.fn(),
    setLogs: vi.fn(),
    requestConsent: vi.fn(async () => false),
    isClosed: () => false,
    finish: (mode, opts) => { finishes.push({ mode, ...(opts?.hint ? { hint: opts.hint } : {}) }) },
    close: vi.fn(),
  }
}

function converter(ensureEngine: NonNullable<ExternalConverter['ensureEngine']> | undefined): ExternalConverter {
  return {
    ...(ensureEngine ? { ensureEngine } : {}),
    extractMxl: () => null,
    convert: vi.fn(async () => { throw new Error('convert must not be called when engine fails') }),
    xmlToMidi: vi.fn(async () => { throw new Error('midi must not be called when engine fails') }),
  }
}

describe('import pipeline engine gate', () => {
  it('stops before conversion when engine preflight fails, and exposes engine settings', async () => {
    const modal = modalStub()
    const onOpenEngine = vi.fn()
    const onApproved = vi.fn()
    const ensure = vi.fn(async () => { throw new Error('all sources failed') })
    const conv = converter(ensure)

    const result = await runImportPipeline(
      xmlFile(), modal, conv, onApproved, undefined, onOpenEngine,
    )

    expect(result.outcome).toBe('fatal')
    expect(ensure).toHaveBeenCalledTimes(1)
    expect(conv.convert).not.toHaveBeenCalled()
    expect(conv.xmlToMidi).not.toHaveBeenCalled()
    expect(onApproved).not.toHaveBeenCalled()
    expect(modal.finishes.at(-1)?.mode).toBe('fatal')
    expect(onOpenEngine).not.toHaveBeenCalled()
  })

  it('reports source progress to the modal during preflight', async () => {
    const modal = modalStub()
    const ensure = vi.fn(async (onDetail: (s: string) => void) => {
      onDetail('trying jsdelivr')
    })
    await runImportPipeline(xmlFile(), modal, converter(ensure), vi.fn())
    expect(modal.setStage).toHaveBeenCalledWith(1, 'run', 'trying jsdelivr')
  })
})
