import type { HealthResponse } from '../../types/api'
import { apiRequest } from './client'

/** Consulta o estado da API. */
export function getHealth(): Promise<HealthResponse> {
  return apiRequest<HealthResponse>('/health')
}
