import type {
  AnalysisResponse,
  PitchAnalysis,
  PitchAnalysisConfig,
  PitchParameters,
} from '../../types/analysis'
import { apiRequest } from './client'
import { toPitchAnalysis } from './pitchResponse'

const PITCH_PATH = '/analysis/pitch'
const ANALYSIS_TIMEOUT_MS = 120_000

export function getPitchConfig(): Promise<PitchAnalysisConfig> {
  return apiRequest<PitchAnalysisConfig>(PITCH_PATH + '/config')
}

export async function requestPitchAnalysis(
  audio: Blob,
  parameters: PitchParameters,
): Promise<PitchAnalysis> {
  const query = new URLSearchParams({
    fmin_hz: String(parameters.fminHz),
    fmax_hz: String(parameters.fmaxHz),
  })
  const response = await apiRequest<AnalysisResponse>(
    PITCH_PATH + '?' + query,
    {
      method: 'POST',
      headers: { 'Content-Type': audio.type || 'application/octet-stream' },
      body: audio,
    },
    ANALYSIS_TIMEOUT_MS,
  )
  return toPitchAnalysis(response)
}
