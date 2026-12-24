import type { ApiErrorBody } from '../../types/api'
import { getApiBaseUrl } from '../../utils/env.ts'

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

export interface DownloadedFile {
  blob: Blob
  filename: string | null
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

/** Extrai o nome sugerido pelo servidor em Content-Disposition. */
export function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null

  const encoded = /filename\*=UTF-8''([^;]+)/i.exec(header)
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1])
    } catch {
      return encoded[1]
    }
  }

  const quoted = /filename="([^"]+)"/i.exec(header)
  if (quoted) return quoted[1]

  const plain = /filename=([^;]+)/i.exec(header)
  return plain ? plain[1].trim() : null
}

async function performRequest(
  path: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController()
  const externalSignal = init.signal ?? undefined
  let timedOut = false
  const timeoutId = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const headers = new Headers(init.headers)
  const onExternalAbort = () => controller.abort()

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort()
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true })
    }
  }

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

    return response
  } catch (error) {
    if (error instanceof ApiError) {
      throw error
    }

    if (externalSignal?.aborted) {
      throw new ApiError('A requisição foi cancelada.', 0, 'aborted')
    }

    if (
      timedOut ||
      (error instanceof DOMException && error.name === 'AbortError') ||
      (error instanceof Error && error.name === 'AbortError')
    ) {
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
    externalSignal?.removeEventListener('abort', onExternalAbort)
  }
}

/** Indica que a requisição foi abortada pelo chamador (não é falha de rede). */
export function isApiAbort(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'aborted'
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
  const response = await performRequest(path, init, timeoutMs)

  if (response.status === 204) {
    return undefined as T
  }

  try {
    return (await response.json()) as T
  } catch {
    throw new ApiError(
      'A API respondeu com um corpo inválido.',
      response.status,
      'invalid_response',
    )
  }
}

/** Baixa um arquivo binário e devolve o nome sugerido pelo servidor. */
export async function apiDownload(
  path: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<DownloadedFile> {
  const response = await performRequest(path, init, timeoutMs)

  return {
    blob: await response.blob(),
    filename: filenameFromDisposition(response.headers.get('Content-Disposition')),
  }
}
