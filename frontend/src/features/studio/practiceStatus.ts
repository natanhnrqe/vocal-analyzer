import type { PracticeFeedbackAvailability } from './practiceNavigation.ts'

export type PracticeStatusPhase = 'ready' | 'loading' | 'playing' | 'paused' | 'ended'
export type PracticeStatusTone = 'neutral' | 'active' | 'accent' | 'warning'

export interface PracticeStatusInput {
  configured: boolean
  active: boolean
  phase: PracticeStatusPhase
  microphone: 'off' | 'opening' | 'ready' | 'muted' | 'failed'
  microphoneActive: boolean
  draining: boolean
  reviewing: boolean
  /** A execução em revisão veio de uma prática de trecho. */
  practiced: boolean
  hasTake: boolean
  passCount: number
  feedback: PracticeFeedbackAvailability
}

export interface PracticeStatusChip {
  id: string
  label: string
  tone: PracticeStatusTone
}

/**
 * Estados visíveis da sessão. A ordem vai do modo atual para captura,
 * passagens e suficiência do diagnóstico.
 */
export function practiceStatusChips(input: PracticeStatusInput): PracticeStatusChip[] {
  const chips: PracticeStatusChip[] = []
  if (input.active) {
    chips.push({
      id: 'mode',
      label:
        input.phase === 'playing'
          ? 'Praticando · referência tocando'
          : input.phase === 'loading'
            ? 'Preparando a prática'
            : 'Prática pausada',
      tone: input.phase === 'playing' ? 'active' : 'accent',
    })
  } else if (input.reviewing) {
    chips.push({
      id: 'mode',
      label: input.practiced ? 'Prática encerrada · execução em revisão' : 'Execução em revisão',
      tone: 'accent',
    })
  } else if (input.configured) {
    chips.push({ id: 'mode', label: 'Prática configurada', tone: 'accent' })
  } else if (input.phase === 'playing') {
    chips.push({ id: 'mode', label: 'Referência tocando', tone: 'neutral' })
  } else {
    chips.push({ id: 'mode', label: 'Visualizando referência', tone: 'neutral' })
  }

  if (input.microphone === 'opening') {
    chips.push({ id: 'capture', label: 'Ativando microfone', tone: 'accent' })
  } else if (input.microphone === 'muted') {
    chips.push({ id: 'capture', label: 'Microfone sem sinal', tone: 'warning' })
  } else if (input.microphoneActive) {
    chips.push({ id: 'capture', label: 'Microfone ativo · captura em tempo real', tone: 'active' })
  } else if (input.hasTake && !input.draining) {
    chips.push({ id: 'capture', label: 'Microfone liberado', tone: 'neutral' })
  }

  if (input.draining) {
    chips.push({ id: 'drain', label: 'Finalizando a passagem', tone: 'accent' })
  }
  if (input.passCount > 0) {
    chips.push({
      id: 'passes',
      label:
        input.passCount === 1
          ? input.active
            ? '1 passagem capturada'
            : 'Passagem concluída'
          : `${input.passCount} passagens ${input.active ? 'capturadas' : 'concluídas'}`,
      tone: 'neutral',
    })
  }

  if (input.feedback === 'available') {
    chips.push({ id: 'feedback', label: 'Diagnóstico disponível', tone: 'active' })
  } else if (input.feedback === 'limited') {
    chips.push({
      id: 'feedback',
      label: 'Dados insuficientes para diagnóstico',
      tone: 'warning',
    })
  }

  return chips
}
