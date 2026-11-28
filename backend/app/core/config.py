"""Configuração da aplicação carregada de variáveis de ambiente.

Todas as variáveis usam o prefixo ``VA_`` (por exemplo ``VA_ENVIRONMENT``) e
podem ser definidas em um arquivo ``.env`` na raiz de ``backend/``.
"""

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Configurações tipadas da API.

    Os valores padrão permitem rodar o projeto localmente sem nenhum arquivo
    ``.env``; qualquer valor pode ser sobrescrito por ambiente.
    """

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        env_prefix="VA_",
        extra="ignore",
    )

    app_name: str = "Vocal Analyzer API"
    app_version: str = "0.1.0"
    environment: str = "development"

    # Origens autorizadas a chamar a API pelo navegador (Vite em dev).
    cors_origins: list[str] = [
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]


@lru_cache
def get_settings() -> Settings:
    """Retorna a instância única de configuração da aplicação."""
    return Settings()
