export type MeasureDecision = 'pass' | 'review' | 'fail'
export type IssueSeverity = 'error' | 'review' | 'info'
export type MeasureStatus = 'ok' | 'allowed' | 'review' | 'error'

export interface MeasureIssue {
  code: string
  severity: IssueSeverity
  message: string
  partIndex?: number
  partId?: string
  partName?: string
  measureIndex?: number
  measureNumber?: string
  voice?: string
  staff?: string
  track?: string
  expected?: string
  actual?: string
  delta?: string
  expectedValue?: number
  actualValue?: number
  deltaValue?: number
}

export interface VoiceTrackSummary {
  key: string
  voice: string
  staff: string
  minOnset: number | null
  maxEnd: number | null
  wholeRest: boolean
}

export interface MeasureSummary {
  partIndex: number
  partId: string
  partName: string
  measureIndex: number
  measureNumber: string
  implicit: boolean
  isFirst: boolean
  isLast: boolean
  status: MeasureStatus
  expected: string
  actual: string
  rawActual: string
  delta: string
  expectedValue: number | null
  actualValue: number | null
  noteCount: number
  forwardCount: number
  backupCount: number
  wholeRest: boolean
  midMeter: boolean
  voiceTracks: VoiceTrackSummary[]
  issues: MeasureIssue[]
}

export interface MeasureCheckResult {
  version: string
  decision: MeasureDecision
  passed: boolean
  hasErrors: boolean
  needsReview: boolean
  measureCount: number
  partCount: number
  statusCounts: Record<MeasureStatus, number>
  counts: { errors: number; review: number; info: number; issues: number }
  issues: MeasureIssue[]
  measures: MeasureSummary[]
  durationMs: number
  options: Record<string, unknown>
}

export function validateMusicXml(xml: string, options?: Record<string, unknown>): MeasureCheckResult
export function parseTimeSignature(timeEl: Element): unknown
export function formatFraction(value: unknown): string

declare const MeasureCheck: {
  version: string
  validateMusicXml: typeof validateMusicXml
  parseTimeSignature: typeof parseTimeSignature
  formatFraction: typeof formatFraction
}
export default MeasureCheck
