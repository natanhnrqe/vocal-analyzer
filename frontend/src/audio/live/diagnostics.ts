/**
 * Instrumentação do monitor de pitch ao vivo.
 *
 * As métricas são opt-in: o detector só anexa diagnósticos e agrega estatísticas
 * quando `createStreamingPitch` recebe `{ diagnostics: true }`. Nenhum áudio é
 * armazenado ou enviado; apenas números derivados de cada frame.
 */

export type DetectionState = 'tracking' | 'quiet' | 'uncertain'

export type DetectionReason =
  | 'quiet-energy'
  | 'no-trough'
  | 'out-of-range'
  | 'low-periodicity'
  | 'pitch-change'
  | 'confirming'
  | 'octave-pending'

export type AcceptanceReason = 'strong' | 'confirmed' | 'confirming'

export interface FrameDiagnostics {
  timeSeconds: number
  state: DetectionState
  /** `null` only for a fresh tracking frame. */
  reason: DetectionReason | null
  /** Level used for the silence decision (max of central and full window). */
  rmsDbfs: number
  centralRmsDbfs: number
  fullRmsDbfs: number
  periodicity: number
  rawHz: number | null
  candidateHz: number | null
  candidateLag: number | null
  /** Periodicity of the best in-range trough before octave correction. */
  candidatePeriodicity: number
  /** Periodicity of the trough actually reported after octave correction. */
  chosenPeriodicity: number
  /** Last accepted pitch before this frame. */
  previousHz: number | null
  /** Distance from the previous accepted pitch, when both exist. */
  centsFromPrevious: number | null
  /** How the frame was accepted; null when it was rejected. */
  acceptedBy: AcceptanceReason | null
  maxHz: number
  noiseFloorDbfs: number
  activityThresholdDbfs: number
  quietThresholdDbfs: number
  trackerState: DetectionState
  octavePending: boolean
}

export interface DistributionStats {
  count: number
  min: number
  p05: number
  p50: number
  p95: number
  max: number
}

export interface SessionDiagnosticsSnapshot {
  frames: number
  states: Record<DetectionState, number>
  /** Rejection/acceptance reasons observed, including `octave-pending`. */
  reasons: Record<DetectionReason, number>
  transitions: {
    trackingToUncertain: number
    uncertainToTracking: number
    trackingToQuiet: number
    quietToTracking: number
    quietToUncertain: number
    uncertainToQuiet: number
  }
  longestUncertainRun: number
  longestUncertainSeconds: number
  rmsDbfs: Record<DetectionState, DistributionStats>
  periodicity: Record<'tracking' | 'uncertain', DistributionStats>
  noiseFloorDbfs: {
    min: number
    max: number
    last: number
  }
}

const RMS_MIN_DBFS = -120
const RMS_MAX_DBFS = 0
const RMS_BINS = 120
const PERIODICITY_BINS = 100

function createHistogram(min: number, max: number, bins: number) {
  const counts = new Uint32Array(bins)
  let count = 0
  let observedMin = Number.POSITIVE_INFINITY
  let observedMax = Number.NEGATIVE_INFINITY

  function add(value: number) {
    if (!Number.isFinite(value)) return
    count++
    observedMin = Math.min(observedMin, value)
    observedMax = Math.max(observedMax, value)
    const position = ((value - min) / (max - min)) * bins
    const index = Math.min(bins - 1, Math.max(0, Math.floor(position)))
    counts[index]++
  }

  function percentile(fraction: number) {
    if (count === 0) return 0
    const target = fraction * count
    let cumulative = 0
    for (let i = 0; i < bins; i++) {
      cumulative += counts[i]
      if (cumulative >= target) return min + ((i + 0.5) / bins) * (max - min)
    }
    return observedMax
  }

  function stats(): DistributionStats {
    return {
      count,
      min: count === 0 ? 0 : observedMin,
      p05: percentile(0.05),
      p50: percentile(0.5),
      p95: percentile(0.95),
      max: count === 0 ? 0 : observedMax,
    }
  }

  function reset() {
    counts.fill(0)
    count = 0
    observedMin = Number.POSITIVE_INFINITY
    observedMax = Number.NEGATIVE_INFINITY
  }

  return { add, stats, reset }
}

const REASONS: readonly DetectionReason[] = [
  'quiet-energy',
  'no-trough',
  'out-of-range',
  'low-periodicity',
  'pitch-change',
  'confirming',
  'octave-pending',
]

