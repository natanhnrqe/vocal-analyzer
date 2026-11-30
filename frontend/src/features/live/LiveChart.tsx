import { useEffect, useRef } from 'react'
import type { LiveHistory } from '../../audio/live/history'
import { segmentLiveNotes, type SegmentedNote } from '../../audio/live/noteSegmentation'
import type { PitchPresentation } from '../../audio/live/pitchPresentation'
import {
  drawPianoRoll,
  followPitchWindow,
  frequencyToMidi,
  pitchBoundsForMaxHz,
  type PianoRollTheme,
  type PitchBounds,
} from './pianoRoll'

interface LiveChartProps {
  history: LiveHistory
  presentation: PitchPresentation
  timeSeconds: () => number
  active: boolean
  maxHz: number
  verticalSpan: number | null
  showNotes: boolean
}

export function LiveChart({
  history,
  presentation,
  timeSeconds,
  active,
  maxHz,
  verticalSpan,
  showNotes,
}: LiveChartProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const presentationRef = useRef(presentation)
  useEffect(() => {
    presentationRef.current = presentation
  }, [presentation])

  useEffect(() => {
    const element = canvas.current
    const ctx = element?.getContext('2d')
    if (!element || !ctx) return
    const style = getComputedStyle(element)
    const theme: PianoRollTheme = {
      surface: style.getPropertyValue('--color-surface'),
      row: style.getPropertyValue('--color-surface'),
      rowAlt: style.getPropertyValue('--color-surface-raised'),
      blackKey: style.getPropertyValue('--color-bg'),
      grid: style.getPropertyValue('--color-border'),
      octaveLine: style.getPropertyValue('--color-border-strong'),
      text: style.getPropertyValue('--color-text'),
      textMuted: style.getPropertyValue('--color-text-muted'),
      textSubtle: style.getPropertyValue('--color-text-subtle'),
      pitch: style.getPropertyValue('--color-accent'),
      note: style.getPropertyValue('--color-accent'),
      retained: style.getPropertyValue('--color-neutral'),
      quiet: style.getPropertyValue('--color-text-subtle'),
      uncertain: style.getPropertyValue('--color-neutral'),
      gap: style.getPropertyValue('--color-negative'),
      playhead: style.getPropertyValue('--color-positive'),
    }
    const bounds = pitchBoundsForMaxHz(maxHz)
    let visibleWindow: PitchBounds | null = null
    let request: number
    let width = 0
    let height = 0
    let notesCache: { key: string; notes: SegmentedNote[] } = { key: '', notes: [] }

    function draw() {
      if (width <= 0) return
      const now = timeSeconds()
      const frequency = presentationRef.current.frequencyHz
      const focus = frequency === null ? null : frequencyToMidi(frequency)
      visibleWindow = followPitchWindow(visibleWindow, focus, verticalSpan, bounds)
      // Segmentar a cada quadro seria desperdício: o histórico só muda quando
      // chega um lote e a nota provisória só precisa de ~50 ms de resolução.
      const cacheKey = showNotes ? `${history.events.length}:${Math.floor(now / 0.05)}` : ''
      if (showNotes && cacheKey !== notesCache.key) {
        notesCache = { key: cacheKey, notes: segmentLiveNotes(history.events, now) }
      }
      drawPianoRoll(
        ctx!,
        width,
        height,
        {
          now,
          window: visibleWindow,
          events: history.events,
          notes: showNotes ? notesCache.notes : [],
          presentation: presentationRef.current,
          active,
        },
        theme,
      )
    }
    function resize() {
      width = element!.clientWidth
      height = element!.clientHeight
      const ratio = Math.min(window.devicePixelRatio || 1, 2)
      element!.width = Math.round(width * ratio)
      element!.height = Math.round(height * ratio)
      ctx!.setTransform(ratio, 0, 0, ratio, 0, 0)
      draw()
    }
    function animate() {
      draw()
      request = requestAnimationFrame(animate)
    }

    const observer = new ResizeObserver(resize)
    observer.observe(element)
    resize()
    if (active) request = requestAnimationFrame(animate)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(request)
    }
  }, [history, timeSeconds, active, maxHz, verticalSpan, showNotes])

  return (
    <figure className="live-figure">
      <canvas
        ref={canvas}
        className="live-chart"
        role="img"
        aria-label="Piano roll com a trajetória de afinação e as notas segmentadas dos últimos dez segundos"
      />
      <figcaption className="live-legend">
        <span className="live-key-pitch">Pitch detectado</span>
        {showNotes && <span className="live-key-note">Notas segmentadas</span>}
        <span className="live-key-retained">Pitch retido</span>
        <span className="live-key-quiet">Silêncio</span>
        <span className="live-key-uncertain">Pitch incerto</span>
        <span className="live-key-gap">Falha na captura</span>
      </figcaption>
    </figure>
  )
}
