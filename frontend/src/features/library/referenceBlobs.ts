import {
  clamp,
  decimatePitchSegment,
  describePitch,
  frequencyToPitch,
  noteRect,
  pitchToY,
  STRONG_CONFIDENCE,
  timeToX,
  visiblePitchSegments,
  type PianoRollLayout,
  type PianoRollNote,
  type PianoRollNoteRect,
  type PianoRollPitchSample,
  type PianoRollPitchSegment,
} from './pianoRollModel.ts'

export function readReferencePitch(
  samples: readonly PianoRollPitchSample[],
  seconds: number,
  selectedMidi?: number,
) {
  let from = 0
  let to = samples.length
  while (from < to) {
    const middle = (from + to) >> 1
    if (samples[middle].timeSeconds <= seconds) from = middle + 1
    else to = middle
  }
  const point = samples[from - 1]
  if (!point || point.frequencyHz === null || seconds - point.timeSeconds > 0.09) return null
  const pitch = frequencyToPitch(point.frequencyHz)
  const reading = describePitch({ ...point, frequencyHz: point.frequencyHz, pitch })
  return {
    ...reading,
    cents: selectedMidi === undefined ? reading.cents : (pitch - selectedMidi) * 100,
  }
}

export function firstPhraseTime(
  notes: readonly PianoRollNote[],
  segments: readonly PianoRollPitchSegment[],
  duration: number,
  window = 8,
) {
  const latestStart = Math.max(0, duration - window)
  for (const segment of segments) {
    let phraseStart: number | null = null
    for (const point of segment) {
      if (point.confidence < STRONG_CONFIDENCE) {
        phraseStart = null
        continue
      }
      phraseStart ??= point.timeSeconds
      if (point.timeSeconds - phraseStart >= 0.22) return clamp(phraseStart - 0.65, 0, latestStart)
    }
  }
  const start = segments[0]?.[0]?.timeSeconds ?? notes[0]?.startSeconds ?? 0
  return clamp(start - 0.65, 0, latestStart)
}

export function assignPitchToNotes(
  notes: readonly PianoRollNote[],
  segments: readonly PianoRollPitchSegment[],
): ReadonlyMap<string, PianoRollPitchSegment[]> {
  const sorted = [...notes].sort((a, b) => a.startSeconds - b.startSeconds)
  const assigned = new Map<string, PianoRollPitchSegment[]>()
  let pending = 0
  let active: PianoRollNote[] = []

  for (const segment of segments) {
    let last: { id: string; points: PianoRollPitchSegment } | undefined
    for (const point of segment) {
      while (pending < sorted.length && sorted[pending].startSeconds <= point.timeSeconds) {
        active.push(sorted[pending++])
      }
      active = active.filter((note) => point.timeSeconds < note.endSeconds)

      // One monophonic frame belongs only to an unambiguous nearby note. Unmatched
      // frames still appear in the continuous pitch layer.
      let nearest: PianoRollNote | undefined
      let distance = Infinity
      let second = Infinity
      for (const note of active) {
        const delta = Math.abs(point.pitch - note.midi)
        if (delta < distance) {
          second = distance
          distance = delta
          nearest = note
        } else {
          second = Math.min(second, delta)
        }
      }
      if (!nearest || distance > 1 || second - distance < 0.12) {
        last = undefined
        continue
      }

      if (last?.id !== nearest.id) {
        last = { id: nearest.id, points: [] }
        if (!assigned.has(nearest.id)) assigned.set(nearest.id, [])
        assigned.get(nearest.id)!.push(last.points)
      }
      last.points.push(point)
    }
  }
  return assigned
}

export interface BlobPoint {
  x: number
  y: number
  radius: number
}

export interface EditorNoteShape {
  note: PianoRollNote
  nominal: PianoRollNoteRect | null
  ribbons: BlobPoint[][]
}

export function editorNoteShapes(
  notes: readonly PianoRollNote[],
  assigned: ReadonlyMap<string, PianoRollPitchSegment[]>,
  layout: PianoRollLayout,
): EditorNoteShape[] {
  return notes.map((note) => {
    const tracks = assigned.get(note.id)
    if (!tracks) return { note, nominal: noteRect(note, layout), ribbons: [] }
    const ribbons: BlobPoint[][] = []
    for (const track of tracks) {
      const from = track[0].timeSeconds
      const to = track[track.length - 1].timeSeconds
      const edge = clamp((to - from) * 0.19, 0.015, 0.13)
      const visible = visiblePitchSegments([track], layout.startSeconds, layout.endSeconds)[0]
      if (!visible) continue
      const points = decimatePitchSegment(
        visible,
        layout.startSeconds,
        layout.endSeconds,
        layout.plotWidth,
      )
      ribbons.push(
        points.map((point) => {
          const taper = clamp(
            Math.min(point.timeSeconds - from, to - point.timeSeconds) / edge,
            0,
            1,
          )
          return {
            x: timeToX(point.timeSeconds, layout),
            y: pitchToY(point.pitch, layout),
            radius: Math.max(
              1.4,
              layout.rowHeight * (0.06 + 0.24 * Math.sin((taper * Math.PI) / 2)),
            ),
          }
        }),
      )
    }
    return { note, nominal: null, ribbons }
  })
}

export function hitEditorNote(shapes: readonly EditorNoteShape[], x: number, y: number) {
  let nearest: PianoRollNote | null = null
  let distance = Infinity
  for (const shape of shapes) {
    const box = shape.nominal
    if (box && x >= box.x - 3 && x <= box.x + box.width + 3) {
      const delta = Math.abs(y - (box.y + box.height / 2))
      if (delta <= box.height / 2 + 3 && delta < distance) {
        distance = delta
        nearest = shape.note
      }
    }
    for (const points of shape.ribbons) {
      if (x < points[0].x - 3 || x > points[points.length - 1].x + 3) continue
      let before = points[0]
      for (const after of points) {
        if (x > after.x && after !== points[points.length - 1]) {
          before = after
          continue
        }
        const ratio = after.x > before.x ? clamp((x - before.x) / (after.x - before.x), 0, 1) : 0
        const delta = Math.abs(y - (before.y + (after.y - before.y) * ratio))
        const radius = before.radius + (after.radius - before.radius) * ratio
        if (delta <= radius + 4 && delta <= distance) {
          distance = delta
          nearest = shape.note
        }
        break
      }
    }
  }
  return nearest
}
