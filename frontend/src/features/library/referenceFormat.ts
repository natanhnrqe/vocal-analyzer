/** Formatação e validação puras da biblioteca de referências. */

import type { StatusTone } from '../../components/StatusBadge'
import type {
  DataSource,
  ProcessingStatus,
  ReferenceNoteSequence,
  ReferenceTrackDetail,
  ReferenceTrackSummary,
  ValidationState,
} from '../../types/reference'

export interface ParsedInput {
  value: number | null
  error: string | null
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '—'
  if (!Number.isFinite(seconds) || seconds <= 0) return '—'

  const total = Math.round(seconds)
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return `${minutes}:${String(rest).padStart(2, '0')}`
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function formatBpm(bpm: number | null): string {
  if (bpm === null || !Number.isFinite(bpm)) return '—'
  return `${bpm.toLocaleString('pt-BR', { maximumFractionDigits: 2 })} BPM`
}

export function formatDateTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('pt-BR')
}

export function statusLabel(status: ProcessingStatus): string {
  switch (status) {
    case 'pending':
      return 'Pendente'
    case 'processing':
      return 'Processando'
    case 'cancelling':
      return 'Cancelando'
    case 'cancelled':
      return 'Cancelada'
    case 'completed':
      return 'Concluída'
    case 'failed':
      return 'Falhou'
    case 'needs_review':
      return 'Revisão necessária'
  }
}

export function statusTone(status: ProcessingStatus): StatusTone {
  if (status === 'completed') return 'positive'
  if (status === 'failed') return 'negative'
  return 'neutral'
}

export function sourceLabel(source: DataSource): string {
  switch (source) {
    case 'manual':
      return 'Manual'
    case 'midi_import':
      return 'MIDI importado'
    case 'audio_extraction':
      return 'Extração de áudio'
    case 'external':
      return 'Fonte externa'
  }
}

export function validationLabel(state: ValidationState): string {
  switch (state) {
    case 'unvalidated':
      return 'Não validada'
    case 'needs_review':
      return 'Revisão necessária'
    case 'reviewed':
      return 'Revisada'
  }
}

export function noteSequenceSummary(sequence: ReferenceNoteSequence | null): string {
  if (!sequence) return 'Ainda não definida'
  const count = sequence.notes.length
  if (count === 0) return 'Vazia'
  return `${count} ${count === 1 ? 'nota' : 'notas'}`
}

export function validateTitle(title: string): string | null {
  const trimmed = title.trim()
  if (!trimmed) return 'Informe um título.'
  if (trimmed.length > 200) return 'O título deve ter até 200 caracteres.'
  return null
}

export function parseBpmInput(text: string): ParsedInput {
  const trimmed = text.trim()
  if (!trimmed) return { value: null, error: null }

  const value = Number(trimmed.replace(',', '.'))
  if (!Number.isFinite(value)) {
    return { value: null, error: 'Informe um BPM numérico.' }
  }
  if (value <= 0 || value > 400) {
    return { value: null, error: 'O BPM deve estar entre 1 e 400.' }
  }
  return { value, error: null }
}

export function titleFromFilename(filename: string): string {
  const base = filename.replace(/\\/g, '/').split('/').pop() ?? ''
  const withoutExtension = base.replace(/\.[^.]+$/, '')
  return withoutExtension.replace(/_+/g, ' ').trim().slice(0, 200)
}

export function formatChannels(channels: number): string {
  return channels === 1 ? 'Mono' : channels === 2 ? 'Estéreo' : `${channels} canais`
}

/** Remove a sequência (campo só do detalhe) para atualizar a listagem. */
export function summaryFromDetail(detail: ReferenceTrackDetail): ReferenceTrackSummary {
  return {
    id: detail.id,
    title: detail.title,
    artist: detail.artist,
    duration_seconds: detail.duration_seconds,
    bpm: detail.bpm,
    key_signature: detail.key_signature,
    time_signature: detail.time_signature,
    processing_status: detail.processing_status,
    data_source: detail.data_source,
    schema_version: detail.schema_version,
    created_at: detail.created_at,
    updated_at: detail.updated_at,
    audio: detail.audio,
  }
}
