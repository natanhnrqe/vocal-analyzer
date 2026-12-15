/** Contratos HTTP das execuções vocais persistidas (Marco 2.10). */

export type VocalTakeState = 'tracking' | 'quiet' | 'uncertain'

export interface VocalTakeObservation {
  type: 'observation'
  time_seconds: number
  raw_hz: number | null
  smoothed_hz: number | null
  confidence: number
  voiced: boolean
  state: VocalTakeState
}

export interface VocalTakeGap {
  type: 'gap'
  start_seconds: number
  end_seconds: number
}

export type VocalTakeEvent = VocalTakeObservation | VocalTakeGap

export interface VocalTakePass {
  events: VocalTakeEvent[]
}

export interface VocalTakeSummary {
  id: string
  reference_id: string
  name: string
  created_at: string
  duration_seconds: number
  pass_count: number
  sample_count: number
  voiced_sample_count: number
  gap_count: number
  schema_version: number
  practice_start_seconds: number | null
  practice_end_seconds: number | null
}

export interface VocalTakeDetail extends VocalTakeSummary {
  passes: VocalTakePass[]
}

export interface VocalTakeList {
  items: VocalTakeSummary[]
  total: number
}

export interface VocalTakeCreate {
  name?: string | null
  client_token?: string | null
  schema_version?: number
  practice_start_seconds?: number | null
  practice_end_seconds?: number | null
  passes: VocalTakePass[]
}
