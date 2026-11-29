import { useEffect, useRef } from 'react'
import type { LiveHistory } from '../../audio/live/history'
import { drawLiveChart } from './plot'

interface LiveChartProps {
  history: LiveHistory
  timeSeconds: () => number
  active: boolean
  maxHz: number
}

export function LiveChart({ history, timeSeconds, active, maxHz }: LiveChartProps) {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const element = canvas.current
    const ctx = element?.getContext('2d')
    if (!element || !ctx) return
    const style = getComputedStyle(element)
    const theme = {
      text: style.getPropertyValue('--color-text-muted'),
      grid: style.getPropertyValue('--color-border'),
      pitch: style.getPropertyValue('--color-accent'),
      quiet: style.getPropertyValue('--color-text-subtle'),
      uncertain: style.getPropertyValue('--color-neutral'),
      gap: style.getPropertyValue('--color-negative'),
    }

    let request: number
    let width = 0
    let height = 0
    function draw() {
      if (width > 0) {
        drawLiveChart(ctx!, width, height, timeSeconds(), maxHz, history.events, active, theme)
      }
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
  }, [history, timeSeconds, active, maxHz])

  return (
    <figure className="live-figure">
      <canvas
        ref={canvas}
        className="live-chart"
        role="img"
        aria-label="Histórico de afinação em escala logarítmica nos últimos dez segundos"
      />
      <figcaption className="live-legend">
        <span className="live-key-pitch">Pitch detectado</span>
        <span className="live-key-quiet">Silêncio</span>
        <span className="live-key-uncertain">Pitch incerto</span>
        <span className="live-key-gap">Falha na captura</span>
      </figcaption>
    </figure>
  )
}
