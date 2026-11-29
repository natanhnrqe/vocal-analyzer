import type { ApiErrorBody } from '../../types/api'
import { getApiBaseUrl } from '../../utils/env'

const DEFAULT_TIMEOUT_MS = 10_000

/** Erro padronizado para falhas de rede, timeout e respostas HTTP de erro. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(message: string, status: number, code: string) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null || !('error' in value)) {
    return false
  }

  const { error } = value as { error: unknown }

  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    'message' in error &&
    typeof (error as { code: unknown }).code === 'string' &&
    typeof (error as { message: unknown }).message === 'string'
  )
}

async function toApiError(response: Response): Promise<ApiError> {
  try {
    const body: unknown = await response.json()

    if (isApiErrorBody(body)) {
      return new ApiError(body.error.message, response.status, body.error.code)
    }
  } catch {
    // Corpo vazio ou não JSON: cai no erro genérico abaixo.
  }

  return new ApiError(
    `A API respondeu com status ${response.status}.`,
    response.status,
    'http_error',
  )
}

/**
 * Executa uma requisição JSON contra a API.
 *
 * Centraliza base URL, timeout, cabeçalhos e tradução de erros para que os
 * serviços de domínio (health, áudio, análise) fiquem triviais.
 */
export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs)
  const headers = new Headers(init.headers)

  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json')
  }

  try {
    const response = await fetch(`${getApiBaseUrl()}${path}`, {
      ...init,
      headers,
      signal: controller.signal,
    })

    if (!response.ok) {
      throw await toApiError(response)
    }

    if (response.status === 204) {
      return undefined as T
    }

    return (await response.json()) as T
  } catch (error) {
    if (error instanceof ApiError) {
      throw error
    }

    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ApiError(
        'A API demorou demais para responder. Verifique se o backend está em execução.',
        0,
        'timeout',
      )
    }

    throw new ApiError(
      'Não foi possível conectar à API. Verifique se o backend está em execução.',
      0,
      'network_error',
    )
  } finally {
    clearTimeout(timeoutId)
  }
}
