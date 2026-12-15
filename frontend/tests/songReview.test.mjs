import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSongSession } from '../src/features/studio/songSession.ts'

function closeTo(actual, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} differs from ${expected}`)
}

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
    contextListenerAttached: () => listener !== undefined,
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

test('finishing the take releases the microphone, keeps the samples and enters review', async () => {
  const h = setup()
  const mic = await capture(h, 10, 220)

  h.session.finishCapture()
  const state = h.snapshot()
  assert.equal(state.phase, 'paused')
  assert.equal(state.microphone, 'off')
  assert.equal(state.reviewing, true)
  assert.equal(mic.stopped, true)
  assert.equal(h.session.take.isEmpty(), false)
  closeTo(state.position, 10.2, 0.03)
  assert.equal(h.session.take.at(10.2, 0.035)?.pitch.frequencyHz, 221)

  h.session.seek(40)
  assert.equal(h.snapshot().reviewing, true)
  assert.equal(h.session.take.isEmpty(), false)
  assert.equal(h.session.take.region(40, 41).length, 0)
})

test('discarding the finished take clears the data without changing navigation', () => {
  const h = setup()
  h.session.seek(25)
  const before = h.snapshot().takeId
  h.session.discardTake()
  const state = h.snapshot()
  assert.equal(state.reviewing, false)
  assert.equal(state.takeId, before + 1)
  assert.equal(h.session.take.isEmpty(), true)
  assert.deepEqual(h.session.take.segments(0, 90), [])
  assert.equal(state.position, 25)
})

test('discarding or replacing the take clears the practiced region and review state', () => {
  const h = setup()
  h.session.loadTake([[pitchEvent(12.1, 220)]], { startSeconds: 12, endSeconds: 14 })
  assert.equal(h.snapshot().reviewing, true)
  assert.deepEqual(h.snapshot().practiceRanges, [{ startSeconds: 12, endSeconds: 14 }])

  h.session.discardTake()
  assert.equal(h.snapshot().reviewing, false)
  assert.deepEqual(h.snapshot().practiceRanges, [])

  h.session.loadTake([[pitchEvent(20.1, 220)]], { startSeconds: 20, endSeconds: 22 })
  h.session.startNewTake()
  assert.deepEqual(h.snapshot().practiceRanges, [])
  assert.equal(h.snapshot().excerpt, null)

  h.session.loadTake([[pitchEvent(30.1, 220)]], { startSeconds: 30, endSeconds: 32 })
  h.session.clearTake()
  assert.equal(h.snapshot().reviewing, false)
  assert.deepEqual(h.snapshot().practiceRanges, [])
})

test('starting a new take clears the previous execution before any new sample arrives', async () => {
  const h = setup()
  await capture(h, 5, 220)
  h.session.finishCapture()
  assert.equal(h.snapshot().reviewing, true)
  assert.equal(h.session.take.isEmpty(), false)

  const before = h.snapshot().takeId
  h.session.startNewTake()
  assert.equal(h.snapshot().reviewing, false)
  assert.equal(h.snapshot().takeId, before + 1)
  assert.equal(h.snapshot().microphone, 'opening')
  assert.equal(h.session.take.isEmpty(), true)

  const mic = h.microphone()
  mic.callbacks.onReady(0.02)
  assert.equal(h.snapshot().microphone, 'ready')
  h.session.seek(20)
  await h.session.play()
  h.emit(20.1, 330)
  h.cue(20.3)

  const frequencies = h.session.take
    .segments(0, 90)
    .flat()
    .map((point) => point.frequencyHz)
  assert.deepEqual(frequencies, [330])
})

test('returning to the start preserves the review and keeps the samples in memory', async () => {
  const h = setup()
  await capture(h, 12, 196)
  h.session.finishCapture()

  h.session.stop()
  assert.equal(h.snapshot().position, 0)
  assert.equal(h.snapshot().reviewing, true)
  assert.equal(h.session.take.isEmpty(), false)
})

test('changing the reference disposes the session and the next reference starts clean', async () => {
  const first = setup()
  const mic = await capture(first, 15, 261.63)
  first.session.finishCapture()
  first.session.dispose()

  assert.equal(mic.stopped, true)
  assert.equal(first.context.state, 'closed')
  assert.equal(first.contextListenerAttached(), false)

  const second = setup()
  assert.equal(second.snapshot().reviewing, false)
  assert.equal(second.session.take.isEmpty(), true)
  assert.deepEqual(second.session.take.segments(0, 90), [])
})

test('finishing a take does not persist audio, history or any execution data', async () => {
  let writes = 0
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      setItem() {
        writes++
      },
      getItem() {
        return null
      },
      removeItem() {},
    },
  })
  try {
    const h = setup()
    await capture(h, 8, 440)
    h.session.finishCapture()
    assert.equal(h.snapshot().reviewing, true)
    assert.equal(writes, 0)
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor)
    else delete globalThis.localStorage
  }
})
