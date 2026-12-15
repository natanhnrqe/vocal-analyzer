import {
  buildPitchStrokes,
  clamp,
  isBlackKey,
  midiToNoteLabel,
  midiToY,
  noteRect,
  pitchClass,
  timeTicks,
  timeToX,
  type PianoRollLayout,
  type PianoRollNote,
  type PianoRollPitchSegment,
  type PitchStroke,
} from '../library/pianoRollModel.ts'
import type { BlobPoint, EditorNoteShape } from '../library/referenceBlobs.ts'

const LIBRARY_GRID = {
  ruler: '#eeebe6',
  whiteLane: '#faf8f4',
  blackLane: '#efede8',
  grid: '#e1dcd4',
  octave: '#b6aa9e',
  label: '#645951',
  strongLabel: '#352b26',
  brightKey: '#fdfbf7',
  darkKey: '#8e837a',
  tick: '#d4cdc3',
  minor: '#e9e3da',
  labelLane: '#f2eee8',
  darkLabelLane: '#e7e1d8',
  octaveLane: '#eadfd3',
}

export function formatStudioTime(seconds: number, tenths = false) {
  const ticks = Math.max(0, Math.floor(seconds * (tenths ? 10 : 1) + 1e-7))
  const whole = tenths ? Math.floor(ticks / 10) : ticks
  const minutes = String(Math.floor(whole / 60)).padStart(2, '0')
  const remainder = String(whole % 60).padStart(2, '0')
  return `${minutes}:${remainder}${tenths ? `.${ticks % 10}` : ''}`
}

export function contextFor(canvas: HTMLCanvasElement, width: number, height: number) {
  const dpr = window.devicePixelRatio || 1
  const pixelsWide = Math.round(width * dpr)
  const pixelsHigh = Math.round(height * dpr)
  if (canvas.width !== pixelsWide) canvas.width = pixelsWide
  if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh
  const ctx = canvas.getContext('2d')
  ctx?.setTransform(dpr, 0, 0, dpr, 0, 0)
  return ctx
}

function ribbonPath(ctx: CanvasRenderingContext2D, points: readonly BlobPoint[], scale: number) {
  const first = points[0]
  ctx.beginPath()
  if (points.length === 1) {
    ctx.ellipse(first.x, first.y, 2, first.radius * scale, 0, 0, Math.PI * 2)
    return
  }
  ctx.moveTo(first.x, first.y - first.radius * scale)
  for (const point of points.slice(1)) ctx.lineTo(point.x, point.y - point.radius * scale)
  for (let i = points.length - 1; i >= 0; i--) {
    const point = points[i]
    ctx.lineTo(point.x, point.y + point.radius * scale)
  }
  ctx.closePath()
}

function drawEditorNotes(
  ctx: CanvasRenderingContext2D,
  shapes: readonly EditorNoteShape[],
  layout: PianoRollLayout,
  selected: string | null,
) {
  ctx.save()
  ctx.lineJoin = 'round'
  ctx.font = '650 10px system-ui, sans-serif'
  for (const shape of shapes) {
    const active = shape.note.id === selected
    const { nominal } = shape
    ctx.lineWidth = active ? 2 : 0.8
    if (nominal) {
      ctx.beginPath()
      ctx.roundRect(nominal.x, nominal.y, nominal.width, nominal.height, 3)
      ctx.fillStyle = active ? '#e9cbae' : 'rgba(167, 120, 87, .12)'
      ctx.strokeStyle = active ? '#9f4f20' : '#ba9880'
      ctx.fill()
      ctx.stroke()
    }
    for (const points of shape.ribbons) {
      ribbonPath(ctx, points, 1)
      ctx.fillStyle = active ? '#c44926' : '#c5684b'
      ctx.fill()
      if (active) {
        ctx.strokeStyle = '#773621'
        ctx.stroke()
      }
      ribbonPath(ctx, points, 0.76)
      ctx.fillStyle = active ? '#f59b3a' : '#e99b4b'
      ctx.fill()
      ribbonPath(ctx, points, 0.47)
      ctx.fillStyle = active ? '#ffe2a0' : '#fadd9d'
      ctx.fill()
    }
    const labelBox = noteRect(shape.note, layout)
    if ((active || nominal) && labelBox.width >= 32 && layout.rowHeight >= 15) {
      ctx.fillStyle = '#663923'
      const y =
        active && shape.ribbons.length > 0 ? labelBox.y - 6 : labelBox.y + labelBox.height / 2
      ctx.fillText(midiToNoteLabel(shape.note.midi), labelBox.x + 5, y)
    }
  }
  ctx.restore()
}

