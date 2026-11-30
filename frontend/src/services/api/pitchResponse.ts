import type { AnalysisResponse, NoteEvent, PitchAnalysis, PitchFrame } from '../../types/analysis'

export function toPitchAnalysis(response: AnalysisResponse): PitchAnalysis {
  return {
    durationSeconds: response.audio.duration_seconds,
    frames: response.pitch_frames.map((frame): PitchFrame => ({
      timeSeconds: frame.time_seconds,
      confidence: frame.confidence,
      ...(frame.voiced
        ? { voiced: true, frequencyHz: frame.frequency_hz }
        : { voiced: false, frequencyHz: null }),
    })),
    notes: response.notes.map((note): NoteEvent => ({
      startSeconds: note.start_seconds,
      endSeconds: note.end_seconds,
      durationSeconds: note.duration_seconds,
      frequencyHz: note.frequency_hz,
      midi: note.midi,
      name: note.name,
      octave: note.octave,
      cents: note.cents,
      confidence: note.confidence,
      pitchCurveHz: note.pitch_curve_hz,
    })),
    algorithm: response.algorithm,
    warnings: response.warnings,
  }
}
