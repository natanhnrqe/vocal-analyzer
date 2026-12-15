import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSongSession } from '../src/features/studio/songSession.ts'
import { createStreamingPitch } from '../src/audio/live/streamingPitch.ts'
import { alignCapture } from '../src/features/studio/sessionTiming.ts'
import { clampViewStart } from '../src/features/library/pianoRollModel.ts'
import {
  overviewGrabOffset,
  rulerMovement,
  startRulerGesture,
  timeAtPointer,
} from '../src/features/studio/timelineNavigation.ts'

function closeTo(actual, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' differs from ' + expected)
}

function pitchEvent(timeSeconds, frequencyHz = 392) {
  return {
    type: 'observation',
    state: frequencyHz === null ? 'quiet' : 'tracking',
    rawHz: frequencyHz,
    frame: { timeSeconds, frequencyHz, voiced: frequencyHz !== null, confidence: 0.98 },
  }
}

function setup({ duration = 90, inputLatency = 0.02, fetchAudio } = {}) {
  const outputDelay = 0.05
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
      return { duration }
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
    trackDuration: duration,
    initialPosition: 0,
    createContext: () => context,
    fetchAudio: fetchAudio ?? (async () => new ArrayBuffer(4)),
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
  function emit(seconds, frequencyHz, source = sources.at(-1)) {
    // Worklet time is measured relative to its first capture sample at 8 s.
    const physical = source.when + seconds - source.offset + outputDelay + inputLatency
    microphone.callbacks.onEvents([pitchEvent(physical - 8, frequencyHz)], 8)
  }
  function prepareMicrophone() {
    session.toggleMicrophone()
    assert.equal(microphone.paused, true)
    microphone.callbacks.onReady(inputLatency)
    return microphone
  }
  return {
    session,
    context,
    sources,
    cue,
    emit,
    advanceGraph,
    prepareMicrophone,
    snapshot: session.getSnapshot,
    microphone: () => microphone,
    contextListenerAttached: () => listener !== undefined,
    suspend() {
      context.state = 'suspended'
      listener()
    },
  }
}

test('ruler click and drag use the visible time range and keep the playhead grab offset', () => {
  const window = { left: 66, width: 400, start: 120, end: 128 }
  closeTo(timeAtPointer(window, 166), 122)
  assert.equal(timeAtPointer(window, 1000), 128)
  const drag = startRulerGesture(window, 170, 122)
  assert.deepEqual(rulerMovement(drag, 170), { crossedThreshold: false, time: 122 })
  assert.deepEqual(rulerMovement(drag, 270), { crossedThreshold: true, time: 124 })
  const outside = startRulerGesture(window, 366, 122)
  assert.deepEqual(rulerMovement(outside, 416), { crossedThreshold: true, time: 127 })
})

test('the overview reaches both ends of the song and retains the point grabbed inside the window', () => {
  const overview = { left: 40, width: 200, start: 0, end: 240 }
  const pointer = timeAtPointer(overview, 90)
  const grab = overviewGrabOffset(pointer, 58, 8)
  assert.equal(grab, 2)
  assert.equal(clampViewStart(timeAtPointer(overview, 240) - grab, 8, 240), 232)
  assert.equal(clampViewStart(timeAtPointer(overview, 40) - grab, 8, 240), 0)
  assert.equal(overviewGrabOffset(150, 58, 8), 4)
})

test('seeking during a pending decode starts at the selected time and a discarded load cannot start a source', async () => {
  let signal
  let complete
  const load = (url, requestSignal) => {
    signal = requestSignal
    return new Promise((resolve) => {
      complete = resolve
    })
  }
  const h = setup({ fetchAudio: load })
  const play = h.session.play()
  h.session.seek(43.25)
  assert.equal(h.snapshot().phase, 'loading')
  assert.equal(h.snapshot().position, 43.25)
  complete(new ArrayBuffer(4))
  await play
  assert.equal(h.sources[0].offset, 43.25)
  assert.equal(signal.aborted, false)

  const other = setup({ fetchAudio: load })
  const abandoned = other.session.play()
  other.session.dispose()
  assert.equal(signal.aborted, true)
  complete(new ArrayBuffer(4))
  await abandoned
  assert.equal(other.sources.length, 0)
  assert.equal(other.context.state, 'closed')
  assert.equal(other.contextListenerAttached(), false)
})

