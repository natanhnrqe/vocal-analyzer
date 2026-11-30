import type { LiveEvent } from '../../audio/live/protocol.ts'
import { HISTORY_SECONDS, LIVE_MIN_HZ, STALE_PITCH_SECONDS } from '../../audio/live/protocol.ts'
import type { PitchPresentation } from '../../audio/live/pitchPresentation.ts'
import type { SegmentedNote } from '../../audio/live/noteSegmentation.ts'

export const A4_FREQUENCY_HZ = 440
export const A4_MIDI = 69
export const SEMITONES_PER_OCTAVE = 12
export const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'] as const
const BLACK_KEY_CLASSES = new Set([1, 3, 6, 8, 10])

/** Room after "now" so the playhead and its marker stay inside the plot. */
export const PLAYHEAD_LEAD_SECONDS = 0.35
/** Adjacent measurements further apart than this start a new trace segment. */
export const MAX_TRACE_GAP_SECONDS = 0.03

export const VERTICAL_ZOOM_OPTIONS = [
  { label: '3 oitavas', semitones: 36 },
  { label: '2 oitavas', semitones: 24 },
  { label: '4 oitavas', semitones: 48 },
  { label: 'Tudo', semitones: null },
] as const

export interface PitchBounds {
  minMidi: number
  maxMidi: number
}

export interface PianoRollLayout {
  left: number
  top: number
  plotWidth: number
  plotHeight: number
  plotBottom: number
  gutterWidth: number
  rowHeight: number
  minMidi: number
  maxMidi: number
  startSeconds: number
  endSeconds: number
}

export interface PianoRollTheme {
  surface: string
  row: string
  rowAlt: string
  blackKey: string
  grid: string
  octaveLine: string
  text: string
  textMuted: string
  textSubtle: string
  pitch: string
  note: string
  retained: string
  quiet: string
  uncertain: string
  gap: string
  playhead: string
}

export interface PianoRollOptions {
  now: number
  window: PitchBounds
  events: LiveEvent[]
  notes: SegmentedNote[]
  presentation: PitchPresentation
  active: boolean
}

export function frequencyToMidi(frequencyHz: number): number {
  return A4_MIDI + SEMITONES_PER_OCTAVE * Math.log2(frequencyHz / A4_FREQUENCY_HZ)
}

export function midiToFrequency(midi: number): number {
  return A4_FREQUENCY_HZ * 2 ** ((midi - A4_MIDI) / SEMITONES_PER_OCTAVE)
}

export function pitchClass(midi: number): number {
  return ((Math.round(midi) % SEMITONES_PER_OCTAVE) + SEMITONES_PER_OCTAVE) % SEMITONES_PER_OCTAVE
}

export function midiToNoteName(midi: number): { name: string; octave: number; label: string } {
  const rounded = Math.round(midi)
  const name = NOTE_NAMES[pitchClass(rounded)]
  const octave = Math.floor(rounded / SEMITONES_PER_OCTAVE) - 1
  return { name, octave, label: name + octave }
}

export function isBlackKey(midi: number): boolean {
  return BLACK_KEY_CLASSES.has(pitchClass(midi))
}

/**
 * MIDI rows that cover the configured detection range, rounded outwards so a
 * note sitting on either limit is never clipped.
 */
export function pitchBoundsForMaxHz(maxHz: number): PitchBounds {
  const low = Math.floor(frequencyToMidi(LIVE_MIN_HZ))
  const high = Math.ceil(frequencyToMidi(maxHz))
  return { minMidi: Math.min(low, high), maxMidi: Math.max(low, high) }
}

