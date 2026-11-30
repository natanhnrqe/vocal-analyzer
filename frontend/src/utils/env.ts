/** Leitura centralizada das variáveis de ambiente do Vite. */

const DEFAULT_API_BASE_URL = 'http://localhost:8000'

/**
 * Retorna a URL base da API sem barra final.
 *
 * Centralizar a leitura evita espalhar `import.meta.env` pelo código e
 * facilita a troca de origem ao empacotar a versão desktop.
 */
export function getApiBaseUrl(): string {
  const env = import.meta.env as { VITE_API_BASE_URL?: string } | undefined
  const configured = env?.VITE_API_BASE_URL?.trim()

  if (!configured) {
    return DEFAULT_API_BASE_URL
  }

  return configured.replace(/\/+$/, '')
}
