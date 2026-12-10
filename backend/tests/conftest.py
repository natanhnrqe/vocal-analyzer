"""Fixtures compartilhadas pelos testes da API."""

from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings
from app.main import create_app


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    """Cliente HTTP com configuração isolada de teste."""
    settings = Settings(
        environment="test",
        cors_origins=["http://localhost:5173"],
        database_path=tmp_path / "test.sqlite3",
        reference_audio_dir=tmp_path / "reference_audio",
    )
    with TestClient(create_app(settings)) as test_client:
        yield test_client
