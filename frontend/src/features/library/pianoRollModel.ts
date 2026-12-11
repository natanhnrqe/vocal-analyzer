/** Geometria e estilos puros do piano roll da biblioteca de referências. */

export const SEMITONES_PER_OCTAVE = 12
export const MIDI_MIN = 0
export const MIDI_MAX = 127
export const A4_FREQUENCY_HZ = 440
export const A4_MIDI = 69

/** Abaixo disso a trajetória é desenhada como região de baixa confiança. */
export const STRONG_CONFIDENCE = 0.5
/** Confiança mínima para a trajetória influenciar a faixa vertical do roll. */
export const TRAJECTORY_RANGE_MIN_CONFIDENCE = 0.2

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

/** Amostra de F0 vinda da API; `frequencyHz` nulo é uma lacuna explícita. */
export interface PianoRollPitchSample {
  timeSeconds: number
  frequencyHz: number | null
  confidence: number
}

/** Amostra convertida para pitch contínuo (MIDI fracionário, sem arredondar). */
export interface PianoRollPitchPoint {
  timeSeconds: number
  frequencyHz: number
  pitch: number
  confidence: number
}

/** Trecho contínuo de pitch; lacunas separam trechos diferentes. */
export type PianoRollPitchSegment = PianoRollPitchPoint[]

export type PitchConfidenceBand = 'strong' | 'weak'

