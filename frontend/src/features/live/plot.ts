import { eventEnd } from '../../audio/live/history.ts'
import {
  HISTORY_SECONDS,
  LIVE_MIN_HZ,
  STALE_PITCH_SECONDS,
  type LiveEvent,
} from '../../audio/live/protocol.ts'

const TICKS = [
  [82.4069, 'E2'],
  [110, 'A2'],
  [220, 'A3'],
  [440, 'A4'],
  [880, 'A5'],
] as const

interface PlotTheme {
  text: string
  grid: string
  pitch: string
  quiet: string
  uncertain: string
  gap: string
}

export function drawLiveChart(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  now: number,
  maxHz: number,
  events: LiveEvent[],
  active: boolean,
  theme: PlotTheme,
) {
  const left = 50
  const right = width - 12
  const top = 14
  const bottom = height - 52
  const statusTop = bottom + 7
  const plotWidth = right - left
  const start = now - HISTORY_SECONDS
  const timeX = (time: number) => left + ((time - start) / HISTORY_SECONDS) * plotWidth
  const pitchY = (hz: number) =>
    bottom - (Math.log2(hz / LIVE_MIN_HZ) / Math.log2(maxHz / LIVE_MIN_HZ)) * (bottom - top)

  ctx.clearRect(0, 0, width, height)
  ctx.font = '12px system-ui, sans-serif'
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'right'
  ctx.strokeStyle = theme.grid
  ctx.fillStyle = theme.text
  ctx.lineWidth = 1
  ctx.lineCap = 'butt'
  ctx.beginPath()
  for (const [hz, label] of TICKS) {
    const y = pitchY(hz)
    ctx.moveTo(left, y)
    ctx.lineTo(right, y)
    ctx.fillText(label, left - 9, y)
  }
  ctx.textAlign = 'center'
  for (let seconds = 10; seconds >= 0; seconds -= 2) {
    const x = timeX(now - seconds)
    ctx.moveTo(x, top)
    ctx.lineTo(x, bottom)
    ctx.fillText(seconds ? '−' + seconds + ' s' : '0 s', x, statusTop + 19)
  }
  ctx.stroke()

  ctx.save()
  ctx.beginPath()
  ctx.rect(left, top, plotWidth, statusTop + 7 - top)
  ctx.clip()

  for (const event of events) {
    if (event.type === 'gap') {
      paintGap(event.startSeconds, event.endSeconds)
    } else if (event.state !== 'tracking') {
      ctx.fillStyle = event.state === 'quiet' ? theme.quiet : theme.uncertain
      ctx.fillRect(timeX(event.frame.timeSeconds) - 0.75, statusTop, 1.5, 6)
    }
  }
  const latest = events.at(-1)
  const end = latest ? eventEnd(latest) : 0
  if (active && now - end >= STALE_PITCH_SECONDS) paintGap(end, now)

  ctx.strokeStyle = theme.pitch
  ctx.lineWidth = 2
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.beginPath()
  let prior: number | null = null
  for (const event of events) {
    if (event.type === 'gap' || !event.frame.voiced) {
      prior = null
      continue
    }
    const { timeSeconds, frequencyHz } = event.frame
    const x = timeX(timeSeconds)
    const y = pitchY(frequencyHz)
    if (prior === null || timeSeconds - prior > 0.02) {
      ctx.moveTo(x, y)
      ctx.lineTo(x + 0.01, y)
    } else {
      ctx.lineTo(x, y)
    }
    prior = timeSeconds
  }
  ctx.stroke()
  ctx.restore()

  function paintGap(from: number, to: number) {
    const x = timeX(from)
    ctx.fillStyle = theme.gap
    ctx.fillRect(x, statusTop, timeX(to) - x, 6)
    ctx.globalAlpha = 0.13
    ctx.fillRect(x, top, timeX(to) - x, bottom - top)
    ctx.globalAlpha = 1
  }
}
