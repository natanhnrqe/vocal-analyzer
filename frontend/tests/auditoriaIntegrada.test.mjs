import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSongSession } from '../src/features/studio/songSession.ts'
import { createSongTake } from '../src/features/studio/songTake.ts'
import { takePassesToLive } from '../src/features/studio/takeTransfer.ts'

function pitchEvent(timeSeconds, frequencyHz) {
  return {
    type: 'observation',
    state: frequencyHz === null ? 'quiet' : 'tracking',
    rawHz: frequencyHz,
    frame: { timeSeconds, frequencyHz, voiced: frequencyHz !== null, confidence: 0.98 },
  }
}

function setup() {
  const outputDelay = 0.05
  const inputLatency = 0.02
  let mainClock = 5000
  let listener
  let microphone
  const sources = []
  const context = {
    currentTime: 8,
    state: 'running',
    baseLatency: 0.02,
    outputLatency: 0.03,
    destination: {},
    createGain: () => ({ gain: { value: 0, setTargetAtTime() {} }, connect() {}, disconnect() {} }),
    addEventListener(_name, callback) {
      listener = callback
    },
    removeEventListener(_name, callback) {
      if (listener === callback) listener = undefined
    },
    async resume() {
      this.state = 'running'
      listener()
    },
    async close() {
      this.state = 'closed'
      listener?.()
    },
    getOutputTimestamp() {
      return { contextTime: this.currentTime - outputDelay, performanceTime: mainClock }
    },
    async decodeAudioData() {
      return { duration: 90 }
    },
    createBufferSource() {
      const source = {
        connect() {},
        start(when, offset, length) {
          Object.assign(this, { when, offset, length })
        },
        stop() {
          this.stopped = true
        },
        disconnect() {
          this.disconnected = true
        },
      }
      sources.push(source)
      return source
    },
  }
  const session = createSongSession({
    audioUrl: '/reference.wav',
    trackDuration: 90,
    initialPosition: 0,
    createContext: () => context,
    fetchAudio: async () => new ArrayBuffer(4),
    now: () => mainClock,
    openCapture(_max, callbacks) {
      microphone = {
        callbacks,
        setPaused(value) {
          this.paused = value
        },
        stop() {
          this.stopped = true
        },
      }
      return microphone
    },
  })
  function advanceGraph(seconds) {
    mainClock += (seconds - context.currentTime) * 1000
    context.currentTime = seconds
    session.advance()
  }
  function cue(seconds) {
    const source = sources.at(-1)
    advanceGraph(source.when + seconds - source.offset + outputDelay)
  }
  function emit(seconds, frequencyHz) {
    const source = sources.at(-1)
    const physical = source.when + seconds - source.offset + outputDelay + inputLatency
    microphone.callbacks.onEvents([pitchEvent(physical - 8, frequencyHz)], 8)
  }
  function prepareMicrophone() {
    session.toggleMicrophone()
    microphone.callbacks.onReady(inputLatency)
    return microphone
  }
  return {
    session,
    context,
    sources,
    cue,
    emit,
    prepareMicrophone,
    snapshot: session.getSnapshot,
    microphone: () => microphone,
  }
}

async function capture(h, seconds, frequencyHz) {
  h.session.seek(seconds)
  const mic = h.prepareMicrophone()
  await h.session.play()
  h.emit(seconds + 0.1, frequencyHz)
  h.emit(seconds + 0.2, frequencyHz + 1)
  h.cue(seconds + 0.2)
  return mic
}

test('songTake rejects invalid events without discarding valid samples', () => {
  const take = createSongTake()
  take.append([pitchEvent(1, 440)])
  const before = take.version()
  const snapshot = take.snapshot()

  assert.throws(() => take.append([pitchEvent(0.5, 442)]), /fora de ordem/)
  assert.throws(
    () => take.append([{ type: 'gap', startSeconds: 2, endSeconds: 2 }]),
    /Lacuna de captura inválida/,
  )
  assert.throws(
    () => take.append([{ type: 'gap', startSeconds: 2, endSeconds: 3 }, pitchEvent(2.5, 442)]),
    /sobreposto a uma lacuna/,
  )
  assert.throws(() => take.append([pitchEvent(Number.NaN, 442)]), /Timestamp de captura inválido/)

  assert.equal(take.version(), before)
  assert.deepEqual(take.snapshot(), snapshot)
  take.append([pitchEvent(1.2, 441)])
  assert.equal(take.snapshot().length, 1)
  assert.equal(take.snapshot()[0].length, 2)
})

