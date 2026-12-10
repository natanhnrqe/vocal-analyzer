import assert from 'node:assert/strict'
import { test } from 'node:test'
import { segmentLiveNotes } from '../src/audio/live/noteSegmentation.ts'

const STEP = 0.01

function observation(timeSeconds, frequencyHz, state = 'tracking', confidence = 0.9) {
  return {
    type: 'observation',
    state,
    rawHz: frequencyHz,
    frame: {
      timeSeconds,
      frequencyHz: state === 'tracking' ? frequencyHz : null,
      confidence,
      voiced: state === 'tracking',
    },
  }
}

function hold(startSeconds, endSeconds, frequencyHz, state = 'tracking') {
  const events = []
  const count = Math.max(0, Math.round((endSeconds - startSeconds) / STEP))
  for (let index = 0; index < count; index += 1) {
    events.push(observation(startSeconds + index * STEP, frequencyHz, state))
  }
  return events
}

function sequence(...blocks) {
  return blocks.flatMap(([start, end, frequency]) =>
    hold(start, end, frequency, frequency === null ? 'quiet' : 'tracking'),
  )
}

const close = (actual, expected, tolerance = 1e-6) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`)
}

test('extrai uma nota sustentada estável', () => {
  const notes = segmentLiveNotes(hold(0, 1, 440), 1.2)

  assert.equal(notes.length, 1)
  assert.equal(notes[0].midi, 69)
  assert.equal(notes[0].name, 'A')
  assert.equal(notes[0].octave, 4)
  close(notes[0].startSeconds, 0)
  close(notes[0].endSeconds, 0.99)
  assert.equal(notes[0].provisional, false)
})

test('marca a última nota em andamento como provisória', () => {
  const events = hold(0, 0.5, 440)
  const notes = segmentLiveNotes(events, 0.5)

  assert.equal(notes.length, 1)
  assert.equal(notes[0].provisional, true)
})

test('não marca como provisória uma nota encerrada por silêncio', () => {
  const events = sequence([0, 0.4, 440], [0.4, 0.7, null])
  const notes = segmentLiveNotes(events, 0.7)

  assert.equal(notes.length, 1)
  assert.equal(notes[0].provisional, false)
})

test('mantém vibrato como uma única nota', () => {
  const events = []
  for (let index = 0; index < 100; index += 1) {
    const timeSeconds = index * STEP
    const cents = 50 * Math.sin(2 * Math.PI * 6 * timeSeconds)
    events.push(observation(timeSeconds, 440 * 2 ** (cents / 1200)))
  }

  const notes = segmentLiveNotes(events, 1.2)

  assert.equal(notes.length, 1)
  assert.equal(notes[0].midi, 69)
  assert.ok(Math.abs(notes[0].cents) < 5)
})

test('vibrato lento não vira uma sequência de notas de semitom', () => {
  const events = []
  for (let index = 0; index < 200; index += 1) {
    const timeSeconds = index * STEP
    const cents = 50 * Math.sin(2 * Math.PI * 2 * timeSeconds)
    events.push(observation(timeSeconds, 440 * 2 ** (cents / 1200)))
  }

  const notes = segmentLiveNotes(events, 2.2)

  assert.equal(notes.length, 1)
  assert.equal(notes[0].midi, 69)
  close(notes[0].startSeconds, 0)
  close(notes[0].endSeconds, 1.99)
})

test('notas repetidas com outra nota no meio não se sobrepõem', () => {
  const events = sequence([0, 0.5, 440], [0.5, 0.9, 523.2511306011972], [0.9, 1.3, 440])
  const notes = segmentLiveNotes(events, 1.4)

  assert.deepEqual(
    notes.map((note) => note.midi),
    [69, 72, 69],
  )
  for (let index = 1; index < notes.length; index += 1) {
    assert.ok(
      notes[index].startSeconds >= notes[index - 1].endSeconds,
      `nota ${index} começa antes do fim da anterior`,
    )
  }
})

test('não fragmenta um glissando em notas de semitom', () => {
  const events = []
  for (let index = 0; index < 100; index += 1) {
    const timeSeconds = index * STEP
    const midi = 57 + (69 - 57) * timeSeconds
    events.push(observation(timeSeconds, 440 * 2 ** ((midi - 69) / 12)))
  }

  assert.deepEqual(segmentLiveNotes(events, 1.2), [])
})

test('atravessa uma interrupção curta de detecção', () => {
  const events = [...hold(0, 0.4, 440), ...hold(0.44, 0.8, 440)]
  const notes = segmentLiveNotes(events, 1.0)

  assert.equal(notes.length, 1)
  close(notes[0].startSeconds, 0)
  close(notes[0].endSeconds, 0.79)
})

test('silêncio longo separa notas repetidas', () => {
  const events = sequence([0, 0.3, 440], [0.3, 0.6, null], [0.6, 0.9, 440])
  const notes = segmentLiveNotes(events, 1.2)

  assert.equal(notes.length, 2)
  assert.deepEqual(
    notes.map((note) => note.midi),
    [69, 69],
  )
  assert.ok(notes[0].endSeconds < 0.3)
  assert.ok(notes[1].startSeconds >= 0.6)
})

test('lacuna de captura nunca é atravessada', () => {
  const events = [
    ...hold(0, 0.3, 440),
    { type: 'gap', startSeconds: 0.3, endSeconds: 0.6 },
    ...hold(0.6, 0.9, 440),
  ]
  const notes = segmentLiveNotes(events, 1.2)

  assert.equal(notes.length, 2)
  assert.ok(notes[0].endSeconds < 0.3)
  assert.ok(notes[1].startSeconds >= 0.6)
})

test('pitch incerto é tratado como ausência de pitch', () => {
  const events = [...hold(0, 0.2, 440, 'uncertain'), ...hold(0.2, 0.8, 440)]
  const notes = segmentLiveNotes(events, 1.2)

  assert.equal(notes.length, 1)
  assert.ok(notes[0].startSeconds >= 0.2)
})

test('nota curta entre duas notas longas não é engolida', () => {
  const events = sequence([0, 0.5, 440], [0.5, 0.7, 523.2511306011972], [0.7, 1.2, 440])

  const notes = segmentLiveNotes(events, 1.3)

  assert.deepEqual(
    notes.map((note) => note.midi),
    [69, 72, 69],
  )
  close(notes[1].startSeconds, 0.5)
  close(notes[1].endSeconds, 0.69)
})

test('nota curta antes de uma longa mantém as duas', () => {
  const events = sequence([0, 0.2, 440], [0.3, 1.3, 493.8833012561241])

  const notes = segmentLiveNotes(events, 1.5)

  assert.deepEqual(
    notes.map((note) => note.midi),
    [69, 71],
  )
  close(notes[0].endSeconds, 0.19)
})

test('semitons adjacentes continuam sendo notas separadas', () => {
  const events = [...hold(0, 0.5, 440), ...hold(0.5, 1, 466.1637615180899)]
  const notes = segmentLiveNotes(events, 1.2)

  assert.equal(notes.length, 2)
  assert.deepEqual(
    notes.map((note) => note.midi),
    [69, 70],
  )
})

test('notas curtas demais são descartadas', () => {
  const events = [...hold(0, 0.03, 440), ...hold(0.06, 0.09, 660), ...hold(0.12, 0.15, 880)]
  assert.deepEqual(segmentLiveNotes(events, 1.0), [])
})

test('uma troca de pitch encerra a nota anterior e abre a próxima', () => {
  const events = [...hold(0, 0.5, 220), ...hold(0.5, 1, 440)]
  const notes = segmentLiveNotes(events, 1.0)

  assert.equal(notes.length, 2)
  assert.deepEqual(
    notes.map((note) => note.midi),
    [57, 69],
  )
  assert.equal(notes[0].provisional, false)
  assert.equal(notes[1].provisional, true)
})
