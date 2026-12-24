/** Estados, progresso e ordenação de respostas do processamento de referências. */

import type {
  ProcessingStage,
  ProcessingStatus,
  ReferenceProgress,
  ReferenceStatus,
} from '../../types/reference'

/** Fases visíveis na interface; `pending` do backend é o estado ocioso. */
export type ReferenceProcessingPhase =
  | 'idle'
  | 'uploading'
  | 'queued'
  | 'processing'
  | 'cancelling'
  | 'cancelled'
  | 'completed'
  | 'failed'
  | 'needs_review'

const STAGE_LABELS: Record<ProcessingStage, string> = {
  decoding: 'Decodificando o áudio',
  preparing: 'Preparando a voz',
  yin: 'Analisando o pitch',
  observations: 'Calculando observações',
  viterbi: 'Decodificando a trajetória',
  segmenting: 'Segmentando as notas',
  persisting: 'Salvando o resultado',
  finalizing: 'Concluindo',
}

export function phaseFromStatus(status: ProcessingStatus): ReferenceProcessingPhase {
  return status === 'pending' ? 'idle' : status
}

export function isProcessingActive(status: ProcessingStatus): boolean {
  return status === 'processing' || status === 'cancelling'
}

export function isTerminalStatus(status: ProcessingStatus): boolean {
  return (
    status === 'completed' ||
    status === 'failed' ||
    status === 'needs_review' ||
    status === 'cancelled'
  )
}

export function progressStageLabel(stage: ProcessingStage): string {
  return STAGE_LABELS[stage]
}

/** Descrição objetiva da etapa; quadros só aparecem quando existem de fato. */
export function progressDescription(progress: ReferenceProgress | null | undefined): string {
  if (!progress) return ''
  const label = progressStageLabel(progress.stage)
  const { completed_frames: completed, total_frames: total } = progress
  if (
    completed === null ||
    total === null ||
    !Number.isFinite(completed) ||
    !Number.isFinite(total) ||
    total <= 0
  ) {
    return label
  }
  const safeCompleted = Math.min(Math.max(0, Math.round(completed)), Math.round(total))
  return `${label} · ${safeCompleted} de ${Math.round(total)} quadros`
}

/** Fração real da etapa atual, ou `null` quando o total não é conhecido. */
export function progressFrameRatio(progress: ReferenceProgress | null | undefined): number | null {
  if (!progress) return null
  const { completed_frames: completed, total_frames: total } = progress
  if (
    completed === null ||
    total === null ||
    !Number.isFinite(completed) ||
    !Number.isFinite(total) ||
    total <= 0
  ) {
    return null
  }
  return Math.min(1, Math.max(0, completed / total))
}

export function elapsedSecondsSince(startedAt: string | null | undefined, nowMs: number): number {
  if (!startedAt) return 0
  const start = new Date(startedAt).getTime()
  if (!Number.isFinite(start) || nowMs <= start) return 0
  return Math.floor((nowMs - start) / 1000)
}

export function formatElapsedSeconds(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  if (total < 60) return `${total} s`
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return `${minutes} min ${String(rest).padStart(2, '0')} s`
}

export interface StatusViewState {
  processingStatus: ProcessingStatus
  progress: ReferenceProgress | null
  updatedAt: string | null
  sequence: number
}

export function initialStatusView(status: ProcessingStatus, updatedAt: string): StatusViewState {
  return { processingStatus: status, progress: null, updatedAt, sequence: 0 }
}

/**
 * Aplica uma resposta de status somente se ela for mais nova que a última
 * aceita. Respostas antigas (inclusive de outro carregamento/cancelamento)
 * são descartadas sem alterar o estado visível.
 */
export function applyStatusResponse(
  state: StatusViewState,
  requestSequence: number,
  response: ReferenceStatus,
): StatusViewState {
  if (requestSequence <= state.sequence) return state
  return {
    processingStatus: response.processing_status,
    progress: response.progress,
    updatedAt: response.updated_at,
    sequence: requestSequence,
  }
}

/** Emissor monotônico de tokens para descartar respostas fora de ordem. */
export class ResponseOrder {
  private issued = 0
  private applied = 0

  issue(): number {
    this.issued += 1
    return this.issued
  }

  accept(token: number): boolean {
    if (token <= this.applied) return false
    this.applied = token
    return true
  }

  get latestApplied(): number {
    return this.applied
  }
}
