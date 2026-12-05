import { createDecimator } from './decimator.ts'
import { createSessionDiagnostics, type FrameDiagnostics } from './diagnostics.ts'
import { createPitchTracker } from './pitchTracker.ts'
import type { AudioBlock, LiveEvent, LiveMaxHz } from './protocol.ts'
import { createYin } from './yin.ts'

export interface StreamingPitchOptions {
  /** Attach per-frame diagnostics and aggregate session metrics. */
  diagnostics?: boolean
}

export function createStreamingPitch(
  sessionId: number,
  sourceRate: number,
  maxHz: LiveMaxHz,
  options: StreamingPitchOptions = {},
) {
  const tracker = createPitchTracker()
  const decimator = createDecimator(sourceRate, onSample)
  const size = Math.round(decimator.rate * 0.048)
  const hop = Math.round(decimator.rate * 0.012)
  const ring = new Float32Array(size)
  const window = new Float32Array(size)
  const yin = createYin(decimator.rate, size, maxHz)
  const diagnostics = options.diagnostics ? createSessionDiagnostics() : null

  let origin: number | null = null
  let expected = 0
  let position = 0
  let available = 0
  let events: LiveEvent[] = []

  function onSample(sample: number, index: number) {
    ring[position] = sample
    position = (position + 1) % size
    if (available < size) available++
    const start = index - size + 1
    if (available < size || start % hop !== 0) return

    window.set(ring.subarray(position))
    window.set(ring.subarray(0, position), size - position)
    const result = yin.estimate(window)
    const centerSeconds = (start + size / 2) / decimator.rate
    const observation = tracker.observe(
      centerSeconds,
      result.state,
      result.frequencyHz,
      result.periodicity,
    )
    if (diagnostics !== null) {
      const octavePending =
        result.state === 'tracking' &&
        observation.state === 'uncertain' &&
        observation.rawHz !== null
      const frame: FrameDiagnostics = {
        timeSeconds: centerSeconds,
        state: observation.state,
        reason: octavePending ? 'octave-pending' : result.reason,
        rmsDbfs: result.rmsDbfs,
        centralRmsDbfs: result.centralRmsDbfs,
        fullRmsDbfs: result.fullRmsDbfs,
        periodicity: result.periodicity,
        rawHz: observation.rawHz,
        candidateHz: result.candidateHz,
        candidateLag: result.candidateLag,
        candidatePeriodicity: result.candidatePeriodicity,
        chosenPeriodicity: result.chosenPeriodicity,
        previousHz: result.previousHz,
        centsFromPrevious: result.centsFromPrevious,
        acceptedBy: result.acceptedBy,
        maxHz,
        noiseFloorDbfs: result.noiseFloorDbfs,
        activityThresholdDbfs: result.activityThresholdDbfs,
        quietThresholdDbfs: result.quietThresholdDbfs,
        trackerState: observation.state,
        octavePending,
      }
      observation.diagnostics = frame
      diagnostics.record(frame)
    }
    events.push(observation)
  }

  function push(block: AudioBlock): LiveEvent[] {
    events = []
    if (block.sessionId !== sessionId || block.samples.length === 0) return events
    if (origin === null) {
      origin = block.origin
      expected = origin
    }
    if (block.origin !== origin || block.firstSample < expected) return events

    if (block.firstSample > expected) {
      events.push({
        type: 'gap',
        startSeconds: (expected - origin) / sourceRate,
        endSeconds: (block.firstSample - origin) / sourceRate,
      })
      decimator.reset()
      tracker.reset()
      yin.reset()
      available = 0
      position = 0
    }

    const offset = block.firstSample - origin
    for (let i = 0; i < block.samples.length; i++) decimator.push(block.samples[i], offset + i)
    expected = block.firstSample + block.samples.length
    return events
  }

  function diagnosticsSnapshot() {
    return diagnostics?.snapshot() ?? null
  }

  return { push, diagnosticsSnapshot }
}
