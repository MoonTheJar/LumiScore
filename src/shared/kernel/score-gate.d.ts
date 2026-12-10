import type { MeasureCheckResult, MeasureIssue } from './measure-core'

export type GateStatus = 'ready' | 'needs-consent' | 'blocked'
export type GateInput = string | Uint8Array | ArrayBuffer | Blob | File

export interface GateOptions {
  autoSafeFixes?: boolean
  assignNoteIds?: boolean
  requireTime?: boolean
  allowPickupReview?: boolean
  expandRepeats?: boolean
  fileName?: string
  fflate?: {
    unzipSync(bytes: Uint8Array): Record<string, Uint8Array>
    strFromU8(bytes: Uint8Array): string
  }
  verovio?: { loadData(xml: string): boolean | Promise<boolean> }
  validateExternal?: (xml: string) =>
    | { ok: boolean; code?: string; message?: string }
    | null
    | Promise<{ ok: boolean; code?: string; message?: string } | null>
}

export interface GateLocation {
  partIndex?: number
  measureIndex?: number
  measureNumber?: string
  noteIndex?: number
  noteId?: string
  voice?: string
  staff?: string
}

export interface GateAction {
  id: string
  issueCode: string
  kind: 'fill-rests' | 'approve-pickup' | 'accept-review' | 'set-note-duration' | 'normalize-grace' | 'remove-dangling-tie' | 'remove-dangling-notation'
  label: string
  description: string
  risk: 'safe' | 'confirm'
  location: GateLocation
  params: {
    missing?: { n: string; d: string }
    expectedFraction?: { n: string; d: string }
    divisions?: number
    scope?: string
  }
}

export interface GateLog {
  level: 'fatal' | 'review' | 'auto' | 'ok'
  code: string
  message: string
  [key: string]: unknown
}

export interface GateReport {
  version: string
  status: GateStatus
  stage: 'structure' | 'validated'
  decision: 'pass' | 'review' | 'fail'
  xml: string
  originalXml?: string
  validation: MeasureCheckResult | null
  actions: GateAction[]
  blockers: Array<{ code: string; message: string; location: GateLocation | null; issue?: MeasureIssue }>
  reviews: MeasureIssue[]
  logs: GateLog[]
  external: unknown
  options?: GateOptions
  durationMs: number
  summary: { measures: number; errors: number; reviews: number; actions: number; autoFixes: number }
  acceptedReviews?: Array<{ issue: MeasureIssue; note: string }>
  appliedAction?: { id: string; kind: string; label: string }
}

export function validate(input: GateInput, options?: GateOptions): Promise<GateReport>
export function applyAction(report: GateReport, actionId: string, options?: GateOptions): Promise<GateReport>
export function acceptReview(
  report: GateReport,
  codeOrPredicate: string | ((issue: MeasureIssue) => boolean),
  note?: string,
): GateReport

export const rules: Array<{ code: string; title: string; source: string; url?: string }>
declare const ScoreGate: {
  version: string
  validate: typeof validate
  applyAction: typeof applyAction
  acceptReview: typeof acceptReview
  rules: typeof rules
  DEFAULT_OPTIONS: Required<Pick<GateOptions, 'autoSafeFixes' | 'assignNoteIds' | 'requireTime' | 'allowPickupReview' | 'expandRepeats'>>
}
export default ScoreGate
