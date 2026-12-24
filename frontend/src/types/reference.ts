/** Contratos HTTP da biblioteca de referências (espelho de app/schemas/reference.py). */

export type DataSource = 'midi_import' | 'audio_extraction' | 'manual' | 'external'

export type ProcessingStatus =
  'pending' | 'processing' | 'cancelling' | 'cancelled' | 'completed' | 'failed' | 'needs_review'

export type ProcessingStage =
  | 'decoding'
  | 'preparing'
  | 'yin'
  | 'observations'
  | 'viterbi'
  | 'segmenting'
  | 'persisting'
  | 'finalizing'

export type ValidationState = 'unvalidated' | 'needs_review' | 'reviewed'

export interface ReferenceAudio {
  original_name: string
  format: string
  size_bytes: number
  duration_seconds: number
  sample_rate_hz: number
  channels: number
  checksum_sha256: string
}

export interface ReferenceNote {
  id: string
  midi: number
  name: string
  octave: number
  frequency_hz: number
  start_seconds: number
  end_seconds: number
  duration_seconds: number
  confidence: number
  source: DataSource
  voice: number
}

export interface ReferenceNoteSequence {
  notes: ReferenceNote[]
  duration_seconds: number
  source: DataSource
  extraction_method: string | null
  validation_state: ValidationState
  created_at: string
}

export interface ReferenceTrackSummary {
  id: string
  title: string
  artist: string | null
  duration_seconds: number
  bpm: number | null
  key_signature: string | null
  time_signature: string | null
  processing_status: ProcessingStatus
  data_source: DataSource
  schema_version: number
  created_at: string
  updated_at: string
  audio: ReferenceAudio
}

export interface ReferenceTrackDetail extends ReferenceTrackSummary {
  note_sequence: ReferenceNoteSequence | null
}

/** Progresso real do job ativo; quadros só existem quando o algoritmo os conhece. */
export interface ReferenceProgress {
  stage: ProcessingStage
  completed_frames: number | null
  total_frames: number | null
  started_at: string
  updated_at: string
  cancel_requested: boolean
}

/** Resposta de GET/POST de status da referência. */
export interface ReferenceStatus {
  processing_status: ProcessingStatus
  data_source: DataSource
  updated_at: string
  progress: ReferenceProgress | null
}

/** Uma amostra do contorno de F0; `frequency_hz` nulo é uma lacuna. */
export interface ReferencePitchSample {
  time_seconds: number
  frequency_hz: number | null
  confidence: number
}

/** Trajetória vocal contínua associada ao áudio da referência. */
export interface ReferencePitchTrajectory {
  samples: ReferencePitchSample[]
  duration_seconds: number
  voiced_sample_count: number
  source: DataSource
  extraction_method: string | null
  created_at: string
}

export interface ReferenceTrackList {
  items: ReferenceTrackSummary[]
  total: number
}

export interface ReferenceMetadataPatch {
  title?: string
  artist?: string | null
  bpm?: number | null
  key_signature?: string | null
  time_signature?: string | null
}

export interface ReferenceNotePatch {
  midi?: number
  start_seconds?: number
  end_seconds?: number
  confidence?: number
  voice?: number
}

export interface ReferenceImportInput {
  audio: File
  title: string
  artist?: string
  bpm?: number | null
  keySignature?: string
  timeSignature?: string
}
