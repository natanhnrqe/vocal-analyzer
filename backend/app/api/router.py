"""Agregador de rotas.

Novas rotas (áudio, análises, músicas) devem ser registradas aqui para que
``app.main`` continue com uma única responsabilidade: montar a aplicação.
"""

from fastapi import APIRouter

from app.api.routes import analysis, health, meta, midi, references, takes

router = APIRouter()
router.include_router(health.router)
router.include_router(meta.router)
router.include_router(analysis.router)
router.include_router(midi.router)
router.include_router(references.router)
router.include_router(takes.router)