export interface PitchStroke {
  band: PitchConfidenceBand
  points: Array<{ x: number; y: number }>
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

/** Faixa vertical que cobre notas e, opcionalmente, a trajetória visível. */
export function rollRange(
  notes: readonly PianoRollNote[],
  extraPitches: readonly number[] = [],
): PianoRollRange {
  let lowest = MIDI_MAX
  let highest = MIDI_MIN
  let found = false
  for (const note of notes) {
    lowest = Math.min(lowest, note.midi)
    highest = Math.max(highest, note.midi)
    found = true
  }
  for (const pitch of extraPitches) {
    if (!Number.isFinite(pitch)) continue
    lowest = Math.min(lowest, Math.round(pitch))
    highest = Math.max(highest, Math.round(pitch))
    found = true
  }

  if (!found) return { minMidi: 55, maxMidi: 72 }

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

/** Converte Hz em MIDI contínuo; valores inválidos viram NaN e são ignorados. */
export function frequencyToPitch(frequencyHz: number): number {
  if (!Number.isFinite(frequencyHz) || frequencyHz <= 0) return Number.NaN
  return A4_MIDI + SEMITONES_PER_OCTAVE * Math.log2(frequencyHz / A4_FREQUENCY_HZ)
}

/** Posição vertical de um pitch contínuo, na mesma escala dos blocos. */
export function pitchToY(pitch: number, layout: PianoRollLayout): number {
  return layout.top + (layout.maxMidi + 0.5 - pitch) * layout.rowHeight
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

/**
 * Agrupa as amostras em trechos contínuos. Frequência nula ou valor inválido
 * encerram o trecho, então lacunas nunca são ligadas artificialmente por uma
 * linha. Amostras fora de ordem temporal são descartadas em vez de desenhar
 * uma linha para trás.
 */
export function buildPitchSegments(
  samples: readonly PianoRollPitchSample[],
): PianoRollPitchSegment[] {
  const segments: PianoRollPitchSegment[] = []
  let current: PianoRollPitchSegment = []

  for (const sample of samples) {
    const pitch = sample.frequencyHz === null ? Number.NaN : frequencyToPitch(sample.frequencyHz)
    const valid =
      Number.isFinite(pitch) && Number.isFinite(sample.timeSeconds) && sample.timeSeconds >= 0

    if (!valid) {
      if (current.length > 0) {
        segments.push(current)
        current = []
      }
      continue
    }

    if (current.length > 0 && sample.timeSeconds <= current[current.length - 1].timeSeconds) {
      continue
    }

    current.push({
      timeSeconds: sample.timeSeconds,
      frequencyHz: sample.frequencyHz as number,
      pitch,
      confidence: clamp(Number.isFinite(sample.confidence) ? sample.confidence : 0, 0, 1),
    })
  }

  if (current.length > 0) segments.push(current)
  return segments
}

/** Primeiro índice cujo tempo é maior que `seconds`. */
function upperBoundTime(points: readonly PianoRollPitchPoint[], seconds: number): number {
  let low = 0
  let high = points.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (points[middle].timeSeconds <= seconds) low = middle + 1
    else high = middle
  }
  return low
}

/**
 * Recorta cada trecho à janela visível, mantendo um ponto de folga em cada
 * extremidade para a linha entrar e sair pela borda.
 */
export function visiblePitchSegments(
  segments: readonly PianoRollPitchSegment[],
  startSeconds: number,
  endSeconds: number,
): PianoRollPitchSegment[] {
  const visible: PianoRollPitchSegment[] = []
  for (const segment of segments) {
    if (segment.length === 0) continue
    if (segment[segment.length - 1].timeSeconds < startSeconds) continue
    if (segment[0].timeSeconds > endSeconds) continue

    const from = Math.max(0, upperBoundTime(segment, startSeconds) - 1)
    const to = Math.min(segment.length, upperBoundTime(segment, endSeconds) + 1)
    if (to > from) visible.push(segment.slice(from, to))
  }
  return visible
}

/**
 * Reduz a trajetória para no máximo ~4 pontos por coluna de pixel, mantendo o
 * primeiro, o último, o menor e o maior pitch de cada coluna. É apenas
 * renderização: a série persistida permanece intacta.
 */
export function decimatePitchSegment(
  points: readonly PianoRollPitchPoint[],
  startSeconds: number,
  endSeconds: number,
  pixelWidth: number,
): PianoRollPitchPoint[] {
  const width = Math.floor(pixelWidth)
  if (points.length <= 2 || width <= 0 || points.length <= width * 2) {
    return points.slice()
  }

  const span = Math.max(1e-9, endSeconds - startSeconds)
  const output: PianoRollPitchPoint[] = []
  let index = 0

  while (index < points.length) {
    const bucket = Math.floor(((points[index].timeSeconds - startSeconds) / span) * width)
    let end = index + 1
    while (
      end < points.length &&
      Math.floor(((points[end].timeSeconds - startSeconds) / span) * width) === bucket
    ) {
      end += 1
    }

    const group = points.slice(index, end)
    if (group.length <= 4) {
      output.push(...group)
    } else {
      let lowest = group[0]
      let highest = group[0]
      for (const point of group) {
        if (point.pitch < lowest.pitch) lowest = point
        if (point.pitch > highest.pitch) highest = point
      }
      const picks = new Set([group[0], lowest, highest, group[group.length - 1]])
      output.push(...[...picks].sort((left, right) => left.timeSeconds - right.timeSeconds))
    }
    index = end
  }

  return output
}

/**
 * Converte os trechos visíveis em traçados de tela, separando confiança alta e
 * baixa em faixas distintas. Usa `timeToX`/`pitchToY`, o mesmo sistema de
 * coordenadas dos blocos.
 */
export function buildPitchStrokes(
  segments: readonly PianoRollPitchSegment[],
  layout: PianoRollLayout,
): PitchStroke[] {
  const strokes: PitchStroke[] = []

  for (const segment of visiblePitchSegments(segments, layout.startSeconds, layout.endSeconds)) {
    const points = decimatePitchSegment(
      segment,
      layout.startSeconds,
      layout.endSeconds,
      layout.plotWidth,
    )
    let current: PitchStroke | null = null
    let previous: { x: number; y: number } | null = null

    for (const point of points) {
      const band: PitchConfidenceBand = point.confidence >= STRONG_CONFIDENCE ? 'strong' : 'weak'
      const screen = { x: timeToX(point.timeSeconds, layout), y: pitchToY(point.pitch, layout) }
      if (current === null || current.band !== band) {
        current = { band, points: previous === null ? [] : [previous] }
        strokes.push(current)
      }
      current.points.push(screen)
      previous = screen
    }
  }

  return strokes
}

/** Pontos da trajetória que devem participar da faixa vertical do roll. */
export function trajectoryRangePitches(segments: readonly PianoRollPitchSegment[]): number[] {
  const pitches: number[] = []
  for (const segment of segments) {
    for (const point of segment) {
      if (point.confidence >= TRAJECTORY_RANGE_MIN_CONFIDENCE) pitches.push(point.pitch)
    }
  }
  return pitches
}

/**
 * Amostra de pitch vigente no instante do playhead. Não devolve nada durante
 * lacunas nem depois de `toleranceSeconds`, para não manter uma nota antiga
 * como se ainda estivesse sendo cantada.
 */
export function pitchAtTime(
  segments: readonly PianoRollPitchSegment[],
  seconds: number,
  toleranceSeconds = 0.1,
): PianoRollPitchPoint | null {
  let best: PianoRollPitchPoint | null = null
  for (const segment of segments) {
    if (segment.length === 0 || segment[0].timeSeconds > seconds) continue
    const index = upperBoundTime(segment, seconds) - 1
    if (index < 0) continue
    const point = segment[index]
    if (best === null || point.timeSeconds > best.timeSeconds) best = point
  }
  if (best === null || seconds - best.timeSeconds > toleranceSeconds) return null
  return best
}

export interface PitchReading {
  label: string
  frequencyHz: number
  cents: number
  confidence: number
}

/** Descreve a nota mais próxima e o desvio em cents do pitch contínuo. */
export function describePitch(point: PianoRollPitchPoint): PitchReading {
  const nearest = Math.round(point.pitch)
  return {
    label: midiToNoteLabel(nearest),
    frequencyHz: point.frequencyHz,
    cents: (point.pitch - nearest) * 100,
    confidence: point.confidence,
  }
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
