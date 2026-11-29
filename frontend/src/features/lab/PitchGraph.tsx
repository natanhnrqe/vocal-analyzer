import { useEffect, useId, useRef, useState } from 'react'
import type { PitchAnalysis } from '../../types/analysis'

const tickFormat = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 })
const compactFormat = new Intl.NumberFormat('pt-BR', { notation: 'compact' })
const CHART_HEIGHT = 265
const LEFT = 64
const RIGHT = 20
const TOP = 28
const BOTTOM = 204

function formatTick(value: number): string {
  return value < 10_000 ? tickFormat.format(value) : compactFormat.format(value)
}

interface PitchGraphProps {
  analysis: PitchAnalysis
  referenceHz: number | null
}

export function PitchGraph({ analysis, referenceHz }: PitchGraphProps) {
  const titleId = useId()
  const descriptionId = useId()
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(520)

  useEffect(() => {
    const element = container.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.max(230, Math.floor(entry.contentRect.width)))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const frequencies = analysis.frames.flatMap((frame) => (frame.voiced ? [frame.frequencyHz] : []))
  if (referenceHz !== null) frequencies.push(referenceHz)
  const lowest = frequencies.length ? Math.min(...frequencies) : 0
  const fmax = analysis.algorithm.parameters.fmax_hz
  const highest = frequencies.length
    ? Math.max(...frequencies)
    : typeof fmax === 'number'
      ? fmax
      : 1
  const padding = Math.max(5, (highest - lowest) * 0.1, highest * 0.025)
  const minHz = Math.max(0, lowest - padding)
  const maxHz = Math.min(Number.MAX_VALUE, highest + padding)
  const rightEdge = width - RIGHT
  const plotWidth = rightEdge - LEFT
  const timeX = (time: number) => LEFT + (time / analysis.durationSeconds) * plotWidth
  const frequencyY = (frequency: number) =>
    BOTTOM - ((frequency - minHz) / (maxHz - minHz)) * (BOTTOM - TOP)
  const voiced: string[] = []
  const unvoiced: string[] = []
  const isolated: { x: number; y: number }[] = []

  analysis.frames.forEach((frame, index) => {
    const x = timeX(frame.timeSeconds)
    if (frame.voiced) {
      const y = frequencyY(frame.frequencyHz)
      const previousVoiced = analysis.frames[index - 1]?.voiced
      const nextVoiced = analysis.frames[index + 1]?.voiced
      if (previousVoiced || nextVoiced) voiced.push(`${previousVoiced ? 'L' : 'M'}${x},${y}`)
      else isolated.push({ x, y })
    } else {
      unvoiced.push(`M${x},${BOTTOM + 5}v5`)
    }
  })

  return (
    <figure className="lab-figure">
      <div className="lab-chart" ref={container}>
        <svg
          viewBox={`0 0 ${width} ${CHART_HEIGHT}`}
          role="img"
          aria-labelledby={`${titleId} ${descriptionId}`}
        >
          <title id={titleId}>Evolução do pitch</title>
          <desc id={descriptionId}>
            Frequência em hertz ao longo do tempo. Marcas abaixo do gráfico indicam frames sem
            vozeamento.
          </desc>
          <text x={LEFT} y={15}>
            Frequência (Hz)
          </text>
          {[0, 0.25, 0.5, 0.75, 1].map((fraction) => {
            const frequency = minHz + (maxHz - minHz) * fraction
            const y = frequencyY(frequency)
            return (
              <g key={fraction}>
                <line className="lab-grid-line" x1={LEFT} x2={rightEdge} y1={y} y2={y} />
                <text x={LEFT - 8} y={y + 4} textAnchor="end">
                  {formatTick(frequency)}
                </text>
              </g>
            )
          })}
          {[0, 0.25, 0.5, 0.75, 1].map((fraction) => (
            <text
              key={fraction}
              x={LEFT + plotWidth * fraction}
              y={BOTTOM + 26}
              textAnchor="middle"
            >
              {formatTick(analysis.durationSeconds * fraction)}
            </text>
          ))}
          <text x={LEFT + plotWidth / 2} y={BOTTOM + 49} textAnchor="middle">
            Tempo (s)
          </text>
          {referenceHz !== null && (
            <line
              className="lab-reference-line"
              x1={LEFT}
              x2={rightEdge}
              y1={frequencyY(referenceHz)}
              y2={frequencyY(referenceHz)}
            />
          )}
          <path className="lab-unvoiced-line" d={unvoiced.join(' ')} />
          <path className="lab-pitch-line" d={voiced.join(' ')} />
          {isolated.map(({ x, y }) => (
            <circle className="lab-pitch-point" key={x} cx={x} cy={y} r={2.5} />
          ))}
        </svg>
      </div>
      <figcaption className="lab-legend">
        <span>
          <i className="lab-key-pitch" aria-hidden="true" /> F0 estimada
        </span>
        {referenceHz !== null && (
          <span>
            <i className="lab-key-reference" aria-hidden="true" /> Referência
          </span>
        )}
        <span>
          <i className="lab-key-unvoiced" aria-hidden="true" /> Sem vozeamento
        </span>
      </figcaption>
    </figure>
  )
}
