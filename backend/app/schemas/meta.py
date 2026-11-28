"""Contrato do endpoint raiz, que descreve o serviço."""

from pydantic import BaseModel, Field


class ServiceInfo(BaseModel):
    """Resposta de ``GET /``."""

    name: str = Field(description="Nome do serviço.")
    version: str = Field(description="Versão da API em execução.")
    environment: str = Field(description="Ambiente de execução.")
    docs_url: str = Field(description="Caminho da documentação interativa (Swagger UI).")
    health_url: str = Field(description="Caminho do endpoint de saúde.")
