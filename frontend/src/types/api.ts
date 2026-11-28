/** Contratos HTTP espelhados do backend (app/schemas). */

export interface HealthResponse {
  status: 'ok'
  service: string
  version: string
  environment: string
  timestamp: string
}

export interface ServiceInfo {
  name: string
  version: string
  environment: string
  docs_url: string
  health_url: string
}

export interface ApiErrorDetail {
  code: string
  message: string
}

export interface ApiErrorBody {
  error: ApiErrorDetail
}
