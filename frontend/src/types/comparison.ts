/** Contratos HTTP da comparação (espelho de app/schemas/comparison.py). */

export type NoteVerdict =
  'correct' | 'sharp' | 'flat' | 'octave' | 'wrong_note' | 'missed' | 'extra'

export interface ComparisonNote {
  id: string
  midi: number
  name: string
  octave: number
  frequency_hz: number
  start_seconds: number
  end_seconds: number
  duration_seconds: number
  cents: number
  confidence: number
}

export interface ComparisonPitchSample {
  time_seconds: number
  frequency_hz: number | null
  confidence: number
}

export interface ComparisonAssessment {
  verdict: NoteVerdict
  reference_note_id: string | null
  user_note_id: string | null
  reference_start_seconds: number | null
  reference_end_seconds: number | null
  reference_midi: number | null
  user_start_seconds: number | null
  user_end_seconds: number | null
  user_midi: number | null
  cents_offset: number | null
  timing_offset_seconds: number | null
  duration_ratio: number | null
  pitch_score: number
  timing_score: number
  duration_score: number
  score: number
}

export interface ComparisonSummary {
  total_reference_notes: number
  evaluated_reference_notes: number
  correct: number
  sharp: number
  flat: number
  octave: number
  wrong_note: number
  missed: number
  extra: number
  overall_score: number
  pitch_accuracy: number
  timing_accuracy: number
  duration_accuracy: number
  mean_absolute_cents: number | null
  alignment_offset_seconds: number
  alignment_confidence: number
}

export interface ComparisonConfig {
  match_window_seconds: number
  onset_tolerance_seconds: number
  duration_tolerance_ratio: number
  pitch_tolerance_cents: number
  wrong_note_cents: number
  octave_tolerance_cents: number
}

export interface ComparisonAlgorithm {
  name: string
  version: string
  parameters: Record<string, unknown>
}

export interface ComparisonResult {
  alignment_offset_seconds: number
  alignment_confidence: number
  reference_notes: ComparisonNote[]
  user_notes: ComparisonNote[]
  assessments: ComparisonAssessment[]
  summary: ComparisonSummary
  config: ComparisonConfig
  algorithm: ComparisonAlgorithm | null
  warnings: string[]
  /** F0 da execução já na linha do tempo da referência; nulo = lacuna. */
  user_pitch_trajectory: ComparisonPitchSample[]
}

export interface ComparisonRequestOptions {
  voice?: number
  startSeconds?: number
}