test('pause and resume gate the microphone and preserve both sides of a backward seek', async () => {
  const h = setup()
  h.session.seek(30)
  const mic = h.prepareMicrophone()
  await h.session.play()
  const first = h.sources[0]
  assert.equal(mic.paused, false)
  h.emit(30.25, 392)
  h.emit(30.4, 393)
  h.cue(30.4)
  h.session.pause()
  closeTo(h.snapshot().position, 30.4)
  assert.equal(mic.paused, true)
  assert.equal(first.stopped && first.disconnected, true)
  h.emit(30.43, 300, first)
  assert.equal(h.session.take.segments(0, 90)[0].length, 2)

  h.advanceGraph(h.context.currentTime + 2)
  await h.session.play()
  closeTo(h.sources[1].offset, 30.4)
  h.emit(30.45, 394)
  h.cue(30.55)
  h.session.seek(12.5)
  assert.equal(h.sources[2].offset, 12.5)
  h.emit(30.6, 300, first)
  h.emit(12.6, 196)
  h.emit(12.7, null)
  h.emit(12.8, 198)
  h.cue(12.9)
  h.session.toggleMicrophone()
  assert.equal(mic.stopped, true)
  assert.equal(h.snapshot().phase, 'playing')
  const segments = h.session.take.segments(0, 90)
  assert.deepEqual(
    segments.map((part) => part.length),
    [2, 1, 1, 1],
  )
  closeTo(segments[0][1].timeSeconds, 30.4)
  closeTo(segments[2][0].timeSeconds, 12.6)
  assert.equal(h.session.take.at(12.71, 0.035), null)
  h.session.stop()
  assert.equal(h.snapshot().position, 0)
  assert.equal(h.session.take.segments(0, 90).length, 4)
})

test('scrubbing only changes the preview until release and cancellation restores the audible cursor', async () => {
  const h = setup()
  h.session.seek(25)
  const mic = h.prepareMicrophone()
  await h.session.play()
  h.cue(28)
  h.session.beginScrub(32)
  h.session.previewScrub(42)
  assert.equal(h.snapshot().previewPosition, 42)
  closeTo(h.snapshot().position, 28)
  assert.equal(h.sources.length, 1)
  assert.equal(mic.paused, true)
  h.session.finishScrub(true)
  assert.equal(h.snapshot().previewPosition, null)
  closeTo(h.sources[1].offset, 28)

  h.session.beginScrub(65)
  h.session.previewScrub(71)
  h.session.finishScrub()
  assert.equal(h.sources[2].offset, 71)
  assert.equal(mic.paused, false)
  h.session.pause()
  h.session.beginScrub(14)
  h.session.finishScrub()
  assert.equal(h.snapshot().position, 14)
  assert.equal(h.snapshot().phase, 'paused')
  assert.equal(h.sources.length, 3)
})

test('ends after the audible tail, preserves the take and releases the microphone', async () => {
  const h = setup({ duration: 5 })
  const mic = h.prepareMicrophone()
  h.session.seek(4)
  await h.session.play()
  h.cue(4.98)
  assert.equal(h.snapshot().phase, 'playing')
  h.cue(5.002)
  assert.equal(h.snapshot().phase, 'ended')
  assert.equal(h.snapshot().position, 5)
  assert.equal(mic.stopped, undefined)
  h.emit(4.98, 392)
  h.emit(5.02, 450)
  h.advanceGraph(h.context.currentTime + 0.181)
  assert.equal(h.snapshot().microphone, 'off')
  assert.equal(mic.stopped, true)
  assert.deepEqual(
    h.session.take.segments(0, 5)[0].map((point) => point.frequencyHz),
    [392],
  )
})

