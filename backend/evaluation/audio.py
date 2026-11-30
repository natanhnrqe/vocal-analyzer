"""Adaptador de arquivos locais para a preparação de áudio compartilhada."""

from pathlib import Path

from app.audio_engine.audio import AudioLoadError as AudioLoadError
from app.audio_engine.audio import LoadedAudio as LoadedAudio
from app.audio_engine.audio import load_audio as load_shared_audio


def load_audio(path: Path, target_sample_rate_hz: int) -> LoadedAudio:
    """Lê um áudio do manifesto e inclui o caminho nas falhas de avaliação."""
    audio_path = Path(path)
    if not audio_path.exists():
        raise AudioLoadError(f"Áudio não encontrado: {audio_path}")
    try:
        return load_shared_audio(audio_path, target_sample_rate_hz)
    except AudioLoadError as error:
        raise AudioLoadError(f"{audio_path}: {error}") from error