export function createSessionDiagnostics() {
  const states: Record<DetectionState, number> = { tracking: 0, quiet: 0, uncertain: 0 }
  const reasons = Object.fromEntries(REASONS.map((reason) => [reason, 0])) as Record<
    DetectionReason,
    number
  >
  const transitions: SessionDiagnosticsSnapshot['transitions'] = {
    trackingToUncertain: 0,
    uncertainToTracking: 0,
    trackingToQuiet: 0,
    quietToTracking: 0,
    quietToUncertain: 0,
    uncertainToQuiet: 0,
  }
  const rms = {
    tracking: createHistogram(RMS_MIN_DBFS, RMS_MAX_DBFS, RMS_BINS),
    quiet: createHistogram(RMS_MIN_DBFS, RMS_MAX_DBFS, RMS_BINS),
    uncertain: createHistogram(RMS_MIN_DBFS, RMS_MAX_DBFS, RMS_BINS),
  }
  const periodicity = {
    tracking: createHistogram(0, 1, PERIODICITY_BINS),
    uncertain: createHistogram(0, 1, PERIODICITY_BINS),
  }

  let frames = 0
  let previous: DetectionState | null = null
  let uncertainRun = 0
  let longestUncertainRun = 0
  let uncertainRunStart = 0
  let longestUncertainSeconds = 0
  let floorMin = Number.POSITIVE_INFINITY
  let floorMax = Number.NEGATIVE_INFINITY
  let floorLast = 0

  function record(frame: FrameDiagnostics) {
    frames++
    states[frame.state]++
    if (frame.reason !== null) reasons[frame.reason]++
    if (previous !== null && previous !== frame.state) {
      if (previous === 'tracking' && frame.state === 'uncertain') transitions.trackingToUncertain++
      else if (previous === 'uncertain' && frame.state === 'tracking')
        transitions.uncertainToTracking++
      else if (previous === 'tracking' && frame.state === 'quiet') transitions.trackingToQuiet++
      else if (previous === 'quiet' && frame.state === 'tracking') transitions.quietToTracking++
      else if (previous === 'quiet' && frame.state === 'uncertain') transitions.quietToUncertain++
      else if (previous === 'uncertain' && frame.state === 'quiet') transitions.uncertainToQuiet++
    }
    previous = frame.state

    if (frame.state === 'uncertain') {
      if (uncertainRun === 0) uncertainRunStart = frame.timeSeconds
      uncertainRun++
      longestUncertainRun = Math.max(longestUncertainRun, uncertainRun)
      longestUncertainSeconds = Math.max(
        longestUncertainSeconds,
        frame.timeSeconds - uncertainRunStart,
      )
    } else {
      uncertainRun = 0
    }

    rms[frame.state].add(frame.rmsDbfs)
    if (frame.state === 'tracking' || frame.state === 'uncertain') {
      periodicity[frame.state].add(frame.periodicity)
    }
    floorMin = Math.min(floorMin, frame.noiseFloorDbfs)
    floorMax = Math.max(floorMax, frame.noiseFloorDbfs)
    floorLast = frame.noiseFloorDbfs
  }

  function snapshot(): SessionDiagnosticsSnapshot {
    return {
      frames,
      states: { ...states },
      reasons: { ...reasons },
      transitions: { ...transitions },
      longestUncertainRun,
      longestUncertainSeconds,
      rmsDbfs: {
        tracking: rms.tracking.stats(),
        quiet: rms.quiet.stats(),
        uncertain: rms.uncertain.stats(),
      },
      periodicity: {
        tracking: periodicity.tracking.stats(),
        uncertain: periodicity.uncertain.stats(),
      },
      noiseFloorDbfs: {
        min: frames === 0 ? 0 : floorMin,
        max: frames === 0 ? 0 : floorMax,
        last: floorLast,
      },
    }
  }

  function reset() {
    frames = 0
    states.tracking = 0
    states.quiet = 0
    states.uncertain = 0
    for (const reason of REASONS) reasons[reason] = 0
    transitions.trackingToUncertain = 0
    transitions.uncertainToTracking = 0
    transitions.trackingToQuiet = 0
    transitions.quietToTracking = 0
    transitions.quietToUncertain = 0
    transitions.uncertainToQuiet = 0
    previous = null
    uncertainRun = 0
    longestUncertainRun = 0
    uncertainRunStart = 0
    longestUncertainSeconds = 0
    rms.tracking.reset()
    rms.quiet.reset()
    rms.uncertain.reset()
    periodicity.tracking.reset()
    periodicity.uncertain.reset()
    floorMin = Number.POSITIVE_INFINITY
    floorMax = Number.NEGATIVE_INFINITY
    floorLast = 0
  }

  return { record, snapshot, reset }
}

export type SessionDiagnostics = ReturnType<typeof createSessionDiagnostics>
