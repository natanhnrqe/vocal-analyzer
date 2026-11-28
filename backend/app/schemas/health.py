"""Contrato do endpoint de saúde."""

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    """Resposta de ``GET /health``."""

    status: Literal["ok"] = Field(description="Estado geral do serviço.")
    service: str = Field(description="Nome do serviço.")
    version: str = Field(description="Versão da API em execução.")
    environment: str = Field(description="Ambiente de execução (development, production...).")
    timestamp: datetime = Field(description="Instante UTC em que a resposta foi gerada.")
