import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { createStreamingPitch } from '../src/audio/live/streamingPitch.ts'

const RATE = 48000
const origin = 123456
const sessionId = 11

const recordingPath = fileURLToPath(
  new URL(
    '../../backend/evaluation/recordings/singing/singing_notes_2026-12-01.wav',
    import.meta.url,
  ),
)
const annotationPath = fileURLToPath(
  new URL('../../backend/research/pitch_benchmark/data/singing_annotations.json', import.meta.url),
)
const available = existsSync(recordingPath) && existsSync(annotationPath)

function block(first, samples, id = sessionId) {
  return { sessionId: id, origin, firstSample: origin + first, samples }
}

function replay(input, sourceRate = RATE) {
  const stream = createStreamingPitch(sessionId, sourceRate, 1200, { diagnostics: true })
  const events = []
  const blockSize = Math.round(sourceRate * 0.01)
  for (let start = 0; start < input.length; start += blockSize) {
    const end = Math.min(input.length, start + blockSize)
    events.push(...stream.push(block(start, input.subarray(start, end))))
  }
  return events.filter((event) => event.type === 'observation')
}

function cents(hz, target) {
  return 1200 * Math.log2(hz / target)
}

function median(values) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/**
 * Canto contínuo: as notas se sucedem sem silêncio, a fase é integrada (sem
 * clique) e cada ataque tem uma rampa curta de amplitude, como na voz. O
 * vibrato é opcional. Isso reproduz o cenário que a gravação real não cobre:
 * transições entre notas enquanto ainda há energia.
 */
function legato(notes, { noteSeconds = 0.4, vibratoCents = 0, vibratoHz = 5.5, gain = 0.08 } = {}) {
  const total = Math.round(noteSeconds * notes.length * RATE)
  const out = new Float32Array(total)
  let phase = 0
  for (let i = 0; i < total; i++) {
    const t = i / RATE
    const index = Math.min(notes.length - 1, Math.floor(t / noteSeconds))
    const local = t - index * noteSeconds
    const hz =
      notes[index] * 2 ** ((vibratoCents * Math.sin(2 * Math.PI * vibratoHz * local)) / 1200)
    phase += (2 * Math.PI * hz) / RATE
    const attack = local < 0.02 ? local / 0.02 : 1
    out[i] = gain * attack * Math.sin(phase)
  }
  return out
}

function stateRatio(events, state) {
  return events.filter((event) => event.state === state).length / events.length
}

test('keeps tracking a continuous legato phrase with no quiet gaps', () => {
  const notes = [130.8128, 146.8324, 164.8138, 174.6141, 164.8138, 146.8324, 130.8128]
  const events = replay(legato(notes))
  assert.ok(events.length > 100)
  assert.ok(stateRatio(events, 'tracking') >= 0.95, `tracking=${stateRatio(events, 'tracking')}`)
  assert.equal(stateRatio(events, 'quiet'), 0)
  assert.ok(stateRatio(events, 'uncertain') <= 0.05)
})

test('keeps tracking legato through vibrato and large intervals without octave errors', () => {
  const notes = [130.8128, 174.6141, 130.8128, 195.9977, 130.8128, 261.6256, 130.8128]
  for (const options of [{}, { vibratoCents: 50 }, { vibratoCents: 80, vibratoHz: 2 }]) {
    const events = replay(legato(notes, { noteSeconds: 0.45, ...options }))
    assert.ok(stateRatio(events, 'tracking') >= 0.95)
    assert.equal(stateRatio(events, 'quiet'), 0)

    const errors = []
    for (const event of events) {
      if (event.state !== 'tracking') continue
      const t = event.frame.timeSeconds
      const index = Math.min(notes.length - 1, Math.floor(t / 0.45))
      const local = t - index * 0.45
      if (local < 0.14 || local > 0.3) continue
      const error = cents(event.frame.frequencyHz, notes[index])
      errors.push(error)
      assert.ok(
        Math.abs(Math.abs(error) - 1200) > 80,
        `octave error at ${t.toFixed(3)}s: ${event.frame.frequencyHz.toFixed(1)} Hz`,
      )
    }
    assert.ok(errors.length > 20)
    // Sem vibrato a altura é fixa; com vibrato o desvio esperado é a própria
    // amplitude, então a tolerância cresce junto. Em ambos os casos o tracker
    // não pode achatar nem dobrar a oitava.
    const amplitude = options.vibratoCents ?? 0
    if (amplitude === 0) {
      assert.ok(median(errors.map(Math.abs)) < 20, `median error ${median(errors.map(Math.abs))}`)
    } else {
      assert.ok(
        errors.every((error) => Math.abs(error) < amplitude + 30),
        `vibrato fora da faixa: ${Math.max(...errors.map(Math.abs)).toFixed(1)} cents`,
      )
    }
  }
})