test('songTake validates the whole take before replacing the current content', () => {
  const take = createSongTake()
  take.append([pitchEvent(5, 220)])
  const before = take.snapshot()

  assert.throws(
    () =>
      take.load([
        [pitchEvent(10, 330)],
        [{ type: 'gap', startSeconds: 11, endSeconds: 12 }, pitchEvent(11.5, 331)],
      ]),
    /sobreposto a uma lacuna/,
  )
  assert.deepEqual(take.snapshot(), before)
  assert.equal(take.isEmpty(), false)

  take.load([[pitchEvent(20, 392), { type: 'gap', startSeconds: 21, endSeconds: 22 }]])
  assert.equal(take.isEmpty(), false)
  assert.deepEqual(
    take
      .segments(0, 30)
      .flat()
      .map((point) => point.frequencyHz),
    [392],
  )
})

test('a persisted take with overlapping events is rejected by the in-memory take', () => {
  const detail = {
    passes: [
      {
        events: [
          { type: 'gap', start_seconds: 1, end_seconds: 2 },
          {
            type: 'observation',
            time_seconds: 1.5,
            raw_hz: 440,
            smoothed_hz: 440,
            confidence: 0.9,
            voiced: true,
            state: 'tracking',
          },
        ],
      },
    ],
  }
  const take = createSongTake()
  assert.throws(() => take.load(takePassesToLive(detail)), /sobreposto a uma lacuna/)
  assert.ok(take.isEmpty())
})

test('invalid saved take does not interrupt playback or release the microphone', async () => {
  const h = setup()
  const mic = await capture(h, 10, 220)
  const phases = h.snapshot()
  assert.equal(phases.phase, 'playing')

  assert.throws(
    () => h.session.loadTake([[pitchEvent(12.2, 330), pitchEvent(12.1, 331)]]),
    /fora de ordem/,
  )
  const preserved = h.snapshot()
  assert.equal(preserved.phase, 'playing')
  assert.equal(preserved.microphone, 'ready')
  assert.equal(mic.stopped, undefined)
  assert.equal(h.sources.at(-1).stopped, undefined)
  assert.equal(h.session.take.region(10, 11).length, 1)

  h.session.loadTake([[pitchEvent(12.1, 330)]])
  const loaded = h.snapshot()
  assert.equal(loaded.phase, 'paused')
  assert.equal(loaded.microphone, 'off')
  assert.equal(loaded.reviewing, true)
  assert.equal(mic.stopped, true)
  assert.equal(h.sources.at(-1).stopped, true)
  assert.deepEqual(
    h.session.take
      .segments(0, 90)
      .flat()
      .map((point) => point.frequencyHz),
    [330],
  )
})

test('malformed capture events fail the microphone explicitly and stop the session', async () => {
  const h = setup()
  const mic = await capture(h, 10, 220)
  const source = h.sources.at(-1)
  const correction = 8 - source.when + source.offset - (0.05 + 0.02)
  const workerTime = (songSeconds) => songSeconds - correction

  mic.callbacks.onEvents(
    [
      {
        type: 'gap',
        startSeconds: workerTime(10.3),
        endSeconds: workerTime(10.6),
      },
      pitchEvent(workerTime(10.4), 223),
    ],
    8,
  )

  const state = h.snapshot()
  assert.equal(state.phase, 'paused')
  assert.equal(state.microphone, 'failed')
  assert.match(state.microphoneError, /sobreposto a uma lacuna/)
  assert.equal(mic.stopped, true)
  assert.equal(source.stopped, true)

  mic.callbacks.onEvents([pitchEvent(workerTime(10.9), 330)], 8)
  assert.equal(h.session.take.region(10.9, 11).length, 0)
})
