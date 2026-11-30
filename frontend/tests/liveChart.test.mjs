import assert from 'node:assert/strict'
import { test } from 'node:test'
import { drawPianoRoll } from '../src/features/live/pianoRoll.ts'

function fakeContext() {
  let path = []
  const strokes = []
  const fills = []
  const arcs = []
  const roundRects = []
  const dashPatterns = []
  let dash = []
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    globalAlpha: 1,
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    clearRect() {},
    beginPath() {
      path = []
    },
    moveTo(x, y) {
      path.push(['move', x, y])
    },
    lineTo(x, y) {
      path.push(['line', x, y])
    },
    stroke() {
      strokes.push({ path, style: ctx.strokeStyle, width: ctx.lineWidth, dash })
    },
    fillRect(x, y, width, height) {
      fills.push({ x, y, width, height, style: ctx.fillStyle, alpha: ctx.globalAlpha })
    },
    fillText() {},
    rect() {},
    clip() {},
    save() {},
    restore() {},
    arc(x, y, radius) {
      arcs.push({ x, y, radius })
    },
    roundRect(x, y, width, height, radius) {
      roundRects.push({ x, y, width, height, radius })
    },
    closePath() {},
    fill() {},
    setLineDash(pattern) {
      dash = pattern
      dashPatterns.push(pattern)
    },
  }
  return { ctx, strokes, fills, arcs, roundRects, dashPatterns }
}

const theme = {
  surface: 'surface',
  row: 'row',
  rowAlt: 'row-alt',
  blackKey: 'black-key',
  grid: 'grid',
  octaveLine: 'octave-line',
  text: 'text',
  textMuted: 'text-muted',
  textSubtle: 'text-subtle',
  pitch: 'pitch',
  note: 'note',
  retained: 'retained',
  quiet: 'quiet',
  uncertain: 'uncertain',
  gap: 'gap',
  playhead: 'playhead',
}

function observation(timeSeconds, state, frequencyHz = null) {
  return {
    type: 'observation',
    state,
    frame: {
      timeSeconds,
      confidence: 0.9,
      voiced: state === 'tracking',
      frequencyHz: state === 'tracking' ? frequencyHz : null,
    },
  }
}

const window = { minMidi: 36, maxMidi: 84 }

test('draws separate pitch segments across quiet, uncertain, and missing audio', () => {
  const { ctx, strokes } = fakeContext()
  const events = [
    observation(3.0, 'tracking', 440),
    observation(3.012, 'tracking', 442),
    observation(3.024, 'quiet'),
    observation(3.036, 'tracking', 445),
    observation(3.048, 'uncertain'),
    observation(3.06, 'tracking', 448),
    { type: 'gap', startSeconds: 3.065, endSeconds: 3.46 },
    observation(3.5, 'tracking', 440),
  ]
  drawPianoRoll(
    ctx,
    600,
    320,
    {
      now: 4,
      window,
      events,
      notes: [],
      presentation: { state: 'quiet', frequencyHz: null, source: null, raw: null, ageSeconds: 0 },
      active: true,
    },
    theme,
  )

  const pitch = strokes.find((stroke) => stroke.style === 'pitch' && stroke.width === 2)
  assert.ok(pitch, 'pitch trace should be stroked')
  assert.equal(pitch.path.filter(([operation]) => operation === 'move').length, 4)
})

test('paints capture gaps and the current playhead', () => {
  const { ctx, fills, strokes } = fakeContext()
  const events = [
    observation(3.0, 'tracking', 440),
    { type: 'gap', startSeconds: 3.1, endSeconds: 3.5 },
  ]
  drawPianoRoll(
    ctx,
    600,
    320,
    {
      now: 4,
      window,
      events,
      notes: [],
      presentation: {
        state: 'missing',
        frequencyHz: null,
        source: null,
        raw: 'missing',
        ageSeconds: 0,
      },
      active: true,
    },
    theme,
  )

  const gapBand = fills.find((fill) => fill.style === 'gap' && fill.alpha < 1)
  assert.ok(gapBand, 'gap should shade the plot')
  assert.ok(gapBand.width > 0)
  const playhead = strokes.find((stroke) => stroke.style === 'playhead' && stroke.width === 1)
  assert.ok(playhead, 'playhead should be drawn')
})

test('draws finalized and provisional note blocks behind the pitch trace', () => {
  const { ctx, roundRects, dashPatterns } = fakeContext()
  const events = [observation(3.0, 'tracking', 440), observation(3.05, 'tracking', 494)]
  drawPianoRoll(
    ctx,
    600,
    320,
    {
      now: 4,
      window,
      events,
      notes: [
        {
          startSeconds: 3.0,
          endSeconds: 3.3,
          frequencyHz: 440,
          midi: 69,
          name: 'A',
          octave: 4,
          cents: 0,
          confidence: 0.9,
          provisional: false,
        },
        {
          startSeconds: 3.4,
          endSeconds: 3.6,
          frequencyHz: 494,
          midi: 71,
          name: 'B',
          octave: 4,
          cents: 0,
          confidence: 0.9,
          provisional: true,
        },
      ],
      presentation: { state: 'quiet', frequencyHz: null, source: null, raw: null, ageSeconds: 0 },
      active: true,
    },
    theme,
  )

  assert.equal(roundRects.length, 2, 'one block per segmented note')
  assert.ok(roundRects.every((block) => block.width >= 2 && block.height > 0))
  assert.ok(
    dashPatterns.some((pattern) => pattern.length === 2),
    'the provisional note should have a dashed outline',
  )
})

test('draws retained pitch as a dashed overlay instead of a history point', () => {
  const { ctx, arcs, dashPatterns, strokes } = fakeContext()
  const source = observation(3.0, 'tracking', 440)
  const events = [source, observation(3.2, 'uncertain')]
  drawPianoRoll(
    ctx,
    600,
    320,
    {
      now: 3.25,
      window,
      events,
      notes: [],
      presentation: {
        state: 'retained',
        frequencyHz: 440,
        source,
        raw: observation(3.2, 'uncertain'),
        ageSeconds: 0.25,
      },
      active: true,
    },
    theme,
  )

  const retained = strokes.find((stroke) => stroke.style === 'retained')
  assert.ok(retained, 'retained overlay should be stroked')
  assert.equal(retained.dash.length, 2)
  assert.ok(
    dashPatterns.some((pattern) => pattern.length === 0),
    'dash should be reset',
  )
  assert.equal(arcs.length, 1, 'retained marker should be a hollow ring')
})
