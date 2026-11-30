import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  REFERENCE_NOTES,
  centsFromReference,
  midiToFrequency,
  positiveNumber,
  summarizePitch,
} from '../src/features/lab/pitchSummary.ts'
import { toPitchAnalysis } from '../src/services/api/pitchResponse.ts'

test('preserva a ordem, a confiança e o pitch nulo do contrato HTTP', () => {
  const algorithm = { name: 'librosa.pyin', version: '0.11.0', parameters: { fmax_hz: 1200 } }
  const warnings = ['Sem segmentação.']
  const analysis = toPitchAnalysis({
    analysis_id: null,
    audio: { sample_rate_hz: 22050, duration_seconds: 1, channels: 1 },
    pitch_frames: [
      { time_seconds: 0, frequency_hz: 440, confidence: 0.82, voiced: true },
      { time_seconds: 0.1, frequency_hz: null, confidence: 0.1, voiced: false },
    ],
    notes: [
      {
        start_seconds: 0,
        end_seconds: 0.5,
        duration_seconds: 0.5,
        frequency_hz: 440,
        midi: 69,
        name: 'A',
        octave: 4,
        cents: 0,
        confidence: 0.8,
        pitch_curve_hz: [439, 440, 441],
      },
    ],
    algorithm,
    warnings,
  })

  assert.deepEqual(analysis, {
    durationSeconds: 1,
    frames: [
      { timeSeconds: 0, frequencyHz: 440, confidence: 0.82, voiced: true },
      { timeSeconds: 0.1, frequencyHz: null, confidence: 0.1, voiced: false },
    ],
    notes: [
      {
        startSeconds: 0,
        endSeconds: 0.5,
        durationSeconds: 0.5,
        frequencyHz: 440,
        midi: 69,
        name: 'A',
        octave: 4,
        cents: 0,
        confidence: 0.8,
        pitchCurveHz: [439, 440, 441],
      },
    ],
    algorithm,
    warnings,
  })
})

test('converte referências do temperamento igual com A4 de 440 Hz', () => {
  const expected = { E2: 82.41, A2: 110, A3: 220, D4: 293.66, A4: 440, E5: 659.26, A5: 880 }
  for (const [note, midi] of Object.entries(REFERENCE_NOTES)) {
    assert.equal(Number(midiToFrequency(midi).toFixed(2)), expected[note])
  }
  assert.equal(centsFromReference(440, 220), 1200)
  assert.equal(centsFromReference(220, 440), -1200)
  assert.equal(positiveNumber('293.66'), 293.66)
  for (const invalid of ['', '0', '-5', 'Infinity', 'voz']) {
    assert.equal(positiveNumber(invalid), null)
  }
})

test('calcula mediana e confiança só nos frames vozeados', () => {
  const summary = summarizePitch([
    { timeSeconds: 0, voiced: true, frequencyHz: 450, confidence: 0.75 },
    { timeSeconds: 0.1, voiced: false, frequencyHz: null, confidence: 0.01 },
    { timeSeconds: 0.2, voiced: true, frequencyHz: 430, confidence: 0.25 },
  ])

  assert.equal(summary.frequencyHz, 440)
  assert.deepEqual(summary.note, { name: 'A', octave: 4, midi: 69, cents: 0 })
  assert.equal(summary.voicedCount, 2)
  assert.equal(summary.voicedPercent, 200 / 3)
  assert.equal(summary.meanConfidence, 0.5)
})

test('trata silêncio e ausência de frames sem inventar pitch ou nota', () => {
  const silence = summarizePitch([
    { timeSeconds: 0, voiced: false, frequencyHz: null, confidence: 0 },
  ])
  const empty = summarizePitch([])

  assert.deepEqual(silence, {
    frequencyHz: null,
    note: null,
    voicedCount: 0,
    voicedPercent: 0,
    meanConfidence: null,
  })
  assert.deepEqual(empty, { ...silence, voicedPercent: null })
})