/** Smallest and largest MIDI values a layout window may show. */
export function fitPitchWindow(
  anchorMidi: number | null,
  spanSemitones: number | null,
  bounds: PitchBounds,
): PitchBounds {
  const available = bounds.maxMidi - bounds.minMidi + 1
  if (spanSemitones === null || spanSemitones >= available) return { ...bounds }
  const size = Math.max(1, Math.floor(spanSemitones))
  const anchor =
    anchorMidi === null || !Number.isFinite(anchorMidi)
      ? (bounds.minMidi + bounds.maxMidi) / 2
      : anchorMidi
  const first = Math.round(anchor - (size - 1) / 2)
  const minMidi = Math.min(Math.max(first, bounds.minMidi), bounds.maxMidi - size + 1)
  return { minMidi, maxMidi: minMidi + size - 1 }
}

/**
 * Keeps a zoomed window still until the sung note approaches an edge, then
 * recenters. This avoids a vertically scrolling staff on every vibrato cycle.
 */
export function followPitchWindow(
  previous: PitchBounds | null,
  pitchMidi: number | null,
  spanSemitones: number | null,
  bounds: PitchBounds,
): PitchBounds {
  if (spanSemitones === null) return { ...bounds }
  const fitted = fitPitchWindow(pitchMidi, spanSemitones, bounds)
  if (previous === null) return fitted
  const previousSize = previous.maxMidi - previous.minMidi + 1
  if (previousSize !== fitted.maxMidi - fitted.minMidi + 1) return fitted
  if (pitchMidi === null) return previous
  const margin = Math.max(2, Math.floor(previousSize / 8))
  if (pitchMidi >= previous.minMidi + margin && pitchMidi <= previous.maxMidi - margin) {
    return previous
  }
  return fitted
}

export function createPianoRollLayout(
  width: number,
  height: number,
  now: number,
  window: PitchBounds,
): PianoRollLayout {
  const gutterWidth = Math.min(64, Math.max(48, Math.round(width * 0.09)))
  const left = gutterWidth
  const right = width - 12
  const top = 20
  const axisHeight = 24
  const laneGap = 6
  const laneHeight = 6
  const plotBottom = height - axisHeight - laneGap - laneHeight
  const plotWidth = Math.max(1, right - left)
  const plotHeight = Math.max(1, plotBottom - top)
  const rows = window.maxMidi - window.minMidi + 1
  return {
    left,
    top,
    plotWidth,
    plotHeight,
    plotBottom,
    gutterWidth,
    rowHeight: plotHeight / rows,
    minMidi: window.minMidi,
    maxMidi: window.maxMidi,
    startSeconds: now - HISTORY_SECONDS,
    endSeconds: now + PLAYHEAD_LEAD_SECONDS,
  }
}

/** Vertical center of a MIDI note row, including fractional pitch. */
export function midiToY(midi: number, layout: PianoRollLayout): number {
  return layout.top + (layout.maxMidi + 0.5 - midi) * layout.rowHeight
}

export function timeToX(timeSeconds: number, layout: PianoRollLayout): number {
  const span = layout.endSeconds - layout.startSeconds
  return layout.left + ((timeSeconds - layout.startSeconds) / span) * layout.plotWidth
}

