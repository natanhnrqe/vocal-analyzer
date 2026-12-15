import assert from 'node:assert/strict'
import { test } from 'node:test'
import { practiceStatusChips } from '../src/features/studio/practiceStatus.ts'

const base = {
  configured: false,
  active: false,
  phase: 'ready',
  microphone: 'off',
  microphoneActive: false,
  draining: false,
  reviewing: false,
  practiced: false,
  hasTake: false,
  passCount: 0,
  feedback: 'none',
}

function labels(overrides = {}) {
  return practiceStatusChips({ ...base, ...overrides }).map((chip) => chip.label)
}

test('shows the difference between viewing, configured and practicing states', () => {
  assert.deepEqual(labels(), ['Visualizando referência'])
  assert.deepEqual(labels({ configured: true }), ['Prática configurada'])
  assert.deepEqual(labels({ configured: true, active: true, phase: 'playing' }), [
    'Praticando · referência tocando',
  ])
  assert.deepEqual(labels({ configured: true, active: true, phase: 'paused' }), ['Prática pausada'])
  assert.deepEqual(
    labels({
      reviewing: true,
      practiced: true,
      hasTake: true,
      phase: 'paused',
      feedback: 'available',
    }),
    ['Prática encerrada · execução em revisão', 'Microfone liberado', 'Diagnóstico disponível'],
  )
  assert.deepEqual(labels({ reviewing: true, hasTake: true, phase: 'paused' }), [
    'Execução em revisão',
    'Microfone liberado',
  ])
})

test('identifies capture, pass completion and insufficient diagnosis', () => {
  assert.deepEqual(
    labels({
      configured: true,
      active: true,
      phase: 'playing',
      microphone: 'ready',
      microphoneActive: true,
      passCount: 1,
      feedback: 'limited',
    }),
    [
      'Praticando · referência tocando',
      'Microfone ativo · captura em tempo real',
      '1 passagem capturada',
      'Dados insuficientes para diagnóstico',
    ],
  )
  assert.deepEqual(
    labels({
      reviewing: true,
      practiced: true,
      phase: 'paused',
      hasTake: true,
      passCount: 2,
      feedback: 'available',
    }),
    [
      'Prática encerrada · execução em revisão',
      'Microfone liberado',
      '2 passagens concluídas',
      'Diagnóstico disponível',
    ],
  )
})

test('shows device states without turning them into a score', () => {
  assert.deepEqual(labels({ microphone: 'opening' }), [
    'Visualizando referência',
    'Ativando microfone',
  ])
  assert.deepEqual(labels({ microphone: 'muted', phase: 'playing' }), [
    'Referência tocando',
    'Microfone sem sinal',
  ])
  assert.deepEqual(labels({ configured: true, active: true, phase: 'playing', draining: true }), [
    'Praticando · referência tocando',
    'Finalizando a passagem',
  ])
})