test('keeps the end of a take when the microphone reports a longer input delay', async () => {
  const h = setup({ duration: 5, inputLatency: 0.28 })
  const mic = h.prepareMicrophone()
  h.session.seek(4)
  await h.session.play()
  h.cue(5.002)
  h.advanceGraph(h.context.currentTime + 0.29)
  assert.equal(h.snapshot().draining, true)
  h.emit(4.99, 392)
  h.advanceGraph(h.context.currentTime + 0.08)
  assert.equal(mic.stopped, true)
  closeTo(h.session.take.segments(0, 5)[0][0].timeSeconds, 4.99)
})

test('an unexpected source end keeps the last position instead of jumping to the song end', async () => {
  const h = setup()
  h.session.seek(17)
  await h.session.play()
  h.advanceGraph(h.sources[0].when + 1)
  h.sources[0].onended()
  h.advanceGraph(h.context.currentTime + 0.06)
  closeTo(h.snapshot().position, 18)
  assert.equal(h.snapshot().phase, 'ended')
  assert.match(h.snapshot().playbackError, /antes do trecho previsto/)
  assert.ok(h.sources[0].disconnected)
})

test('permission failure keeps playback, device loss pauses it and context or background changes release resources', async () => {
  const h = setup()
  await h.session.play()
  h.session.toggleMicrophone()
  const denied = h.microphone()
  denied.callbacks.onFailure(new Error('Permissão negada'))
  assert.equal(h.snapshot().phase, 'playing')
  assert.equal(h.snapshot().microphone, 'failed')
  assert.ok(denied.stopped)

  const mic = h.prepareMicrophone()
  h.emit(0.2, 392)
  h.cue(0.25)
  mic.callbacks.onFailure(new Error('O microfone foi desconectado.'))
  assert.equal(h.snapshot().phase, 'paused')
  closeTo(h.snapshot().position, 0.25)
  assert.equal(h.session.take.isEmpty(), false)

  const secondMic = h.prepareMicrophone()
  await h.session.play()
  h.session.beginScrub(10)
  h.suspend()
  h.session.finishScrub()
  assert.equal(h.snapshot().previewPosition, null)
  assert.equal(h.snapshot().phase, 'paused')
  assert.equal(h.snapshot().microphone, 'off')
  assert.ok(secondMic.stopped)
  assert.equal(h.sources.length, 2)

  await h.session.play()
  h.cue(1)
  h.session.handleHidden()
  assert.equal(h.snapshot().phase, 'paused')
  assert.match(h.snapshot().playbackError, /sair da aba/)
  h.session.dispose()
  assert.equal(h.context.state, 'closed')
  assert.ok(h.sources.every((source) => source.disconnected))
})

test('the detector timestamps are on the same reference scale at 44.1 and 48 kHz', () => {
  const alignedTimes = []
  for (const rate of [44100, 48000]) {
    const origin = rate * 10
    const samples = Float32Array.from(
      { length: Math.round(rate * 0.3) },
      (_, i) => 0.45 * Math.sin((i * 2 * Math.PI * 220) / rate),
    )
    const stream = createStreamingPitch(15, rate, 1200)
    const batch = stream.push({
      sessionId: 15,
      origin,
      firstSample: origin + Math.round(rate * 0.2),
      samples,
    })
    const mapped = alignCapture(
      batch,
      origin / rate,
      { startsAt: 10.1, offset: 50, duration: 120 },
      { armedAt: 10, delaySeconds: 0.04 },
    )
    const voiced = mapped.find((event) => event.type === 'observation' && event.frame.voiced)
    assert.ok(voiced)
    closeTo(voiced.frame.frequencyHz, 220, 1)
    alignedTimes.push(voiced.frame.timeSeconds)
  }
  closeTo(alignedTimes[0], alignedTimes[1], 0.012)
})