export function drawPianoRoll(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  options: PianoRollOptions,
  theme: PianoRollTheme,
): void {
  const { now, window, events, notes, presentation, active } = options
  const layout = createPianoRollLayout(width, height, now, window)
  const { left, top, plotWidth, plotHeight, plotBottom, gutterWidth, rowHeight } = layout

  ctx.clearRect(0, 0, width, height)
  ctx.fillStyle = theme.surface
  ctx.fillRect(0, 0, width, height)

  const labelFont = Math.min(11, Math.max(7, Math.round(rowHeight - 2)))
  const axisY = plotBottom + 6 + 6 + 6

  // Semitone rows and the keyboard gutter share the same vertical geometry.
  for (let midi = window.maxMidi; midi >= window.minMidi; midi -= 1) {
    const y = midiToY(midi, layout) - rowHeight / 2
    const black = isBlackKey(midi)
    const octave = Math.floor(midi / SEMITONES_PER_OCTAVE) - 1
    const rowColor = black ? theme.blackKey : octave % 2 === 0 ? theme.row : theme.rowAlt
    ctx.fillStyle = rowColor
    ctx.fillRect(left, y, plotWidth, rowHeight)
    ctx.fillRect(0, y, gutterWidth, rowHeight)
  }

  ctx.lineWidth = 1
  ctx.strokeStyle = theme.grid
  ctx.beginPath()
  for (let midi = window.minMidi; midi <= window.maxMidi; midi += 1) {
    if (pitchClass(midi) === 0) continue
    const y = midiToY(midi, layout) - rowHeight / 2
    ctx.moveTo(left, y)
    ctx.lineTo(left + plotWidth, y)
  }
  ctx.stroke()

  ctx.strokeStyle = theme.octaveLine
  ctx.beginPath()
  for (let midi = window.minMidi; midi <= window.maxMidi; midi += 1) {
    if (pitchClass(midi) !== 0) continue
    const y = midiToY(midi, layout) - rowHeight / 2
    ctx.moveTo(left, y)
    ctx.lineTo(left + plotWidth, y)
  }
  ctx.moveTo(left, plotBottom)
  ctx.lineTo(left + plotWidth, plotBottom)
  ctx.stroke()

  // Time grid and axis labels.
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  ctx.strokeStyle = theme.grid
  ctx.beginPath()
  for (let offset = HISTORY_SECONDS; offset >= 1; offset -= 1) {
    const x = timeToX(now - offset, layout)
    ctx.moveTo(x, top)
    ctx.lineTo(x, plotBottom)
  }
  ctx.stroke()
  for (let offset = HISTORY_SECONDS; offset >= 0; offset -= 1) {
    const x = timeToX(now - offset, layout)
    if (offset % 2 === 0) {
      ctx.fillStyle = theme.textSubtle
      ctx.font = '11px system-ui, sans-serif'
      ctx.fillText(offset === 0 ? '0 s' : `−${offset} s`, x, axisY)
    }
  }

  // Pitch trace: only fresh tracking measurements, split at every break.
  ctx.save()
  ctx.beginPath()
  ctx.rect(left, top, plotWidth, plotHeight)
  ctx.clip()

  // Segmented notes sit behind the continuous trace so both stay readable.
  for (const note of notes) {
    const from = Math.max(left, Math.min(left + plotWidth, timeToX(note.startSeconds, layout)))
    const to = Math.max(left, Math.min(left + plotWidth, timeToX(note.endSeconds, layout)))
    if (to <= left || from >= left + plotWidth) continue
    const blockWidth = Math.max(2, to - from)
    const blockHeight = Math.max(4, rowHeight * 0.62)
    const y = midiToY(note.midi, layout) - blockHeight / 2
    const radius = Math.min(4, blockHeight / 2)
    ctx.save()
    ctx.fillStyle = theme.note
    ctx.globalAlpha = note.provisional ? 0.09 : 0.18
    ctx.beginPath()
    ctx.roundRect(from, y, blockWidth, blockHeight, radius)
    ctx.fill()
    ctx.globalAlpha = note.provisional ? 0.5 : 0.8
    ctx.strokeStyle = theme.note
    ctx.lineWidth = 1
    if (note.provisional) ctx.setLineDash([4, 3])
    ctx.stroke()
    ctx.restore()
  }

  ctx.strokeStyle = theme.pitch
  ctx.lineWidth = 2
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  let prior: number | null = null
  for (const event of events) {
    if (
      event.type === 'gap' ||
      event.state !== 'tracking' ||
      !event.frame.voiced ||
      event.frame.frequencyHz === null
    ) {
      prior = null
      continue
    }
    const { timeSeconds, frequencyHz } = event.frame
    const x = timeToX(timeSeconds, layout)
    const y = midiToY(frequencyToMidi(frequencyHz), layout)
    if (prior === null || timeSeconds - prior > MAX_TRACE_GAP_SECONDS) {
      ctx.moveTo(x, y)
      ctx.lineTo(x + 0.5, y)
    } else {
      ctx.lineTo(x, y)
    }
    prior = timeSeconds
  }
  ctx.stroke()

  // Retained pitch is a presentation overlay, never a history point.
  if (
    presentation.state === 'retained' &&
    presentation.frequencyHz !== null &&
    presentation.source !== null
  ) {
    const y = midiToY(frequencyToMidi(presentation.frequencyHz), layout)
    const from = timeToX(presentation.source.frame.timeSeconds, layout)
    const to = timeToX(now, layout)
    ctx.save()
    ctx.strokeStyle = theme.retained
    ctx.lineWidth = 2
    ctx.setLineDash([4, 4])
    ctx.beginPath()
    ctx.moveTo(from, y)
    ctx.lineTo(to, y)
    ctx.stroke()
    ctx.setLineDash([])
    ctx.beginPath()
    ctx.arc(to, y, 3.5, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
  }

  ctx.restore()

  // Status lane: quiet, uncertain, and capture gaps stay distinguishable.
  const laneTop = plotBottom + 6
  ctx.fillStyle = theme.grid
  ctx.fillRect(left, laneTop, plotWidth, 6)
  for (const event of events) {
    if (event.type === 'gap') {
      paintGap(event.startSeconds, event.endSeconds)
    } else if (event.state !== 'tracking') {
      const x = timeToX(event.frame.timeSeconds, layout)
      ctx.fillStyle = event.state === 'quiet' ? theme.quiet : theme.uncertain
      ctx.fillRect(x - 0.75, laneTop, 1.5, 6)
    }
  }
  const latest = events.at(-1)
  const end = latest ? (latest.type === 'gap' ? latest.endSeconds : latest.frame.timeSeconds) : 0
  if (active && now - end >= STALE_PITCH_SECONDS) paintGap(end, now)

  // Keyboard labels and gutter separator.
  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  for (let midi = window.maxMidi; midi >= window.minMidi; midi -= 1) {
    const y = midiToY(midi, layout)
    const note = midiToNoteName(midi)
    const isC = note.name === 'C'
    ctx.fillStyle = isC ? theme.text : isBlackKey(midi) ? theme.textSubtle : theme.textMuted
    ctx.font = `${isC ? 600 : 400} ${labelFont}px system-ui, sans-serif`
    ctx.fillText(note.label, gutterWidth - 8, y)
  }
  ctx.strokeStyle = theme.octaveLine
  ctx.beginPath()
  ctx.moveTo(gutterWidth, top)
  ctx.lineTo(gutterWidth, plotBottom)
  ctx.stroke()

  // Playhead and current-position marker.
  const playheadX = timeToX(now, layout)
  ctx.strokeStyle = theme.playhead
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(playheadX, top)
  ctx.lineTo(playheadX, plotBottom)
  ctx.stroke()
  ctx.fillStyle = theme.playhead
  ctx.beginPath()
  ctx.moveTo(playheadX - 4, top - 5)
  ctx.lineTo(playheadX + 4, top - 5)
  ctx.lineTo(playheadX, top + 1)
  ctx.closePath()
  ctx.fill()
  ctx.font = '11px system-ui, sans-serif'
  ctx.textBaseline = 'bottom'
  const labelOnRight = playheadX > left + plotWidth - 24
  ctx.textAlign = labelOnRight ? 'right' : 'center'
  ctx.fillText('agora', playheadX, top - 6)

  function paintGap(from: number, to: number) {
    const x = Math.max(left, Math.min(left + plotWidth, timeToX(from, layout)))
    const endX = Math.max(left, Math.min(left + plotWidth, timeToX(to, layout)))
    const gapWidth = Math.max(1, endX - x)
    ctx.fillStyle = theme.gap
    ctx.globalAlpha = 0.13
    ctx.fillRect(x, top, gapWidth, plotHeight)
    ctx.globalAlpha = 1
    ctx.fillRect(x, laneTop, gapWidth, 6)
  }
}
