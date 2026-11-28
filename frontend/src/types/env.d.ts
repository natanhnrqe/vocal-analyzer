/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** URL base da API do Vocal Analyzer. Padrão: http://localhost:8000 */
  readonly VITE_API_BASE_URL?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
