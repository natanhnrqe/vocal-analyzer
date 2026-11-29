import assert from 'node:assert/strict'
import { test } from 'node:test'
import { drawLiveChart } from '../src/features/live/plot.ts'

test('draws separate trace segments across quiet, uncertain, and missing audio', () => {
  const strokes = []
  let path = []
  const ctx = {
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
      strokes.push(path)
    },
    fillText() {},
    fillRect() {},
    rect() {},
    clip() {},
    save() {},
    restore() {},
  }
  const theme = {
    text: 'gray',
    grid: 'gray',
    pitch: 'blue',
    quiet: 'gray',
    uncertain: 'orange',
    gap: 'red',
  }
  const observation = (timeSeconds, state) => ({
    type: 'observation',
    state,
    frame: {
      timeSeconds,
      voiced: state === 'tracking',
      frequencyHz: state === 'tracking' ? 440 : null,
    },
  })
  const events = [
    observation(3.0, 'tracking'),
    observation(3.012, 'tracking'),
    observation(3.024, 'quiet'),
    observation(3.036, 'tracking'),
    observation(3.048, 'uncertain'),
    observation(3.06, 'tracking'),
    { type: 'gap', startSeconds: 3.065, endSeconds: 3.46 },
    observation(3.5, 'tracking'),
  ]
  drawLiveChart(ctx, 600, 300, 4, 1000, events, true, theme)
  assert.equal(strokes[1].filter(([operation]) => operation === 'move').length, 4)
})
