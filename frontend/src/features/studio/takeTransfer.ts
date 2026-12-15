import type { LiveEvent, LiveObservation } from '../../audio/live/protocol.ts'
import type {
  VocalTakeDetail,
  VocalTakeEvent,
  VocalTakeObservation,
  VocalTakePass,
  VocalTakeSummary,
} from '../../types/take.ts'

/** Converte eventos ao vivo para o contrato persistido, sem decimar nada. */
export function liveEventToTake(event: LiveEvent): VocalTakeEvent {
  if (event.type === 'gap') {
    return {
      type: 'gap',
      start_seconds: event.startSeconds,
      end_seconds: event.endSeconds,
    }
  }
  return {
    type: 'observation',
    time_seconds: event.frame.timeSeconds,
    raw_hz: event.rawHz,
    smoothed_hz: event.frame.frequencyHz,
    confidence: event.frame.confidence,
    voiced: event.frame.voiced,
    state: event.state,
  }
}

export function livePassesToTake(passes: readonly (readonly LiveEvent[])[]): VocalTakePass[] {
  return passes.map((events) => ({ events: events.map(liveEventToTake) }))
}

/** Reconstitui a captura em memória exatamente como o detector a publicou. */
export function takeEventToLive(event: VocalTakeEvent): LiveEvent {
  if (event.type === 'gap') {
    return { type: 'gap', startSeconds: event.start_seconds, endSeconds: event.end_seconds }
  }
  return takeObservationToLive(event)
}

function takeObservationToLive(event: VocalTakeObservation): LiveObservation {
  const voiced = event.voiced && event.smoothed_hz !== null
  return {
    type: 'observation',
    state: event.state,
    rawHz: event.raw_hz,
    frame: voiced
      ? {
          timeSeconds: event.time_seconds,
          confidence: event.confidence,
          voiced: true,
          frequencyHz: event.smoothed_hz as number,
        }
      : {
          timeSeconds: event.time_seconds,
          confidence: event.confidence,
          voiced: false,
          frequencyHz: null,
        },
  }
}

export function takePassesToLive(take: VocalTakeDetail): LiveEvent[][] {
  return take.passes.map((passage) => passage.events.map(takeEventToLive))
}

export function takeSummaryOf(detail: VocalTakeDetail): VocalTakeSummary {
  return {
    id: detail.id,
    reference_id: detail.reference_id,
    name: detail.name,
    created_at: detail.created_at,
    duration_seconds: detail.duration_seconds,
    pass_count: detail.pass_count,
    sample_count: detail.sample_count,
    voiced_sample_count: detail.voiced_sample_count,
    gap_count: detail.gap_count,
    schema_version: detail.schema_version,
    practice_start_seconds: detail.practice_start_seconds,
    practice_end_seconds: detail.practice_end_seconds,
  }
}