test('practice limits playback to the excerpt, resumes in practice and preserves its range', async () => {
  const h = setup()
  const mic = h.prepareMicrophone()
  await h.session.startPractice({ start: 30, end: 31.5, repeat: false })
  assert.equal(h.sources[0].offset, 30)
  assert.equal(h.sources[0].loop, undefined)
  assert.equal(h.snapshot().practice, true)
  assert.deepEqual(h.snapshot().practiceRanges, [{ startSeconds: 30, endSeconds: 31.5 }])
  assert.equal(mic.paused, false)

  h.emit(30.2, 392)
  h.cue(30.4)
  h.session.pause()
  assert.equal(h.snapshot().practice, true)
  await h.session.play()
  closeTo(h.sources[1].offset, 30.4)
  assert.equal(h.snapshot().practice, true)
  assert.deepEqual(h.snapshot().practiceRanges, [{ startSeconds: 30, endSeconds: 31.5 }])

  h.session.finishCapture()
  assert.equal(h.snapshot().practice, false)
  assert.deepEqual(h.snapshot().practiceRanges, [{ startSeconds: 30, endSeconds: 31.5 }])
  assert.equal(mic.stopped, true)
  assert.equal(h.snapshot().reviewing, true)
})

test('automatic practice repetition loops the same excerpt and separates each pass', async () => {
  const h = setup()
  h.prepareMicrophone()
  await h.session.startPractice({ start: 30, end: 31, repeat: true })
  const source = h.sources[0]
  assert.equal(source.loop, true)
  assert.equal(source.loopStart, 30)
  assert.equal(source.loopEnd, 31)

  h.emit(30.2, 392)
  h.cue(30.9)
  h.emit(31.05, 440)
  h.cue(31.1)
  assert.equal(h.session.take.passRanges().length, 2)
  assert.deepEqual(h.snapshot().practiceRanges, [{ startSeconds: 30, endSeconds: 31 }])

  await h.session.startPractice({ start: 30, end: 31, repeat: true })
  assert.deepEqual(h.snapshot().practiceRanges, [{ startSeconds: 30, endSeconds: 31 }])
})

test('practicing more than one region keeps each range without merging them', async () => {
  const h = setup()
  await h.session.startPractice({ start: 10, end: 11, repeat: false })
  h.session.finishCapture()
  await h.session.startPractice({ start: 20, end: 21, repeat: false })
  assert.deepEqual(h.snapshot().practiceRanges, [
    { startSeconds: 10, endSeconds: 11 },
    { startSeconds: 20, endSeconds: 21 },
  ])
  h.session.seek(40)
  assert.equal(h.snapshot().practice, false)
  await h.session.play()
  assert.equal(h.snapshot().excerpt, null)
  assert.equal(h.snapshot().practice, false)
  closeTo(h.sources.at(-1).offset, 40)
})

test('ending practice clears the excerpt but keeps the practiced range for saving', async () => {
  const h = setup()
  const mic = h.prepareMicrophone()
  await h.session.startPractice({ start: 30, end: 31, repeat: true })
  assert.equal(h.snapshot().excerpt?.repeat, true)

  h.session.endPractice()
  assert.equal(h.snapshot().excerpt, null)
  assert.equal(h.snapshot().practice, false)
  assert.deepEqual(h.snapshot().practiceRanges, [{ startSeconds: 30, endSeconds: 31 }])
  assert.equal(mic.stopped, true)
  assert.equal(h.snapshot().reviewing, false)
})

test('recording outside the practiced region clears the association', async () => {
  const h = setup()
  h.prepareMicrophone()
  await h.session.startPractice({ start: 30, end: 31, repeat: false })
  h.session.pause()
  h.session.seek(50)
  assert.deepEqual(h.snapshot().practiceRanges, [{ startSeconds: 30, endSeconds: 31 }])

  await h.session.play()
  assert.equal(h.snapshot().practice, false)
  assert.deepEqual(h.snapshot().practiceRanges, [])
})

test('reviewing a saved take keeps its practiced range without replaying it', async () => {
  const h = setup()
  h.session.loadTake([], { startSeconds: 12, endSeconds: 14 })
  assert.deepEqual(h.snapshot().practiceRanges, [{ startSeconds: 12, endSeconds: 14 }])
  assert.equal(h.snapshot().practice, false)
  assert.equal(h.snapshot().excerpt, null)

  h.session.seek(20)
  await h.session.play()
  assert.equal(h.snapshot().practice, false)
  assert.deepEqual(h.snapshot().practiceRanges, [{ startSeconds: 12, endSeconds: 14 }])
  assert.equal(h.snapshot().excerpt, null)
})
