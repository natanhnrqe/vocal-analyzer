"""Endpoint de saúde usado por monitoramento e pelo frontend."""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends

from app.api.dependencies import get_app_settings
from app.core.config import Settings
from app.schemas.common import ErrorResponse
from app.schemas.health import HealthResponse

router = APIRouter(tags=["sistema"])


@router.get(
    "/health",
    response_model=HealthResponse,
    summary="Verifica se a API está no ar",
    responses={500: {"model": ErrorResponse}},
)
async def health(
    settings: Annotated[Settings, Depends(get_app_settings)],
) -> HealthResponse:
    """Retorna o estado do serviço sem tocar em dependências externas."""
    return HealthResponse(
        status="ok",
        service=settings.app_name,
        version=settings.app_version,
        environment=settings.environment,
        timestamp=datetime.now(UTC),
    )
