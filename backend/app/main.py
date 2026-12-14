"""Ponto de entrada da API do Vocal Analyzer.

Execução local::

    uv run uvicorn app.main:app --reload
"""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.router import router as api_router
from app.core.config import Settings, get_settings
from app.core.errors import register_exception_handlers
from app.persistence.reference_repository import SqliteReferenceRepository
from app.persistence.take_repository import SqliteTakeRepository
from app.reference.storage import LocalReferenceAudioStorage
from app.services.reference_library import ReferenceLibraryService
from app.services.vocal_takes import VocalTakeService


def create_app(settings: Settings | None = None) -> FastAPI:
    """Cria a aplicação FastAPI.

    A fábrica recebe ``Settings`` opcional para facilitar testes e permitir
    configurações diferentes por ambiente.
    """
    settings = settings or get_settings()

    application = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        description="API do Vocal Analyzer para estimar a frequência fundamental da voz.",
        docs_url="/docs",
        redoc_url="/redoc",
        openapi_url="/openapi.json",
    )

    application.state.settings = settings
    application.state.reference_service = ReferenceLibraryService(
        repository=SqliteReferenceRepository(settings.database_path),
        storage=LocalReferenceAudioStorage(settings.reference_audio_dir),
        max_audio_bytes=settings.reference_max_audio_bytes,
        max_duration_seconds=settings.reference_max_duration_seconds,
        comparison_max_duration_seconds=settings.reference_comparison_max_duration_seconds,
        demucs_python=settings.reference_demucs_python,
    )
    application.state.take_service = VocalTakeService(
        repository=SqliteTakeRepository(settings.database_path)
    )

    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["*"],
    )

    register_exception_handlers(application)
    application.include_router(api_router)

    return application


app = create_app()
