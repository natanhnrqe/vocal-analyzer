import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applyStatusResponse,
  elapsedSecondsSince,
  formatElapsedSeconds,
  initialStatusView,
  isProcessingActive,
  isTerminalStatus,
  phaseFromStatus,
  progressDescription,
  progressFrameRatio,
  ResponseOrder,
} from '../src/features/library/processingState.ts'

function progress(overrides = {}) {
  return {
    stage: 'yin',
    completed_frames: 256,
    total_frames: 1024,
    started_at: '2026-12-23T12:00:00Z',
    updated_at: '2026-12-23T12:00:01Z',
    cancel_requested: false,
    ...overrides,
  }
}

function status(processing_status, progressValue = null, updated_at = '2026-12-23T12:00:01Z') {
  return { processing_status, data_source: 'audio_extraction', updated_at, progress: progressValue }
}

test('mapeia estados persistidos para fases visíveis sem criar fila artificial', () => {
  assert.equal(phaseFromStatus('pending'), 'idle')
  assert.equal(phaseFromStatus('processing'), 'processing')
  assert.equal(phaseFromStatus('cancelling'), 'cancelling')
  assert.equal(phaseFromStatus('cancelled'), 'cancelled')
  assert.equal(phaseFromStatus('completed'), 'completed')
  assert.equal(phaseFromStatus('failed'), 'failed')
  assert.equal(phaseFromStatus('needs_review'), 'needs_review')
})

test('identifica estados ativos e terminais', () => {
  assert.equal(isProcessingActive('processing'), true)
  assert.equal(isProcessingActive('cancelling'), true)
  assert.equal(isProcessingActive('pending'), false)
  assert.equal(isProcessingActive('cancelled'), false)
  assert.equal(isTerminalStatus('completed'), true)
  assert.equal(isTerminalStatus('failed'), true)
  assert.equal(isTerminalStatus('needs_review'), true)
  assert.equal(isTerminalStatus('cancelled'), true)
  assert.equal(isTerminalStatus('processing'), false)
})

test('descreve etapa e quadros reais sem inventar percentual', () => {
  assert.equal(progressDescription(null), '')
  assert.equal(progressDescription(progress()), 'Analisando o pitch · 256 de 1024 quadros')
  assert.equal(
    progressDescription(
      progress({ stage: 'segmenting', completed_frames: null, total_frames: null }),
    ),
    'Segmentando as notas',
  )
  assert.equal(progressDescription(progress({ total_frames: 0 })), 'Analisando o pitch')
  assert.equal(progressFrameRatio(progress()), 0.25)
  assert.equal(progressFrameRatio(progress({ completed_frames: 2048 })), 1)
  assert.equal(progressFrameRatio(progress({ total_frames: null })), null)
})

test('formata tempo decorrido em segundos e minutos', () => {
  assert.equal(formatElapsedSeconds(-2), '0 s')
  assert.equal(formatElapsedSeconds(45), '45 s')
  assert.equal(formatElapsedSeconds(65), '1 min 05 s')
  assert.equal(formatElapsedSeconds(3600), '60 min 00 s')
  const start = '2026-12-23T12:00:00Z'
  const startMs = new Date(start).getTime()
  assert.equal(elapsedSecondsSince(start, startMs + 2450), 2)
  assert.equal(elapsedSecondsSince(start, startMs - 10), 0)
  assert.equal(elapsedSecondsSince('inválido', startMs), 0)
})

test('descarta respostas antigas e aceita somente o estado mais novo', () => {
  const initial = initialStatusView('pending', '2026-12-23T11:59:00Z')
  const first = applyStatusResponse(initial, 1, status('processing', progress()))
  assert.equal(first.processingStatus, 'processing')
  assert.equal(first.sequence, 1)

  const stale = applyStatusResponse(first, 1, status('failed'))
  assert.equal(stale, first)

  const newer = applyStatusResponse(
    first,
    2,
    status('cancelling', progress({ cancel_requested: true })),
  )
  assert.equal(newer.processingStatus, 'cancelling')
  assert.equal(newer.progress?.cancel_requested, true)
  assert.equal(newer.sequence, 2)
})

test('emissor de respostas ignora conclusões fora de ordem', () => {
  const order = new ResponseOrder()
  const first = order.issue()
  const second = order.issue()
  assert.equal(order.accept(second), true)
  assert.equal(order.accept(first), false)
  assert.equal(order.accept(second), false)
  assert.equal(order.latestApplied, 2)
  const third = order.issue()
  assert.equal(order.accept(third), true)
})
