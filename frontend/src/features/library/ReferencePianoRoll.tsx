import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import {
  TONE_STYLES,
  buildPitchSegments,
  buildPitchStrokes,
  clamp,
  clampViewStart,
  createPianoRollLayout,
  defaultWindowSeconds,
  describePitch,
  followPlayhead,
  formatRollTime,
  isBlackKey,
  midiToNoteLabel,
  midiToY,
  pitchAtTime,
  pitchClass,
  rollRange,
  timeTicks,
  timeToX,
  trajectoryRangePitches,
  visibleNotes,
  xToTime,
  zoomOptions,
  type PianoRollLayout,
  type PianoRollNote,
  type PianoRollPitchSample,
  type PitchStroke,
} from './pianoRollModel'

interface ReferencePianoRollProps {
  notes: PianoRollNote[]
  durationSeconds: number
  trajectory?: readonly PianoRollPitchSample[]
  audioSrc?: string
  height?: number
  showPlayer?: boolean
  playheadSeconds?: number | null
  emptyMessage?: string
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
}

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

function drawPianoRoll(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  layout: PianoRollLayout,
  notes: PianoRollNote[],
  strokes: readonly PitchStroke[],
  playhead: number | null,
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

  const inWindow = visibleNotes(notes, layout.startSeconds, layout.endSeconds)
  ctx.save()
  ctx.beginPath()
  ctx.rect(left, top, plotWidth, plotHeight)
  ctx.clip()
  for (const note of inWindow) {
    const from = timeToX(Math.max(note.startSeconds, layout.startSeconds), layout)
    const to = timeToX(Math.min(note.endSeconds, layout.endSeconds), layout)
    const blockWidth = Math.max(2, to - from)
    const blockHeight = Math.max(3, rowHeight * 0.68)
    const y = midiToY(note.midi, layout) - blockHeight / 2
    const radius = Math.min(4, blockHeight / 2)
    const tone = TONE_STYLES[note.tone ?? 'reference']

    ctx.save()
    ctx.globalAlpha = tone.alpha
    ctx.fillStyle = tone.fill
    ctx.beginPath()
    ctx.roundRect(from, y, blockWidth, blockHeight, radius)
    ctx.fill()
    ctx.globalAlpha = 0.95
    ctx.strokeStyle = tone.stroke
    ctx.lineWidth = 1
    if (note.dashed) ctx.setLineDash([4, 3])
    ctx.stroke()
    ctx.setLineDash([])

    if (blockWidth >= 28 && blockHeight >= 10) {
      ctx.fillStyle = COLORS.text
      ctx.font = `10px system-ui, sans-serif`
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      const label = note.label ?? midiToNoteLabel(note.midi)
      ctx.fillText(label, from + blockWidth / 2, y + blockHeight / 2)
    }
    ctx.restore()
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
  trajectory = [],
  audioSrc,
  height = 240,
  showPlayer = true,
  playheadSeconds = null,
  emptyMessage = 'Ainda não há notas para exibir no piano roll.',
}: ReferencePianoRollProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const layoutRef = useRef<PianoRollLayout | null>(null)
  const [canvasWidth, setCanvasWidth] = useState(0)
  const [windowSeconds, setWindowSeconds] = useState(() => defaultWindowSeconds(durationSeconds))
  const [viewStart, setViewStart] = useState(0)
  const [playhead, setPlayhead] = useState(0)

  const safeDuration = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : 1
  const effectiveWindow = clamp(windowSeconds, 0.5, safeDuration)
  const segments = useMemo(() => buildPitchSegments(trajectory), [trajectory])
  const range = useMemo(() => rollRange(notes, trajectoryRangePitches(segments)), [notes, segments])
  const options = useMemo(() => zoomOptions(safeDuration), [safeDuration])
  const maxStart = Math.max(0, safeDuration - effectiveWindow)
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
      setPlayhead(audio.currentTime)
      setViewStart((previous) =>
        followPlayhead(previous, effectiveWindow, audio.currentTime, safeDuration),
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
  }, [effectiveWindow, safeDuration, audioSrc])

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
    drawPianoRoll(ctx, width, height, layout, notes, strokes, displayedPlayhead)
  }, [canvasWidth, notes, strokes, layout, displayedPlayhead, height])

  function seek(event: MouseEvent<HTMLCanvasElement>) {
    const audio = audioRef.current
    const layout = layoutRef.current
    if (!audio || !layout) return
    const rect = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - rect.left
    if (x < layout.left || x > layout.left + layout.plotWidth) return
    const seconds = clamp(xToTime(x, layout), 0, safeDuration)
    audio.currentTime = seconds
    setPlayhead(seconds)
  }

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
          className="piano-roll__canvas"
          style={{ height }}
          onClick={seek}
          role="img"
          aria-label="Piano roll com a trajetória vocal e as notas identificadas da referência"
        />
        {notes.length === 0 && segments.length === 0 && (
          <p className="piano-roll__empty">{emptyMessage}</p>
        )}
        {displayedPlayhead !== null && segments.length > 0 && (
          <div className="piano-roll__readout" aria-live="off">
            {reading ? (
              <>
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
        )}
      </div>

      {segments.length > 0 && (
        <ul className="piano-roll__layer-legend" aria-label="Legenda das camadas do piano roll">
          <li>
            <span className="piano-roll__legend-block" aria-hidden="true" />
            Notas identificadas
          </li>
          <li>
            <span className="piano-roll__legend-line" aria-hidden="true" />
            Trajetória vocal
          </li>
          <li>
            <span
              className="piano-roll__legend-line piano-roll__legend-line--weak"
              aria-hidden="true"
            />
            Baixa confiança
          </li>
        </ul>
      )}

      <div className="piano-roll__controls">
        <label className="piano-roll__zoom">
          <span>Zoom</span>
          <select
            value={String(effectiveWindow)}
            onChange={(event) => {
              const next = Number(event.currentTarget.value)
              setWindowSeconds(next)
              setViewStart((previous) => clampViewStart(previous, next, safeDuration))
            }}
          >
            {options.map((value) => (
              <option key={value} value={String(value)}>
                {zoomLabel(value, safeDuration)}
              </option>
            ))}
          </select>
        </label>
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