function drawContour(
  ctx: CanvasRenderingContext2D,
  strokes: readonly PitchStroke[],
  color: string,
  weight: number,
  overview = false,
) {
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.strokeStyle = color
  ctx.fillStyle = color

  for (const { points, band } of strokes) {
    ctx.globalAlpha = overview ? (band === 'strong' ? 0.95 : 0.45) : band === 'strong' ? 1 : 0.53
    ctx.lineWidth = weight
    ctx.beginPath()
    if (points.length === 1) {
      ctx.arc(points[0].x, points[0].y, overview ? 0.9 : 1.7, 0, Math.PI * 2)
      ctx.fill()
      continue
    }
    ctx.moveTo(points[0].x, points[0].y)
    for (const point of points.slice(1)) ctx.lineTo(point.x, point.y)
    ctx.stroke()
  }
  ctx.restore()
}

export interface StudioRollLayers {
  reference: boolean
  execution: boolean
  diagnostics: boolean
}

export interface StudioRollSelection {
  startSeconds: number
  endSeconds: number
}

export interface StudioRollGap {
  startSeconds: number
  endSeconds: number
}

export interface StudioRollComparison {
  color: string
  segments: readonly PianoRollPitchSegment[]
  gaps: readonly StudioRollGap[]
}

/** Marca discreta de diagnóstico sob a nota; não substitui a nota da referência. */
export interface StudioRollDiagnostic {
  startSeconds: number
  endSeconds: number
  midi: number
  color: string
}

function drawSelection(
  ctx: CanvasRenderingContext2D,
  layout: PianoRollLayout,
  selection: StudioRollSelection | null,
  gaps: readonly StudioRollGap[],
) {
  if (!selection || selection.endSeconds <= selection.startSeconds) return
  const start = Math.max(selection.startSeconds, layout.startSeconds)
  const end = Math.min(selection.endSeconds, layout.endSeconds)
  if (end <= start) return
  const left = timeToX(start, layout)
  const right = timeToX(end, layout)
  const height = layout.plotBottom - layout.top
  ctx.save()
  ctx.fillStyle = 'rgba(0, 118, 111, .09)'
  ctx.fillRect(left, layout.top, right - left, height)
  ctx.fillStyle = 'rgba(111, 51, 37, .30)'
  for (const gap of gaps) {
    const gapStart = Math.max(start, gap.startSeconds)
    const gapEnd = Math.min(end, gap.endSeconds)
    if (gapEnd <= gapStart) continue
    const gapLeft = timeToX(gapStart, layout)
    const gapWidth = timeToX(gapEnd, layout) - gapLeft
    ctx.fillRect(gapLeft, layout.plotBottom - 5, gapWidth, 5)
  }
  ctx.strokeStyle = 'rgba(0, 118, 111, .55)'
  ctx.lineWidth = 1
  ctx.beginPath()
  ctx.moveTo(Math.round(left) + 0.5, layout.top)
  ctx.lineTo(Math.round(left) + 0.5, layout.plotBottom)
  ctx.moveTo(Math.round(right) - 0.5, layout.top)
  ctx.lineTo(Math.round(right) - 0.5, layout.plotBottom)
  ctx.stroke()
  ctx.restore()
}

