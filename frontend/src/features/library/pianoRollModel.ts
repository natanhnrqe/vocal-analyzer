/** Geometria e estilos puros do piano roll da biblioteca de referências. */

export const SEMITONES_PER_OCTAVE = 12
export const MIDI_MIN = 0
export const MIDI_MAX = 127

export const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'] as const

const BLACK_KEY_CLASSES = new Set([1, 3, 6, 8, 10])

export type PianoRollTone =
  | 'reference'
  | 'user'
  | 'correct'
  | 'sharp'
  | 'flat'
  | 'octave'
  | 'wrong_note'
  | 'missed'
  | 'extra'
  | 'source_midi'
  | 'source_extraction'
  | 'source_manual'
  | 'source_external'

export interface PianoRollNote {
  id: string
  midi: number
  startSeconds: number
  endSeconds: number
  tone?: PianoRollTone
  label?: string
  dashed?: boolean
}

export interface PianoRollRange {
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

export interface PianoRollToneStyle {
  fill: string
  stroke: string
  alpha: number
}

export const TONE_STYLES: Record<PianoRollTone, PianoRollToneStyle> = {
  reference: { fill: '#b794ff', stroke: '#d8c5ff', alpha: 0.28 },
  user: { fill: '#5fa8ff', stroke: '#9cc8ff', alpha: 0.4 },
  correct: { fill: '#4ade9c', stroke: '#9af3c8', alpha: 0.45 },
  sharp: { fill: '#e0c46c', stroke: '#f2e1a4', alpha: 0.45 },
  flat: { fill: '#e0c46c', stroke: '#f2e1a4', alpha: 0.45 },
  octave: { fill: '#8f5bff', stroke: '#c5a9ff', alpha: 0.45 },
  wrong_note: { fill: '#ff7a8a', stroke: '#ffb3bd', alpha: 0.45 },
  missed: { fill: '#a04b5a', stroke: '#e0909c', alpha: 0.22 },
  extra: { fill: '#ff9f6b', stroke: '#ffd0b3', alpha: 0.45 },
  source_midi: { fill: '#5fa8ff', stroke: '#9cc8ff', alpha: 0.34 },
  source_extraction: { fill: '#b794ff', stroke: '#d8c5ff', alpha: 0.34 },
  source_manual: { fill: '#4ade9c', stroke: '#9af3c8', alpha: 0.34 },
  source_external: { fill: '#ff9f6b', stroke: '#ffd0b3', alpha: 0.34 },
}

/** Cor da nota conforme a origem registrada na sequência. */
export function sourceTone(source: string): PianoRollTone {
  switch (source) {
    case 'midi_import':
      return 'source_midi'
    case 'manual':
      return 'source_manual'
    case 'external':
      return 'source_external'
    default:
      return 'source_extraction'
  }
}

export function pitchClass(midi: number): number {
  return ((Math.round(midi) % SEMITONES_PER_OCTAVE) + SEMITONES_PER_OCTAVE) % SEMITONES_PER_OCTAVE
}

export function isBlackKey(midi: number): boolean {
  return BLACK_KEY_CLASSES.has(pitchClass(midi))
}

export function midiToNoteLabel(midi: number): string {
  const rounded = Math.round(midi)
  return NOTE_NAMES[pitchClass(rounded)] + (Math.floor(rounded / SEMITONES_PER_OCTAVE) - 1)
}

/** Faixa vertical que cobre todas as notas, com uma pequena margem. */
export function rollRange(notes: readonly PianoRollNote[]): PianoRollRange {
  if (notes.length === 0) return { minMidi: 55, maxMidi: 72 }

  let lowest = MIDI_MAX
  let highest = MIDI_MIN
  for (const note of notes) {
    lowest = Math.min(lowest, note.midi)
    highest = Math.max(highest, note.midi)
  }

  let minMidi = Math.max(MIDI_MIN, Math.floor(lowest) - 2)
  let maxMidi = Math.min(MIDI_MAX, Math.ceil(highest) + 2)
  const minimumSpan = SEMITONES_PER_OCTAVE
  if (maxMidi - minMidi + 1 < minimumSpan) {
    const missing = minimumSpan - (maxMidi - minMidi + 1)
    minMidi = Math.max(MIDI_MIN, minMidi - Math.ceil(missing / 2))
    maxMidi = Math.min(MIDI_MAX, minMidi + minimumSpan - 1)
  }
  return { minMidi, maxMidi }
}

export function createPianoRollLayout(
  width: number,
  height: number,
  startSeconds: number,
  endSeconds: number,
  range: PianoRollRange,
): PianoRollLayout {
  const safeWidth = Math.max(1, width)
  const safeHeight = Math.max(1, height)
  const gutterWidth = Math.min(58, Math.max(40, Math.round(safeWidth * 0.08)))
  const left = gutterWidth
  const right = safeWidth - 10
  const top = 14
  const axisHeight = 20
  const plotBottom = Math.max(top + 1, safeHeight - axisHeight)
  const plotWidth = Math.max(1, right - left)
  const plotHeight = Math.max(1, plotBottom - top)
  const rows = range.maxMidi - range.minMidi + 1
  return {
    left,
    top,
    plotWidth,
    plotHeight,
    plotBottom,
    gutterWidth,
    rowHeight: plotHeight / rows,
    minMidi: range.minMidi,
    maxMidi: range.maxMidi,
    startSeconds,
    endSeconds,
  }
}

export function midiToY(midi: number, layout: PianoRollLayout): number {
  return layout.top + (layout.maxMidi + 0.5 - midi) * layout.rowHeight
}

export function timeToX(seconds: number, layout: PianoRollLayout): number {
  const span = Math.max(1e-6, layout.endSeconds - layout.startSeconds)
  return layout.left + ((seconds - layout.startSeconds) / span) * layout.plotWidth
}

export function xToTime(x: number, layout: PianoRollLayout): number {
  const span = Math.max(1e-6, layout.endSeconds - layout.startSeconds)
  return layout.startSeconds + ((x - layout.left) / layout.plotWidth) * span
}

function niceStep(raw: number): number {
  const candidates = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600]
  for (const candidate of candidates) {
    if (candidate >= raw) return candidate
  }
  return candidates[candidates.length - 1]
}

