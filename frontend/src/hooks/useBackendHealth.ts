import { useCallback, useEffect, useState } from 'react'
import { getHealth } from '../services/api/health'
import type { HealthResponse } from '../types/api'

export type BackendStatus = 'checking' | 'online' | 'offline'

export interface BackendHealthState {
  status: BackendStatus
  data: HealthResponse | null
  error: string | null
  refresh: () => void
}

/** Consulta o endpoint de saúde ao montar e expõe uma função de nova tentativa. */
export function useBackendHealth(): BackendHealthState {
  const [attempt, setAttempt] = useState(0)
  const [status, setStatus] = useState<BackendStatus>('checking')
  const [data, setData] = useState<HealthResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(() => {
    setStatus('checking')
    setError(null)
    setAttempt((current) => current + 1)
  }, [])

  useEffect(() => {
    let cancelled = false

    getHealth()
      .then((response) => {
        if (cancelled) {
          return
        }

        setData(response)
        setStatus('online')
      })
      .catch((cause: unknown) => {
        if (cancelled) {
          return
        }

        setData(null)
        setStatus('offline')
        setError(cause instanceof Error ? cause.message : 'Falha desconhecida ao consultar a API.')
      })

    return () => {
      cancelled = true
    }
  }, [attempt])

  return { status, data, error, refresh }
}
