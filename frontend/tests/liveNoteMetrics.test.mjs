import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { segmentLiveNotes } from '../src/audio/live/noteSegmentation.ts'
import { createStreamingPitch } from '../src/audio/live/streamingPitch.ts'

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
  assert.ok(format, 'WAV sem chunk fmt')
  assert.ok(data, 'WAV sem chunk data')
  assert.equal(format.encoding, 1, 'a gravação de referência deve ser PCM')
  assert.equal(format.bits, 16, 'a gravação de referência deve ter 16 bits')
  assert.ok([1, 2].includes(format.channels), 'a gravação de referência deve ser mono ou estéreo')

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

function collectEvents(audio) {
  const stream = createStreamingPitch(1, audio.rate, 1200)
  const events = []
  const origin = 1000
  const blockSize = Math.round(audio.rate * 0.01)
  for (let index = 0; index < audio.samples.length; index += blockSize) {
    events.push(
      ...stream.push({
        sessionId: 1,
        origin,
        firstSample: origin + index,
        samples: audio.samples.subarray(index, Math.min(audio.samples.length, index + blockSize)),
      }),
    )
  }
  return { events, durationSeconds: audio.samples.length / audio.rate }
}

function cents(frequencyHz, referenceHz) {
  return 1200 * Math.log2(frequencyHz / referenceHz)
}

function median(values) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function percentile(values, fraction) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))]
}

function overlapSeconds(note, annotation) {
  return Math.max(
    0,
    Math.min(note.endSeconds, annotation.end) - Math.max(note.startSeconds, annotation.start),
  )
}

function measure(notes, annotation) {
  const toleranceCents = 75
  const minimumOverlapSeconds = 0.02
  const pairs = []
  for (let noteIndex = 0; noteIndex < notes.length; noteIndex += 1) {
    for (let annotationIndex = 0; annotationIndex < annotation.notes.length; annotationIndex += 1) {
      const target = annotation.notes[annotationIndex]
      const overlap = overlapSeconds(notes[noteIndex], target)
      if (
        overlap >= minimumOverlapSeconds &&
        Math.abs(cents(notes[noteIndex].frequencyHz, target.reference_hz)) <= toleranceCents
      ) {
        pairs.push({ noteIndex, annotationIndex, overlap })
      }
    }
  }

  const matched = new Map()
  for (let annotationIndex = 0; annotationIndex < annotation.notes.length; annotationIndex += 1) {
    const candidates = pairs
      .filter((pair) => pair.annotationIndex === annotationIndex)
      .sort((a, b) => b.overlap - a.overlap)
    if (candidates.length > 0) matched.set(annotationIndex, candidates[0].noteIndex)
  }

  const annotatedByNote = new Map()
  for (const [annotationIndex, noteIndex] of matched) {
    if (!annotatedByNote.has(noteIndex)) annotatedByNote.set(noteIndex, [])
    annotatedByNote.get(noteIndex).push(annotationIndex)
  }

  const fragmentations = []
  for (let annotationIndex = 0; annotationIndex < annotation.notes.length; annotationIndex += 1) {
    const count = pairs.filter((pair) => pair.annotationIndex === annotationIndex).length
    if (count > 1) fragmentations.push({ annotationIndex, count })
  }

  const onsetErrorsMs = []
  const endErrorsMs = []
  const durationErrorsMs = []
  for (const [annotationIndex, noteIndex] of matched) {
    const target = annotation.notes[annotationIndex]
    const note = notes[noteIndex]
    onsetErrorsMs.push((note.startSeconds - target.start) * 1000)
    endErrorsMs.push((note.endSeconds - target.end) * 1000)
    durationErrorsMs.push((note.endSeconds - note.startSeconds - target.duration) * 1000)
  }

  const overlaps = []
  for (let index = 1; index < notes.length; index += 1) {
    const overlap = notes[index - 1].endSeconds - notes[index].startSeconds
    if (overlap > 1e-6) overlaps.push({ index, overlapSeconds: overlap })
  }

  const silenceFalsePositives = notes.filter((note) => {
    const middle = (note.startSeconds + note.endSeconds) / 2
    return annotation.silence_windows.some(
      ([start, end]) => middle >= start + 0.03 && middle <= end - 0.03,
    )
  })

  return {
    noteCount: notes.length,
    annotationCount: annotation.notes.length,
    matchedCount: matched.size,
    coverage: matched.size / annotation.notes.length,
    overlaps,
    fragmentations,
    fragmentationExtra: fragmentations.reduce((sum, item) => sum + item.count - 1, 0),
    fused: [...annotatedByNote.values()].filter((indices) => indices.length > 1),
    silenceFalsePositives,
    onsetAbsMedianMs: median(onsetErrorsMs.map(Math.abs)),
    onsetAbsP95Ms: percentile(onsetErrorsMs.map(Math.abs), 0.95),
    endAbsMedianMs: median(endErrorsMs.map(Math.abs)),
    endAbsP95Ms: percentile(endErrorsMs.map(Math.abs), 0.95),
    durationAbsMedianMs: median(durationErrorsMs.map(Math.abs)),
    durationAbsP95Ms: percentile(durationErrorsMs.map(Math.abs), 0.95),
  }
}

test(
  'a gravação real vira blocos sem sobreposição, silêncio falso ou notas fundidas',
  { skip: available ? false : 'gravação real ou anotação ausente' },
  () => {
    const audio = readPcmWav(recordingPath)
    const annotation = JSON.parse(readFileSync(annotationPath, 'utf8'))
    const { events, durationSeconds } = collectEvents(audio)
    const notes = segmentLiveNotes(events, durationSeconds)
    const metrics = measure(notes, annotation)

    assert.equal(metrics.overlaps.length, 0, 'blocos de nota não podem se sobrepor')
    assert.equal(metrics.silenceFalsePositives.length, 0, 'não pode haver nota no silêncio')
    assert.ok(metrics.coverage >= 0.7, `cobertura baixa: ${metrics.coverage.toFixed(3)}`)
    assert.ok(
      metrics.fragmentationExtra <= 6,
      `fragmentação excessiva: ${metrics.fragmentationExtra}`,
    )
    assert.ok(metrics.fused.length <= 1, `notas fundidas: ${metrics.fused.length}`)
    assert.ok(
      metrics.onsetAbsMedianMs <= 50,
      `erro mediano de início: ${metrics.onsetAbsMedianMs.toFixed(1)} ms`,
    )
    assert.ok(
      metrics.onsetAbsP95Ms <= 300,
      `erro p95 de início: ${metrics.onsetAbsP95Ms.toFixed(1)} ms`,
    )
    assert.ok(
      metrics.endAbsMedianMs <= 50,
      `erro mediano de fim: ${metrics.endAbsMedianMs.toFixed(1)} ms`,
    )
    assert.ok(metrics.endAbsP95Ms <= 250, `erro p95 de fim: ${metrics.endAbsP95Ms.toFixed(1)} ms`)
    assert.ok(
      metrics.durationAbsMedianMs <= 60,
      `erro mediano de duração: ${metrics.durationAbsMedianMs.toFixed(1)} ms`,
    )
  },
)
