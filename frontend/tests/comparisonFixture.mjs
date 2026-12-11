/** Contrato de comparação mínimo e completo para os testes puros do frontend. */

function note(id, midi, start, end, name, octave) {
  return {
    id,
    midi,
    name,
    octave,
    frequency_hz: 440,
    start_seconds: start,
    end_seconds: end,
    duration_seconds: end - start,
    cents: 0,
    confidence: 0.9,
  }
}

function assessment(verdict, referenceId, executionId, referenceMidi, executionMidi) {
  return {
    verdict,
    reference_note_id: referenceId,
    user_note_id: executionId,
    reference_start_seconds: referenceId === null ? null : 0,
    reference_end_seconds: referenceId === null ? null : 0.5,
    reference_midi: referenceMidi,
    user_start_seconds: executionId === null ? null : 0,
    user_end_seconds: executionId === null ? null : 0.5,
    user_midi: executionMidi,
    cents_offset: verdict === 'correct' ? 0 : 12,
    timing_offset_seconds: 0.02,
    duration_ratio: 1,
    pitch_score: verdict === 'correct' ? 1 : 0.4,
    timing_score: 1,
    duration_score: 1,
    score: verdict === 'correct' ? 1 : 0.5,
  }
}

export function comparisonResult() {
  return {
    alignment_offset_seconds: 0.25,
    alignment_confidence: 0.9,
    reference_notes: [
      note('ref-a', 60, 0, 0.5, 'C', 4),
      note('ref-b', 62, 0.5, 1, 'D', 4),
      note('ref-missed', 64, 1, 1.5, 'E', 4),
    ],
    user_notes: [note('take-a', 60, 0, 0.5, 'C', 4), note('take-extra', 67, 2, 2.5, 'G', 4)],
    assessments: [
      assessment('correct', 'ref-a', 'take-a', 60, 60),
      assessment('sharp', 'ref-b', null, 62, null),
      assessment('missed', 'ref-missed', null, 64, null),
      assessment('extra', null, 'take-extra', null, 67),
    ],
    summary: {
      total_reference_notes: 3,
      evaluated_reference_notes: 2,
      correct: 1,
      sharp: 1,
      flat: 0,
      octave: 0,
      wrong_note: 0,
      missed: 1,
      extra: 1,
      overall_score: 70,
      pitch_accuracy: 0.7,
      timing_accuracy: 0.9,
      duration_accuracy: 0.9,
      mean_absolute_cents: 12,
      alignment_offset_seconds: 0.25,
      alignment_confidence: 0.9,
    },
    config: {
      match_window_seconds: 0.5,
      onset_tolerance_seconds: 0.08,
      duration_tolerance_ratio: 0.35,
      pitch_tolerance_cents: 35,
      wrong_note_cents: 100,
      octave_tolerance_cents: 1200,
    },
    algorithm: null,
    warnings: [],
    user_pitch_trajectory: [
      { time_seconds: 0, frequency_hz: 261.63, confidence: 0.9 },
      { time_seconds: 0.5, frequency_hz: null, confidence: 0 },
      { time_seconds: 1, frequency_hz: 392, confidence: 0.8 },
    ],
  }
}