/** Instantes "redondos" para as linhas verticais do eixo de tempo. */
export function timeTicks(startSeconds: number, endSeconds: number, target = 7): number[] {
  const span = Math.max(1e-6, endSeconds - startSeconds)
  const step = niceStep(span / Math.max(1, target))
  const first = Math.ceil(startSeconds / step - 1e-9) * step
  const ticks: number[] = []
  for (let value = first; value <= endSeconds + 1e-9; value += step) {
    ticks.push(Number(value.toFixed(6)))
  }
  return ticks
}

export function formatRollTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const whole = Math.floor(seconds)
  const minutes = Math.floor(whole / 60)
  const remainder = whole % 60
  return `${minutes}:${String(remainder).padStart(2, '0')}`
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** Corrige o deslocamento para nunca deixar a janela passar do áudio. */
export function clampViewStart(
  startSeconds: number,
  windowSeconds: number,
  durationSeconds: number,
): number {
  const limit = Math.max(0, durationSeconds - windowSeconds)
  return clamp(Number.isFinite(startSeconds) ? startSeconds : 0, 0, limit)
}

/**
 * Mantém a janela parada até o playhead se aproximar da borda e então
 * centraliza a reprodução, sem tremer a cada frame.
 */
export function followPlayhead(
  viewStart: number,
  windowSeconds: number,
  playheadSeconds: number,
  durationSeconds: number,
): number {
  if (windowSeconds >= durationSeconds) return 0
  const margin = Math.max(0.5, windowSeconds * 0.2)
  if (
    playheadSeconds >= viewStart + margin &&
    playheadSeconds <= viewStart + windowSeconds - margin
  ) {
    return viewStart
  }
  return clampViewStart(playheadSeconds - windowSeconds / 2, windowSeconds, durationSeconds)
}

/** Notas que encostam na janela visível. */
export function visibleNotes(
  notes: readonly PianoRollNote[],
  startSeconds: number,
  endSeconds: number,
): PianoRollNote[] {
  return notes.filter((note) => note.endSeconds >= startSeconds && note.startSeconds <= endSeconds)
}

/** Zoom padrão: o trecho executado ou os primeiros 30 segundos. */
export function defaultWindowSeconds(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 30
  return Math.min(durationSeconds, 30)
}

/** Opções de zoom que fazem sentido para a duração disponível. */
export function zoomOptions(durationSeconds: number): number[] {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return [30]
  const options = [4, 8, 15, 30, 60, 120].filter((value) => value < durationSeconds)
  options.push(durationSeconds)
  return options
}
