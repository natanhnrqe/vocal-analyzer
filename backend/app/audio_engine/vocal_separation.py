"""Run the optional local Demucs environment on a normalized, time-aligned mix."""

from __future__ import annotations

import logging
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import soundfile as sf

from app.audio_engine.audio import DEFAULT_ANALYSIS_SAMPLE_RATE_HZ, LoadedAudio, load_audio
from app.reference.errors import ReferenceExtractionError

logger = logging.getLogger(__name__)


def isolate_vocals(path: Path, python: Path, max_duration_seconds: float) -> LoadedAudio:
    with TemporaryDirectory(prefix="vocal-analyzer-") as temporary:
        directory = Path(temporary)
        mix = directory / "mix.wav"
        audio = load_audio(path, 44100, max_duration_seconds=max_duration_seconds)
        sf.write(mix, audio.samples, audio.sample_rate_hz, subtype="PCM_16")
        del audio
        model = "htdemucs"
        try:
            subprocess.run(
                [
                    str(python.resolve()),
                    "-m",
                    "demucs",
                    "--two-stems",
                    "vocals",
                    "--name",
                    model,
                    "--device",
                    "cpu",
                    "--out",
                    str(directory),
                    str(mix),
                ],
                check=True,
                capture_output=True,
                timeout=720,
            )
        except subprocess.TimeoutExpired as error:
            raise ReferenceExtractionError(
                "A separação de vocais excedeu o tempo limite. Envie a faixa vocal isolada.",
                code="reference_separation_failed",
            ) from error
        except (OSError, subprocess.CalledProcessError) as error:
            if isinstance(error, subprocess.CalledProcessError):
                logger.warning("Demucs: %s", error.stderr[-2000:].decode(errors="replace"))
            raise ReferenceExtractionError(
                "O Demucs não conseguiu separar a voz. "
                "Verifique a instalação ou envie a faixa vocal isolada.",
                code="reference_separation_failed",
            ) from error

        return load_audio(
            directory / model / "mix" / "vocals.wav",
            DEFAULT_ANALYSIS_SAMPLE_RATE_HZ,
            # Resampling can round the last sample across the upload duration limit.
            max_duration_seconds=max_duration_seconds + 0.1,
        )
