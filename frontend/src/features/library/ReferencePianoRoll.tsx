import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import type { NoteVerdict } from '../../types/comparison'
import { VERDICT_LABELS } from './comparisonFormat'
import {
  TONE_STYLES,
  VERTICAL_ZOOM_OPTIONS,
  autoPitchRange,
  buildPitchSegments,
  buildPitchStrokes,
  clamp,
  clampPitchWindow,
  clampViewStart,
  createPianoRollLayout,
  defaultWindowSeconds,
  describePitch,
  fitPitchWindow,
  followPlayhead,
  formatRollTime,
  isBlackKey,
  midiToNoteLabel,
  midiToY,
  noteAtPoint,
  noteAtTime,
  noteRect,
  panPitchWindow,
  pitchAtTime,
  pitchClass,
  pitchWindowCenter,
  timeTicks,
  timeToX,
  trajectoryRangePitches,
  visibleNotes,
  xToTime,
  zoomOptions,
  zoomWindowStart,
  type PianoRollLayout,
  type PianoRollNote,
  type PianoRollPitchSample,
  type PianoRollRange,
  type PitchStroke,
} from './pianoRollModel'

interface ReferencePianoRollProps {
  notes: PianoRollNote[]
  durationSeconds: number
  trajectory?: readonly PianoRollPitchSample[]
  /** Camada de notas esperadas; quando presente, fica atrás das identificadas. */
  referenceNotes?: PianoRollNote[]
  audioSrc?: string
  height?: number
  showPlayer?: boolean
  playheadSeconds?: number | null
  emptyMessage?: string
  /** Converte o tempo do áudio local para a linha do tempo da referência. */
  audioOffsetSeconds?: number
  /** Tempo da referência usado para posicionar a janela inicial. */
  initialFocusSeconds?: number | null
  selectedNoteId?: string | null
  onSelectNote?: (note: PianoRollNote | null) => void
  trajectoryLabel?: string
}

const COLORS = {
  surface: '#15121f',
  row: '#181425',
  rowAlt: '#1c1829',
  blackKey: '#121019',
  grid: '#2a2439',
  octaveLine: '#3a3150',
  text: '#f2effa',
  muted: '#a79fc0',
  subtle: '#7a7194',
  playhead: '#4ade9c',
  pitch: '#8ce8ff',
  selection: '#ffffff',
}

const VERDICT_MARKERS: Partial<Record<NoteVerdict, string>> = {
  correct: '•',
  sharp: '↑',
  flat: '↓',
  octave: '8',
  wrong_note: '!',
  missed: '×',
  extra: '+',
}

const VERDICT_MARKER_COLORS: Partial<Record<NoteVerdict, string>> = {
  correct: '#a7f3d0',
  sharp: '#fde68a',
  flat: '#bfdbfe',
  octave: '#ddd6fe',
  wrong_note: '#fecdd3',
  missed: '#f0a3ae',
  extra: '#fed7aa',
}

const EMPTY_NOTES: PianoRollNote[] = []
const EMPTY_TRAJECTORY: PianoRollPitchSample[] = []