function readPcmWav(path) {
  const bytes = readFileSync(path)
  let offset = 12
  let format = null
  let data = null
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4)
    const size = bytes.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      format = {
        encoding: bytes.readUInt16LE(body),
        channels: bytes.readUInt16LE(body + 2),
        rate: bytes.readUInt32LE(body + 4),
        bits: bytes.readUInt16LE(body + 14),
      }
    } else if (id === 'data') {
      data = bytes.subarray(body, Math.min(bytes.length, body + size))
    }
    offset = body + size + (size & 1)
  }
  assert.ok(format && data, 'WAV inválido')
  const frames = Math.floor(data.length / (2 * format.channels))
  const samples = new Float32Array(frames)
  for (let frame = 0; frame < frames; frame += 1) {
    let sum = 0
    for (let channel = 0; channel < format.channels; channel += 1) {
      sum += data.readInt16LE((frame * format.channels + channel) * 2) / 32768
    }
    samples[frame] = sum / format.channels
  }
  return { rate: format.rate, samples }
}

function measureTransitions(events, annotation) {
  const notes = annotation.notes
  const contiguous = { frames: 0, tracking: 0, uncertain: 0, quiet: 0 }
  const gapped = { frames: 0, tracking: 0, uncertain: 0, quiet: 0 }
  for (let index = 0; index + 1 < notes.length; index += 1) {
    const end = notes[index].end
    const start = notes[index + 1].start
    const bucket = start - end <= 0.06 ? contiguous : gapped
    for (const event of events) {
      const t = event.frame.timeSeconds
      if (t < end - 0.06 || t > start + 0.06) continue
      bucket.frames += 1
      bucket[event.state] += 1
    }
  }
  return { contiguous, gapped }
}

test(
  'real recording: contiguous transitions keep tracking and real pauses stay silent',
  { skip: available ? false : 'gravação real ou anotação ausente' },
  () => {
    const audio = readPcmWav(recordingPath)
    const annotation = JSON.parse(readFileSync(annotationPath, 'utf8'))
    const events = replay(audio.samples, audio.rate)
    assert.ok(events.length > 500)

    const { contiguous, gapped } = measureTransitions(events, annotation)
    const tracking = contiguous.tracking / contiguous.frames
    const quiet = contiguous.quiet / contiguous.frames
    // Em transições sem pausa (gap <= 60 ms) o monitor não pode perder a nota.
    assert.ok(tracking >= 0.9, `tracking em transições contíguas: ${tracking.toFixed(3)}`)
    assert.ok(quiet <= 0.01, `silêncio falso em transições contíguas: ${quiet.toFixed(3)}`)

    const gappedTracking = gapped.tracking / gapped.frames
    const gappedQuiet = gapped.quiet / gapped.frames
    // Uma pausa real não pode ser preenchida com pitch inventado.
    assert.ok(gappedTracking <= 0.4, `tracking dentro de pausas: ${gappedTracking.toFixed(3)}`)
    assert.ok(gappedQuiet >= 0.4, `silêncio dentro de pausas: ${gappedQuiet.toFixed(3)}`)

    const noteFrames = events.filter((event) =>
      annotation.notes.some(
        (note) => event.frame.timeSeconds >= note.start && event.frame.timeSeconds <= note.end,
      ),
    )
    const noteTracking = noteFrames.filter((event) => event.state === 'tracking').length
    assert.ok(noteTracking / noteFrames.length >= 0.95, 'notas sustentadas perderam tracking')
  },
)
