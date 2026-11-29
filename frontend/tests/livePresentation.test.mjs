import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createLiveHistory } from '../src/audio/live/history.ts'
import {
  createPitchPresenter,
  DEFAULT_PITCH_RETENTION_SECONDS,
} from '../src/audio/live/pitchPresentation.ts'

function observation(timeSeconds, state, frequencyHz = null, confidence = 0.9) {
  return {
    type: 'observation',
    state,
    rawHz: frequencyHz,
    frame: {
      timeSeconds,
      confidence,
      voiced: state === 'tracking',
      frequencyHz: state === 'tracking' ? frequencyHz : null,
    },
  }
}

test('retains the last reliable pitch through a brief uncertain interval and resumes', () => {
  const presenter = createPitchPresenter()
  const first = observation(1, 'tracking', 440)
  assert.deepEqual(presenter.present(first, 1), {
    state: 'tracking',
    raw: first,
    frequencyHz: 440,
    source: first,
    ageSeconds: 0,
  })

  const uncertain = observation(1.05, 'uncertain')
  const held = presenter.present(uncertain, 1.05)
  assert.equal(held.state, 'retained')
  assert.equal(held.raw, uncertain)
  assert.equal(held.source, first)
  assert.equal(held.frequencyHz, 440)
  assert.ok(Math.abs(held.ageSeconds - 0.05) < 1e-12)

  const resumed = observation(1.08, 'tracking', 442)
  const fresh = presenter.present(resumed, 1.08)
  assert.equal(fresh.state, 'tracking')
  assert.equal(fresh.frequencyHz, 442)
  assert.equal(fresh.source, resumed)
  assert.equal(fresh.ageSeconds, 0)
})

test('drops the retained pitch when uncertainty lasts longer than the grace period', () => {
  const presenter = createPitchPresenter({ retentionSeconds: 0.2 })
  presenter.present(observation(1, 'tracking', 440), 1)
  const uncertain = observation(1.05, 'uncertain')

  assert.equal(presenter.present(uncertain, 1.2).state, 'retained')
  const expired = presenter.present(uncertain, 1.2001)
  assert.equal(expired.state, 'uncertain')
  assert.equal(expired.frequencyHz, null)
  assert.equal(expired.source, null)
  assert.equal(presenter.present(uncertain, 5).state, 'uncertain')
})

test('shows a new pitch immediately after an uncertain interval without smoothing', () => {
  const presenter = createPitchPresenter()
  presenter.present(observation(1, 'tracking', 220), 1)

  const uncertain = observation(1.02, 'uncertain')
  assert.equal(presenter.present(uncertain, 1.02).frequencyHz, 220)

  const changed = observation(1.05, 'tracking', 440)
  const next = presenter.present(changed, 1.05)
  assert.equal(next.state, 'tracking')
  assert.equal(next.frequencyHz, 440)
  assert.equal(next.source, changed)
})

test('shows actual silence immediately and does not resurrect the old pitch', () => {
  const presenter = createPitchPresenter()
  presenter.present(observation(1, 'tracking', 440), 1)

  const silence = presenter.present(observation(1.02, 'quiet'), 1.02)
  assert.equal(silence.state, 'quiet')
  assert.equal(silence.frequencyHz, null)
  assert.equal(silence.source, null)

  const afterSilence = presenter.present(observation(1.04, 'uncertain'), 1.04)
  assert.equal(afterSilence.state, 'uncertain')
  assert.equal(afterSilence.frequencyHz, null)
})

test('does not retain across capture gaps and recovers with a fresh pitch', () => {
  const presenter = createPitchPresenter()
  presenter.present(observation(1, 'tracking', 440), 1)

  const missing = presenter.present('missing', 1.03)
  assert.equal(missing.state, 'missing')
  assert.equal(missing.frequencyHz, null)

  assert.equal(presenter.present(observation(1.05, 'uncertain'), 1.05).state, 'uncertain')

  const recovered = observation(1.2, 'tracking', 441)
  const fresh = presenter.present(recovered, 1.2)
  assert.equal(fresh.state, 'tracking')
  assert.equal(fresh.frequencyHz, 441)
  assert.equal(fresh.source, recovered)
})

test('never keeps a stale pitch after the grace period, even if no new frames arrive', () => {
  const presenter = createPitchPresenter({ retentionSeconds: 0.15 })
  presenter.present(observation(10, 'tracking', 440), 10)
  const uncertain = observation(10.01, 'uncertain')

  assert.equal(presenter.present(uncertain, 10.02).state, 'retained')
  assert.equal(presenter.present(uncertain, 10.16).state, 'uncertain')
  assert.equal(presenter.present(uncertain, 100).frequencyHz, null)
})

test('honors a configurable grace period and rejects invalid values', () => {
  const fast = createPitchPresenter({ retentionSeconds: 0.05 })
  fast.present(observation(1, 'tracking', 440), 1)
  assert.equal(fast.present(observation(1.01, 'uncertain'), 1.04).state, 'retained')
  assert.equal(fast.present(observation(1.01, 'uncertain'), 1.06).state, 'uncertain')

  assert.equal(createPitchPresenter().retentionSeconds, DEFAULT_PITCH_RETENTION_SECONDS)
  assert.throws(() => createPitchPresenter({ retentionSeconds: -1 }))
  assert.throws(() => createPitchPresenter({ retentionSeconds: Number.NaN }))
})

test('keeps raw detections separate from the retained presentation', () => {
  const presenter = createPitchPresenter()
  const reliable = observation(1, 'tracking', 440)
  const snapshot = JSON.stringify(reliable)
  presenter.present(reliable, 1)

  const uncertain = observation(1.05, 'uncertain')
  const held = presenter.present(uncertain, 1.05)
  assert.equal(held.raw, uncertain)
  assert.equal(held.source, reliable)
  assert.equal(JSON.stringify(reliable), snapshot)
  assert.equal(reliable.frame.frequencyHz, 440)
})

test('starts idle and can be reset explicitly', () => {
  const presenter = createPitchPresenter()
  assert.equal(presenter.present(null, 0).state, 'idle')

  presenter.present(observation(1, 'tracking', 440), 1)
  presenter.reset()
  assert.equal(presenter.present(observation(1.01, 'uncertain'), 1.01).state, 'uncertain')
})

test('integrates with live history for brief uncertainty and capture gaps', () => {
  const history = createLiveHistory()
  const presenter = createPitchPresenter()

  const reliable = observation(1, 'tracking', 440)
  history.append([reliable], 1)
  assert.equal(presenter.present(history.current(1.01), 1.01).state, 'tracking')

  history.append([observation(1.05, 'uncertain')], 1.05)
  const held = presenter.present(history.current(1.06), 1.06)
  assert.equal(held.state, 'retained')
  assert.equal(held.frequencyHz, 440)

  history.append([{ type: 'gap', startSeconds: 1.06, endSeconds: 1.3 }], 1.3)
  const gap = presenter.present(history.current(1.3), 1.3)
  assert.equal(gap.state, 'missing')
  assert.equal(gap.frequencyHz, null)

  const recovered = observation(1.4, 'tracking', 441)
  history.append([recovered], 1.4)
  const fresh = presenter.present(history.current(1.4), 1.4)
  assert.equal(fresh.state, 'tracking')
  assert.equal(fresh.frequencyHz, 441)
})