function drawPitchStrokes(ctx: CanvasRenderingContext2D, strokes: readonly PitchStroke[]): void {
  for (const stroke of strokes) {
    if (stroke.points.length === 0) continue
    const strong = stroke.band === 'strong'
    ctx.save()
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.strokeStyle = COLORS.pitch

    if (stroke.points.length === 1) {
      const point = stroke.points[0]
      ctx.globalAlpha = strong ? 0.9 : 0.45
      ctx.fillStyle = COLORS.pitch
      ctx.beginPath()
      ctx.arc(point.x, point.y, strong ? 1.6 : 1.1, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
      continue
    }

    // Halo discreto para destacar a voz sem competir com os blocos.
    if (strong) {
      ctx.globalAlpha = 0.14
      ctx.lineWidth = 4.5
      ctx.beginPath()
      stroke.points.forEach((point, index) => {
        if (index === 0) ctx.moveTo(point.x, point.y)
        else ctx.lineTo(point.x, point.y)
      })
      ctx.stroke()
    }

    ctx.globalAlpha = strong ? 0.95 : 0.42
    ctx.lineWidth = strong ? 1.7 : 1.1
    if (!strong) ctx.setLineDash([2.5, 3])
    ctx.beginPath()
    stroke.points.forEach((point, index) => {
      if (index === 0) ctx.moveTo(point.x, point.y)
      else ctx.lineTo(point.x, point.y)
    })
    ctx.stroke()
    ctx.restore()
  }
}

function drawVerdictMarker(
  ctx: CanvasRenderingContext2D,
  verdict: NoteVerdict | undefined,
  rect: { x: number; y: number; width: number; height: number },
): void {
  if (!verdict) return
  const color = VERDICT_MARKER_COLORS[verdict]
  if (!color) return

  // Em blocos estreitos, o contorno/estilo ainda diferencia; o glifo só entra
  // quando há espaço para não cobrir a identificação da nota.
  if (rect.width < 38 || rect.height < 8) {
    if (verdict === 'sharp') {
      ctx.save()
      ctx.fillStyle = color
      ctx.fillRect(rect.x, rect.y, rect.width, 2)
      ctx.restore()
    } else if (verdict === 'flat') {
      ctx.save()
      ctx.fillStyle = color
      ctx.fillRect(rect.x, rect.y + rect.height - 2, rect.width, 2)
      ctx.restore()
    }
    return
  }

  const marker = VERDICT_MARKERS[verdict]
  if (!marker) return
  ctx.save()
  ctx.fillStyle = color
  ctx.font = '700 9px system-ui, sans-serif'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.fillText(marker, rect.x + 5, rect.y + rect.height / 2)
  ctx.restore()
}

function drawNoteBlock(
  ctx: CanvasRenderingContext2D,
  note: PianoRollNote,
  layout: PianoRollLayout,
  selected: boolean,
): void {
  const rect = noteRect(note, layout)
  const isReference = note.layer === 'reference'
  const tone = isReference ? TONE_STYLES.reference : TONE_STYLES[note.tone ?? 'user']
  const radius = Math.min(4, rect.height / 2)

  ctx.save()
  ctx.fillStyle = tone.fill
  ctx.globalAlpha = isReference ? (note.verdict === 'missed' ? 0.04 : tone.alpha) : tone.alpha
  ctx.beginPath()
  ctx.roundRect(rect.x, rect.y, rect.width, rect.height, radius)
  ctx.fill()

  ctx.globalAlpha = isReference ? 0.9 : 0.95
  ctx.strokeStyle = tone.stroke
  ctx.lineWidth = isReference ? 1.4 : 1.1
  if (note.dashed) ctx.setLineDash([5, 3])
  else if (note.verdict === 'extra') ctx.setLineDash([2, 2])
  ctx.beginPath()
  ctx.roundRect(rect.x, rect.y, rect.width, rect.height, radius)
  ctx.stroke()
  ctx.setLineDash([])

  // Oitava errada ganha um segundo contorno, além da cor.
  if (note.verdict === 'octave' && rect.width > 10 && rect.height > 8) {
    ctx.globalAlpha = 0.75
    ctx.lineWidth = 1
    ctx.beginPath()
    ctx.roundRect(rect.x + 1.5, rect.y + 1.5, rect.width - 3, rect.height - 3, radius)
    ctx.stroke()
  }

  if (rect.width >= 26 && rect.height >= 9) {
    ctx.globalAlpha = 1
    ctx.fillStyle = COLORS.text
    ctx.font = '10px system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    const label = note.label ?? midiToNoteLabel(note.midi)
    ctx.fillText(label, rect.x + rect.width / 2, rect.y + rect.height / 2)
  }

  drawVerdictMarker(ctx, note.verdict, rect)

  if (selected) {
    ctx.globalAlpha = 1
    ctx.strokeStyle = COLORS.selection
    ctx.lineWidth = 2
    ctx.shadowColor = 'rgba(255, 255, 255, 0.55)'
    ctx.shadowBlur = 7
    ctx.beginPath()
    ctx.roundRect(rect.x - 1, rect.y - 1, rect.width + 2, rect.height + 2, radius + 1)
    ctx.stroke()
  }
  ctx.restore()
}

function drawPianoRoll(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  layout: PianoRollLayout,
  referenceNotes: readonly PianoRollNote[],
  notes: readonly PianoRollNote[],
  strokes: readonly PitchStroke[],
  playhead: number | null,
  selectedNoteId: string | null,
): void {
  const { left, top, plotWidth, plotHeight, plotBottom, gutterWidth, rowHeight, minMidi, maxMidi } =
    layout

  ctx.clearRect(0, 0, width, height)
  ctx.fillStyle = COLORS.surface
  ctx.fillRect(0, 0, width, height)

  for (let midi = maxMidi; midi >= minMidi; midi -= 1) {
    const y = midiToY(midi, layout) - rowHeight / 2
    const octave = Math.floor(midi / 12) - 1
    const rowColor = isBlackKey(midi)
      ? COLORS.blackKey
      : octave % 2 === 0
        ? COLORS.row
        : COLORS.rowAlt
    ctx.fillStyle = rowColor
    ctx.fillRect(left, y, plotWidth, rowHeight)
    ctx.fillRect(0, y, gutterWidth, rowHeight)
  }

  ctx.lineWidth = 1
  ctx.strokeStyle = COLORS.grid
  ctx.beginPath()
  for (let midi = minMidi; midi <= maxMidi; midi += 1) {
    if (pitchClass(midi) === 0) continue
    const y = midiToY(midi, layout) - rowHeight / 2
    ctx.moveTo(left, y)
    ctx.lineTo(left + plotWidth, y)
  }
  ctx.stroke()

  ctx.strokeStyle = COLORS.octaveLine
  ctx.beginPath()
  for (let midi = minMidi; midi <= maxMidi; midi += 1) {
    if (pitchClass(midi) !== 0) continue
    const y = midiToY(midi, layout) - rowHeight / 2
    ctx.moveTo(left, y)
    ctx.lineTo(left + plotWidth, y)
  }
  ctx.stroke()

  const ticks = timeTicks(layout.startSeconds, layout.endSeconds)
  ctx.strokeStyle = COLORS.grid
  ctx.beginPath()
  for (const tick of ticks) {
    const x = timeToX(tick, layout)
    ctx.moveTo(x, top)
    ctx.lineTo(x, plotBottom)
  }
  ctx.stroke()
  ctx.fillStyle = COLORS.subtle
  ctx.font = '10px system-ui, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'top'
  for (const tick of ticks) {
    ctx.fillText(formatRollTime(tick), timeToX(tick, layout), plotBottom + 5)
  }

  const inWindowReference = visibleNotes(referenceNotes, layout.startSeconds, layout.endSeconds)
  const inWindowExecution = visibleNotes(notes, layout.startSeconds, layout.endSeconds)
  ctx.save()
  ctx.beginPath()
  ctx.rect(left, top, plotWidth, plotHeight)
  ctx.clip()
  for (const note of inWindowReference) {
    drawNoteBlock(ctx, note, layout, note.id === selectedNoteId)
  }
  for (const note of inWindowExecution) {
    drawNoteBlock(ctx, note, layout, note.id === selectedNoteId)
  }
  if (strokes.length > 0) drawPitchStrokes(ctx, strokes)
  ctx.restore()

  if (playhead !== null && playhead >= layout.startSeconds && playhead <= layout.endSeconds) {
    const x = timeToX(playhead, layout)
    ctx.strokeStyle = COLORS.playhead
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(x, top)
    ctx.lineTo(x, plotBottom)
    ctx.stroke()
    ctx.fillStyle = COLORS.playhead
    ctx.beginPath()
    ctx.moveTo(x - 4, top - 1)
    ctx.lineTo(x + 4, top - 1)
    ctx.lineTo(x, top + 5)
    ctx.closePath()
    ctx.fill()
  }

  ctx.textAlign = 'right'
  ctx.textBaseline = 'middle'
  for (let midi = maxMidi; midi >= minMidi; midi -= 1) {
    const isC = pitchClass(midi) === 0
    if (!isC && rowHeight < 9) continue
    const y = midiToY(midi, layout)
    ctx.fillStyle = isC ? COLORS.text : isBlackKey(midi) ? COLORS.subtle : COLORS.muted
    ctx.font = `${isC ? 600 : 400} ${clamp(Math.round(rowHeight - 2), 8, 10)}px system-ui, sans-serif`
    ctx.fillText(midiToNoteLabel(midi), gutterWidth - 6, y)
  }

  ctx.strokeStyle = COLORS.octaveLine
  ctx.beginPath()
  ctx.moveTo(gutterWidth, top)
  ctx.lineTo(gutterWidth, plotBottom)
  ctx.stroke()
}

function zoomLabel(value: number, durationSeconds: number): string {
  if (Math.abs(value - durationSeconds) < 1e-6) return 'Tudo'
  return `${Math.round(value)} s`
}

function formatFrequency(value: number): string {
  return value.toLocaleString('pt-BR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })
}

function formatCents(value: number): string {
  const rounded = Math.round(value)
  return `${rounded >= 0 ? '+' : ''}${rounded} cents`
}

export function ReferencePianoRoll({
  notes,
  durationSeconds,
  trajectory = EMPTY_TRAJECTORY,
  referenceNotes = EMPTY_NOTES,
  audioSrc,
  height = 240,
  showPlayer = true,
  playheadSeconds = null,
  emptyMessage = 'Ainda não há notas para exibir no piano roll.',
  audioOffsetSeconds = 0,
  initialFocusSeconds = null,
  selectedNoteId = null,
  onSelectNote,
  trajectoryLabel = 'Trajetória',
}: ReferencePianoRollProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const layoutRef = useRef<PianoRollLayout | null>(null)
  const safeDuration = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 1
  const initialWindow = defaultWindowSeconds(safeDuration)
  const initialView =
    initialFocusSeconds !== null && Number.isFinite(initialFocusSeconds)
      ? clampViewStart(
          initialFocusSeconds - Math.min(2, initialWindow / 4),
          initialWindow,
          safeDuration,
        )
      : 0

  const [canvasWidth, setCanvasWidth] = useState(0)
  const [windowSeconds, setWindowSeconds] = useState(initialWindow)
  const [viewStart, setViewStart] = useState(initialView)
  const [playhead, setPlayhead] = useState(initialView)
  const [verticalSpan, setVerticalSpan] = useState<number | null>(null)
  const [pitchWindow, setPitchWindow] = useState<PianoRollRange | null>(null)

  const effectiveWindow = clamp(windowSeconds, 0.5, safeDuration)
  const segments = useMemo(() => buildPitchSegments(trajectory), [trajectory])
  const autoBounds = useMemo(
    () => autoPitchRange([...referenceNotes, ...notes], trajectoryRangePitches(segments)),
    [referenceNotes, notes, segments],
  )
  const range = useMemo(
    () => (pitchWindow === null ? autoBounds : clampPitchWindow(pitchWindow, autoBounds)),
    [pitchWindow, autoBounds],
  )
  const options = useMemo(() => zoomOptions(safeDuration), [safeDuration])
  const maxStart = Math.max(0, safeDuration - effectiveWindow)
  const offset = Number.isFinite(audioOffsetSeconds) ? audioOffsetSeconds : 0
  const displayedPlayhead = playheadSeconds ?? (audioSrc && showPlayer ? playhead : null)

  const layout = useMemo(() => {
    const width = canvasWidth
    if (width <= 0) return null
    return createPianoRollLayout(width, height, viewStart, viewStart + effectiveWindow, range)
  }, [canvasWidth, height, viewStart, effectiveWindow, range])

  // A geometria da trajetória só é recalculada quando a janela muda, não a
  // cada frame do playhead.
  const strokes = useMemo(
    () => (layout ? buildPitchStrokes(segments, layout) : []),
    [segments, layout],
  )

  const reading = useMemo(() => {
    if (displayedPlayhead === null) return null
    const point = pitchAtTime(segments, displayedPlayhead)
    return point === null ? null : describePitch(point)
  }, [segments, displayedPlayhead])

  const playheadPitch = useMemo(() => {
    if (displayedPlayhead === null) return null
    return pitchAtTime(segments, displayedPlayhead)?.pitch ?? null
  }, [segments, displayedPlayhead])

  const referenceReading = useMemo(
    () => (displayedPlayhead === null ? null : noteAtTime(referenceNotes, displayedPlayhead)),
    [referenceNotes, displayedPlayhead],
  )

  const verticalZoomId =
    VERTICAL_ZOOM_OPTIONS.find((option) => option.semitones === verticalSpan)?.id ?? 'all'

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0]
      if (entry) setCanvasWidth(entry.contentRect.width)
    })
    observer.observe(canvas)
    setCanvasWidth(canvas.clientWidth)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const audio = audioRef.current
    if (!audio) return
    let frame = 0
    const update = () => {
      const referenceTime = audio.currentTime - offset
      setPlayhead(referenceTime)
      setViewStart((previous) =>
        followPlayhead(previous, effectiveWindow, referenceTime, safeDuration),
      )
    }
    const loop = () => {
      update()
      frame = requestAnimationFrame(loop)
    }
    const onPlay = () => {
      cancelAnimationFrame(frame)
      loop()
    }
    const onPause = () => {
      cancelAnimationFrame(frame)
      frame = 0
      update()
    }
    const onSeek = () => update()
    audio.addEventListener('play', onPlay)
    audio.addEventListener('pause', onPause)
    audio.addEventListener('seeked', onSeek)
    audio.addEventListener('timeupdate', onSeek)
    return () => {
      cancelAnimationFrame(frame)
      audio.removeEventListener('play', onPlay)
      audio.removeEventListener('pause', onPause)
      audio.removeEventListener('seeked', onSeek)
      audio.removeEventListener('timeupdate', onSeek)
    }
  }, [effectiveWindow, safeDuration, audioSrc, offset])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !layout) return
    const width = canvasWidth || canvas.clientWidth
    if (width <= 0) return
    const dpr = window.devicePixelRatio || 1
    canvas.width = Math.max(1, Math.round(width * dpr))
    canvas.height = Math.max(1, Math.round(height * dpr))
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    layoutRef.current = layout
    drawPianoRoll(
      ctx,
      width,
      height,
      layout,
      referenceNotes,
      notes,
      strokes,
      displayedPlayhead,
      selectedNoteId,
    )
  }, [
    canvasWidth,
    referenceNotes,
    notes,
    strokes,
    layout,
    displayedPlayhead,
    height,
    selectedNoteId,
  ])

  function seek(event: MouseEvent<HTMLCanvasElement>) {
    const audio = audioRef.current
    const layout = layoutRef.current
    if (!layout) return
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - rect.left
    if (x < layout.left || x > layout.left + layout.plotWidth) return
    const seconds = clamp(xToTime(x, layout), 0, safeDuration)
    if (!audio) {
      setPlayhead(seconds)
      return
    }
    const audioDuration =
      Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null
    const target =
      audioDuration === null ? seconds + offset : clamp(seconds + offset, 0, audioDuration)
    audio.currentTime = target
    setPlayhead(target - offset)
  }

  function handleClick(event: MouseEvent<HTMLCanvasElement>) {
    const layout = layoutRef.current
    if (onSelectNote && layout) {
      const rect = event.currentTarget.getBoundingClientRect()
      const x = event.clientX - rect.left
      const y = event.clientY - rect.top
      const visibleExecution = visibleNotes(notes, layout.startSeconds, layout.endSeconds)
      const visibleReference = visibleNotes(referenceNotes, layout.startSeconds, layout.endSeconds)
      const hit =
        noteAtPoint(visibleExecution, layout, x, y) ?? noteAtPoint(visibleReference, layout, x, y)
      if (hit) {
        onSelectNote(hit)
        return
      }
      if (selectedNoteId !== null) onSelectNote(null)
    }
    seek(event)
  }

  function changeVerticalZoom(id: string) {
    const option = VERTICAL_ZOOM_OPTIONS.find((item) => item.id === id) ?? VERTICAL_ZOOM_OPTIONS[0]
    const selectedNote =
      selectedNoteId === null
        ? null
        : ([...notes, ...referenceNotes].find((note) => note.id === selectedNoteId) ?? null)
    const focus = selectedNote?.midi ?? playheadPitch ?? pitchWindowCenter(range)
    setVerticalSpan(option.semitones)
    setPitchWindow(
      option.semitones === null ? null : fitPitchWindow(focus, option.semitones, autoBounds),
    )
  }

  function fitVertical() {
    setVerticalSpan(null)
    setPitchWindow(null)
  }

  const rangeSize = range.maxMidi - range.minMidi + 1
  const boundsSize = autoBounds.maxMidi - autoBounds.minMidi + 1
  const hasLayers = notes.length > 0 || referenceNotes.length > 0 || segments.length > 0

  return (
    <div className="piano-roll">
      {audioSrc && showPlayer && (
        <audio
          ref={audioRef}
          className="piano-roll__audio"
          controls
          preload="metadata"
          src={audioSrc}
        >
          Seu navegador não oferece reprodução de áudio.
        </audio>
      )}

      <div className="piano-roll__canvas-wrap">
        <canvas
          ref={canvasRef}
          className={`piano-roll__canvas${onSelectNote ? ' piano-roll__canvas--selectable' : ''}`}
          style={{ height }}
          onClick={handleClick}
          role="img"
          aria-label="Piano roll com notas de referência, notas identificadas e trajetória vocal"
        />
        {!hasLayers && <p className="piano-roll__empty">{emptyMessage}</p>}
        {displayedPlayhead !== null && hasLayers && (
          <div className="piano-roll__readout" aria-live="off">
            <div className="piano-roll__readout-line">
              {reading ? (
                <>
                  <span className="piano-roll__readout-scope">{trajectoryLabel}</span>
                  <span className="piano-roll__readout-note">{reading.label}</span>
                  <span className="piano-roll__readout-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="piano-roll__readout-value">
                    {formatFrequency(reading.frequencyHz)} Hz
                  </span>
                  <span className="piano-roll__readout-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="piano-roll__readout-value">{formatCents(reading.cents)}</span>
                  <span
                    className="piano-roll__readout-confidence"
                    title="Confiança do estimador de pitch"
                  >
                    <span className="piano-roll__confidence-track" aria-hidden="true">
                      <span
                        className="piano-roll__confidence-fill"
                        style={{ width: `${Math.round(reading.confidence * 100)}%` }}
                      />
                    </span>
                    {Math.round(reading.confidence * 100)}%
                  </span>
                </>
              ) : (
                <span className="piano-roll__readout-empty">Sem pitch detectado</span>
              )}
            </div>
            {referenceReading && (
              <div className="piano-roll__readout-line piano-roll__readout-line--reference">
                <span className="piano-roll__readout-scope">Referência</span>
                <span className="piano-roll__readout-reference-note">
                  {referenceReading.label ?? midiToNoteLabel(referenceReading.midi)}
                </span>
                {referenceReading.verdict && (
                  <span className="piano-roll__readout-verdict">
                    {VERDICT_LABELS[referenceReading.verdict]}
                  </span>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {hasLayers && (
        <ul className="piano-roll__layer-legend" aria-label="Legenda das camadas do piano roll">
          {referenceNotes.length > 0 && (
            <li>
              <span className="piano-roll__legend-reference" aria-hidden="true" />
              Notas de referência
            </li>
          )}
          {notes.length > 0 && (
            <li>
              <span className="piano-roll__legend-block" aria-hidden="true" />
              Notas identificadas
            </li>
          )}
          {segments.length > 0 && (
            <>
              <li>
                <span className="piano-roll__legend-line" aria-hidden="true" />
                {trajectoryLabel}
              </li>
              <li>
                <span
                  className="piano-roll__legend-line piano-roll__legend-line--weak"
                  aria-hidden="true"
                />
                Baixa confiança
              </li>
            </>
          )}
        </ul>
      )}

      <div className="piano-roll__controls">
        <label className="piano-roll__zoom">
          <span>Tempo</span>
          <select
            value={String(effectiveWindow)}
            onChange={(event) => {
              const next = Number(event.currentTarget.value)
              const focus =
                displayedPlayhead !== null &&
                displayedPlayhead >= viewStart &&
                displayedPlayhead <= viewStart + effectiveWindow
                  ? displayedPlayhead
                  : null
              setWindowSeconds(next)
              setViewStart(zoomWindowStart(viewStart, effectiveWindow, next, focus, safeDuration))
            }}
          >
            {options.map((value) => (
              <option key={value} value={String(value)}>
                {zoomLabel(value, safeDuration)}
              </option>
            ))}
          </select>
        </label>
        <label className="piano-roll__zoom">
          <span>Escala</span>
          <select
            value={verticalZoomId}
            onChange={(event) => changeVerticalZoom(event.currentTarget.value)}
          >
            {VERTICAL_ZOOM_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="button button--ghost button--small" onClick={fitVertical}>
          Enquadrar
        </button>
        {rangeSize < boundsSize && (
          <input
            type="range"
            className="piano-roll__pitch-scroll"
            min={autoBounds.minMidi}
            max={autoBounds.maxMidi - rangeSize + 1}
            step={1}
            value={range.minMidi}
            onChange={(event) =>
              setPitchWindow(
                panPitchWindow(
                  range,
                  Number(event.currentTarget.value) - range.minMidi,
                  autoBounds,
                ),
              )
            }
            aria-label="Região vertical do piano roll"
          />
        )}
        <input
          type="range"
          className="piano-roll__scroll"
          min={0}
          max={maxStart}
          step={Math.max(0.01, effectiveWindow / 500)}
          value={viewStart}
          onChange={(event) => setViewStart(Number(event.currentTarget.value))}
          disabled={maxStart <= 0}
          aria-label="Trecho visível do piano roll"
        />
        <span className="piano-roll__window">
          {formatRollTime(viewStart)} – {formatRollTime(viewStart + effectiveWindow)}
        </span>
      </div>
    </div>
  )
}
