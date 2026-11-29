import type { AnalysisResponse, PitchAnalysis, PitchFrame } from '../../types/analysis'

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
    algorithm: response.algorithm,
    warnings: response.warnings,
  }
}
