"""Schemas reutilizados por mais de um endpoint."""

from pydantic import BaseModel, Field


class ErrorDetail(BaseModel):
    """Detalhe de um erro retornado pela API."""

    code: str = Field(description="Código estável para tratamento programático.")
    message: str = Field(description="Mensagem legível para humanos.")


class ErrorResponse(BaseModel):
    """Envelope padrão de erro da API."""

    error: ErrorDetail
