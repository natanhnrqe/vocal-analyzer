"""Dependências compartilhadas pelas rotas."""

from fastapi import Request

from app.core.config import Settings
from app.services.reference_library import ReferenceLibraryService
from app.services.vocal_takes import VocalTakeService


def get_app_settings(request: Request) -> Settings:
    """Recupera as configurações da instância que está atendendo a requisição.

    Usar ``request.app.state`` (em vez do singleton de ``get_settings``) garante
    que testes e múltiplas instâncias da aplicação tenham configurações
    isoladas.
    """
    return request.app.state.settings


def get_reference_service(request: Request) -> ReferenceLibraryService:
    """Serviço da biblioteca construído pela fábrica da aplicação."""
    return request.app.state.reference_service


def get_take_service(request: Request) -> VocalTakeService:
    """Serviço das execuções construído pela fábrica da aplicação."""
    return request.app.state.take_service