export function drawStudioRoll(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  layout: PianoRollLayout,
  guide: readonly PitchStroke[],
  microphone: readonly PianoRollPitchSegment[],
  shapes: readonly EditorNoteShape[],
  selected: string | null,
  layers: StudioRollLayers = { reference: true, execution: true, diagnostics: true },
  selection: StudioRollSelection | null = null,
  gaps: readonly StudioRollGap[] = [],
  comparison: readonly StudioRollComparison[] = [],
  diagnostics: readonly StudioRollDiagnostic[] = [],
) {
  const ink = LIBRARY_GRID
  const { left, top, plotWidth, plotBottom, rowHeight, minMidi, maxMidi } = layout
  ctx.fillStyle = ink.ruler
  ctx.fillRect(0, 0, width, height)
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'

  for (let midi = maxMidi; midi >= minMidi; midi--) {
    const black = isBlackKey(midi)
    const octave = pitchClass(midi) === 0
    const center = midiToY(midi, layout)
    const edge = Math.round(center - rowHeight / 2)
    const nextEdge = Math.round(center + rowHeight / 2)
    ctx.fillStyle = black ? ink.blackLane : ink.whiteLane
    ctx.fillRect(left, edge, plotWidth, nextEdge - edge)
    ctx.fillStyle = octave ? ink.octaveLane : black ? ink.darkLabelLane : ink.labelLane
    ctx.fillRect(0, edge, left, nextEdge - edge)
    ctx.fillStyle = black ? ink.darkKey : ink.brightKey
    ctx.fillRect(0, edge + 1, black ? 6 : 9, Math.max(1, nextEdge - edge - 1))
    ctx.fillStyle = octave ? ink.octave : ink.grid
    ctx.fillRect(0, edge, width, 1)
    if (octave || rowHeight >= 12) {
      ctx.font = `${octave ? '650' : '500'} ${clamp(rowHeight - 3, 9, 12)}px system-ui, sans-serif`
      ctx.fillStyle = octave ? ink.strongLabel : ink.label
      ctx.fillText(midiToNoteLabel(midi), 19, center)
    }
  }

  const ticks = timeTicks(
    layout.startSeconds,
    layout.endSeconds,
    Math.max(2, Math.floor(plotWidth / 98)),
  )
  const majorStep = ticks.length > 1 ? ticks[1] - ticks[0] : 1
  ctx.font = '500 11px ui-monospace, Consolas, monospace'
  for (const seconds of ticks) {
    const x = Math.round(timeToX(seconds, layout))
    const minorX = Math.round(timeToX(seconds + majorStep / 2, layout))
    if (minorX < width) {
      ctx.fillStyle = ink.minor
      ctx.fillRect(minorX, top, 1, plotBottom - top)
    }
    ctx.fillStyle = ink.tick
    ctx.fillRect(x, top - 5, 1, plotBottom - top + 5)
    if (x < width - 44) {
      ctx.fillStyle = ink.label
      ctx.fillText(formatStudioTime(seconds, majorStep < 1), x + 7, top / 2)
    }
  }

  ctx.fillStyle = ink.octave
  ctx.fillRect(left - 1, 0, 1, height)
  ctx.fillRect(0, top - 1, width, 1)
  ctx.fillStyle = ink.label
  ctx.font = '600 10px system-ui, sans-serif'
  ctx.fillText('NOTAS', 15, top / 2)

  ctx.save()
  ctx.beginPath()
  ctx.rect(left, top, plotWidth, plotBottom - top)
  ctx.clip()
  drawSelection(ctx, layout, selection, gaps)
  const liveStrokes = buildPitchStrokes(microphone, layout)
  if (layers.reference) drawEditorNotes(ctx, shapes, layout, selected)
  // The microphone remains visible on both sides of an exactly overlapping reference.
  if (layers.execution) drawContour(ctx, liveStrokes, '#00766f', 3)
  comparison.forEach((item, index) => {
    drawContour(ctx, buildPitchStrokes(item.segments, layout), item.color, 2.2)
    // Lacunas são apenas marcas no rodapé; nenhum traço une os dois lados.
    const gapY = plotBottom - 4 - index * 3
    ctx.save()
    ctx.fillStyle = item.color
    for (const gap of item.gaps) {
      const gapLeft = timeToX(Math.max(gap.startSeconds, layout.startSeconds), layout)
      const gapRight = timeToX(Math.min(gap.endSeconds, layout.endSeconds), layout)
      if (gapRight > gapLeft) ctx.fillRect(gapLeft, gapY, gapRight - gapLeft, 2)
    }
    ctx.restore()
  })
  if (layers.reference) drawContour(ctx, guide, '#6f3325', 1.55)
  if (layers.diagnostics) {
    ctx.save()
    ctx.globalAlpha = 0.72
    for (const item of diagnostics) {
      const from = Math.max(item.startSeconds, layout.startSeconds)
      const to = Math.min(item.endSeconds, layout.endSeconds)
      if (to <= from) continue
      const x1 = timeToX(from, layout)
      const x2 = timeToX(to, layout)
      const y = midiToY(item.midi, layout) + rowHeight * 0.34
      ctx.fillStyle = item.color
      ctx.fillRect(x1, y, Math.max(2, x2 - x1), 2)
    }
    ctx.restore()
  }
  ctx.restore()
}

export function drawStudioOverview(
  ctx: CanvasRenderingContext2D,
  layout: PianoRollLayout,
  notes: readonly PianoRollNote[],
  guide: readonly PianoRollPitchSegment[],
) {
  ctx.clearRect(0, 0, layout.plotWidth, layout.plotHeight)
  ctx.save()
  ctx.globalAlpha = 0.5
  const color = '#995235'
  ctx.fillStyle = color
  for (const note of notes) {
    const box = noteRect(note, layout)
    ctx.fillRect(box.x, box.y, box.width, 2)
  }
  ctx.restore()
  drawContour(ctx, buildPitchStrokes(guide, layout), color, 1.2, true)
}
