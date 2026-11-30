/** Contrato HTTP de app/schemas/analysis.py. */
export type PitchFrameResponse = {
  time_seconds: number
  confidence: number
} & ({ voiced: true; frequency_hz: number } | { voiced: false; frequency_hz: null })

interface NoteEventResponse {
  start_seconds: number
  end_seconds: number
  duration_seconds: number
  frequency_hz: number
  midi: number
  name: string
  octave: number
  cents: number
  confidence: number
  pitch_curve_hz: number[] | null
}

export interface AnalysisResponse {
  analysis_id: string | null
  audio: {
    sample_rate_hz: number
    duration_seconds: number
    channels: number
  }
  pitch_frames: PitchFrameResponse[]
  notes: NoteEventResponse[]
  algorithm: {
    name: string
    version: string
    parameters: Record<string, number | string | boolean | null>
  }
  warnings: string[]
}

export interface PitchAnalysisConfig {
  fmin_hz: number
  fmax_hz: number
  fmax_options_hz: number[]
  max_audio_bytes: number
  max_duration_seconds: number
}

export interface PitchParameters {
  fminHz: number
  fmaxHz: number
}

export type PitchFrame = {
  timeSeconds: number
  confidence: number
} & ({ voiced: true; frequencyHz: number } | { voiced: false; frequencyHz: null })

export interface NoteEvent {
  startSeconds: number
  endSeconds: number
  durationSeconds: number
  frequencyHz: number
  midi: number
  name: string
  octave: number
  cents: number
  confidence: number
  pitchCurveHz: number[] | null
}

export interface PitchAnalysis {
  durationSeconds: number
  frames: PitchFrame[]
  notes: NoteEvent[]
  algorithm: AnalysisResponse['algorithm']
  warnings: string[]
}
