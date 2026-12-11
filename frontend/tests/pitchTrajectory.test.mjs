import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildPitchSegments,
  buildPitchStrokes,
  createPianoRollLayout,
  decimatePitchSegment,
  describePitch,
  frequencyToPitch,
  midiToY,
  pitchAtTime,
  pitchToY,
  rollRange,
  timeToX,
  trajectoryRangePitches,
  visiblePitchSegments,
} from '../src/features/library/pianoRollModel.ts'

const LAYOUT = createPianoRollLayout(600, 240, 0, 10, { minMidi: 48, maxMidi: 72 })

function sample(timeSeconds, frequencyHz, confidence = 0.9) {
  return { timeSeconds, frequencyHz, confidence }
}

test('converte frequência em pitch contínuo pela relação logarítmica', () => {
  assert.equal(frequencyToPitch(440), 69)
  assert.equal(frequencyToPitch(220), 57)
  assert.equal(frequencyToPitch(880), 81)
  assert.ok(Math.abs(frequencyToPitch(400) - 67.3499) < 1e-4)
  assert.ok(Number.isNaN(frequencyToPitch(0)))
  assert.ok(Number.isNaN(frequencyToPitch(Number.NaN)))
})

test('posiciona o pitch contínuo na mesma escala vertical dos blocos', () => {
  assert.equal(pitchToY(60, LAYOUT), midiToY(60, LAYOUT))
  assert.ok(pitchToY(67.35, LAYOUT) < pitchToY(67, LAYOUT))
  assert.ok(pitchToY(67.35, LAYOUT) > pitchToY(68, LAYOUT))
})

test('agrupa a trajetória em trechos e separa lacunas sem inventar pontos', () => {
  const segments = buildPitchSegments([
    sample(0, 440),
    sample(0.1, 438),
    sample(0.2, null, 0),
    sample(0.3, 436),
    sample(0.4, 0),
    sample(0.5, 434),
  ])

  assert.deepEqual(
    segments.map((segment) => segment.map((point) => point.timeSeconds)),
    [[0, 0.1], [0.3], [0.5]],
  )
  assert.equal(segments[0][0].pitch, 69)
  assert.equal(segments[1][0].frequencyHz, 436)
  assert.deepEqual(buildPitchSegments([]), [])
})

test('protege a confiança e descarta amostras fora de ordem', () => {
  const segments = buildPitchSegments([
    sample(0.2, 440, 4),
    sample(0.1, 441, -1),
    sample(0.3, 442, -1),
  ])

  assert.equal(segments.length, 1)
  assert.deepEqual(
    segments[0].map((point) => point.timeSeconds),
    [0.2, 0.3],
  )
  assert.equal(segments[0][0].confidence, 1)
  assert.equal(segments[0][1].confidence, 0)
})

test('recorta a trajetória pela janela visível com folga nas bordas', () => {
  const segments = buildPitchSegments([
    sample(0, 440),
    sample(1, 440),
    sample(2, 440),
    sample(3, 440),
  ])

  const visible = visiblePitchSegments(segments, 0.9, 2.1)

  assert.equal(visible.length, 1)
  assert.deepEqual(
    visible[0].map((point) => point.timeSeconds),
    [0, 1, 2, 3],
  )
  assert.deepEqual(visiblePitchSegments(segments, 5, 6), [])
})

test('desenha trajetória e blocos no mesmo sistema de coordenadas', () => {
  const segments = buildPitchSegments([sample(1, 392), sample(2, 392)])
  const strokes = buildPitchStrokes(segments, LAYOUT)

  assert.equal(strokes.length, 1)
  assert.equal(strokes[0].band, 'strong')
  assert.equal(strokes[0].points[0].x, timeToX(1, LAYOUT))
  assert.equal(strokes[0].points[0].y, pitchToY(frequencyToPitch(392), LAYOUT))
})

test('separa baixa confiança em faixa própria mantendo a continuidade', () => {
  const segments = buildPitchSegments([
    sample(1, 440, 0.9),
    sample(2, 440, 0.9),
    sample(3, 440, 0.3),
    sample(4, 440, 0.3),
  ])
  const strokes = buildPitchStrokes(segments, LAYOUT)

  assert.deepEqual(
    strokes.map((stroke) => stroke.band),
    ['strong', 'weak'],
  )
  assert.equal(strokes[0].points.length, 2)
  assert.equal(strokes[1].points[0].x, strokes[0].points[1].x)
})

test('não conecta trechos separados por lacuna', () => {
  const segments = buildPitchSegments([
    sample(0, 440),
    sample(0.5, 440),
    sample(0.6, null),
    sample(1, 392),
    sample(1.5, 392),
  ])
  const strokes = buildPitchStrokes(segments, LAYOUT)

  assert.equal(strokes.length, 2)
  assert.ok(strokes[0].points.at(-1).x < strokes[1].points[0].x)
})

test('decima preservando extremos e sem criar amostras', () => {
  const points = Array.from({ length: 2000 }, (_, index) => ({
    timeSeconds: index / 200,
    frequencyHz: 440,
    pitch: 69 + Math.sin(index / 7) * 0.4,
    confidence: 0.9,
  }))

  const decimated = decimatePitchSegment(points, 0, 10, 100)
  const mids = decimated.map((point) => point.pitch)

  assert.ok(decimated.length <= 400)
  assert.ok(decimated.length < points.length)
  assert.ok(mids.includes(Math.min(...points.map((point) => point.pitch))))
  assert.ok(mids.includes(Math.max(...points.map((point) => point.pitch))))
  assert.ok(decimated.every((point) => points.includes(point)))
})

test('identifica o pitch vigente no playhead e respeita lacunas', () => {
  const segments = buildPitchSegments([
    sample(0, 440),
    sample(0.1, 440),
    sample(0.2, null, 0),
    sample(0.3, 392),
  ])

  assert.equal(pitchAtTime(segments, 0.05)?.timeSeconds, 0)
  assert.equal(pitchAtTime(segments, 0.15)?.timeSeconds, 0.1)
  assert.equal(pitchAtTime(segments, 0.25), null)
  assert.equal(pitchAtTime(segments, 1), null)
  assert.equal(pitchAtTime([], 0.5), null)
})

test('descreve nota, hertz, cents e confiança da amostra', () => {
  const [segment] = buildPitchSegments([sample(0, 400, 0.62)])
  const reading = describePitch(segment[0])

  assert.equal(reading.label, 'G4')
  assert.ok(Math.round(reading.frequencyHz) === 400)
  assert.ok(Math.abs(reading.cents - 35.0) < 0.1)
  assert.equal(reading.confidence, 0.62)
})

test('faixa vertical considera a trajetória e ignora valores inválidos', () => {
  assert.deepEqual(rollRange([], []), { minMidi: 55, maxMidi: 72 })

  const segments = buildPitchSegments([
    sample(0, 440, 0.9),
    sample(0.1, 1046.5, 0.9),
    sample(0.2, 82.4, 0.05),
  ])

  const range = rollRange([], trajectoryRangePitches(segments))
  assert.ok(range.minMidi <= 67)
  assert.ok(range.maxMidi >= 84)
  assert.ok(range.maxMidi < 100)
})
