"""Endpoint raiz com informações básicas do serviço."""

from typing import Annotated

from fastapi import APIRouter, Depends

from app.api.dependencies import get_app_settings
from app.core.config import Settings
from app.schemas.meta import ServiceInfo

router = APIRouter(tags=["sistema"])


@router.get("/", response_model=ServiceInfo, summary="Descreve o serviço")
async def service_info(
    settings: Annotated[Settings, Depends(get_app_settings)],
) -> ServiceInfo:
    """Aponta para a documentação e para o endpoint de saúde."""
    return ServiceInfo(
        name=settings.app_name,
        version=settings.app_version,
        environment=settings.environment,
        docs_url="/docs",
        health_url="/health",
    )
