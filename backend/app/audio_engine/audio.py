"""Decodificação de áudio e reamostragem usadas pelo laboratório e pela avaliação.

O formato é identificado pelo conteúdo (magic bytes), nunca pela extensão ou
pelo ``Content-Type``. WAV, FLAC, OGG e MP3 são lidos pelo SoundFile/libsndfile;
M4A/MP4 e AAC ADTS usam o FFmpeg empacotado pelo ``imageio-ffmpeg``.

A entrada é sempre convertida para a taxa do pipeline e mantém a quantidade
original de canais para o metadado; o motor de pitch faz o downmix para mono
antes do pYIN. Nenhum arquivo do usuário é sobrescrito: tudo é decodificado em
memória.
"""

from __future__ import annotations

import subprocess
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import BinaryIO

import librosa
import numpy as np
import soundfile as sf
from librosa.util.exceptions import ParameterError

DEFAULT_ANALYSIS_SAMPLE_RATE_HZ = 22050
MIN_SAMPLE_RATE_HZ = 8000
MAX_SAMPLE_RATE_HZ = 192000
MIN_CHANNELS = 1
MAX_CHANNELS = 2
_UNSUPPORTED_FORMAT_MESSAGE = (
    "Formato de áudio não suportado. Envie WAV, MP3, FLAC, OGG ou M4A/AAC."
)


class AudioLoadError(ValueError):
    """Áudio ilegível ou incompatível com a análise."""


class AudioDurationError(AudioLoadError):
    """Áudio acima do limite de duração solicitado."""


@dataclass(frozen=True, slots=True)
class AudioInfo:
    """Metadados técnicos obtidos sem manter o áudio decodificado em memória."""

    format: str
    sample_rate_hz: int
    channels: int
    duration_seconds: float


@dataclass(frozen=True, slots=True)
class LoadedAudio:
    """Amostras float64, com eixo 0 representando o tempo.

    ``channels`` é a quantidade de canais do arquivo original. Para arquivos
    estéreo, ``samples`` continua 2-D ``(amostras, canais)``; o downmix para
    mono acontece no motor de pitch.
    """

    samples: np.ndarray
    sample_rate_hz: int
    original_sample_rate_hz: int
    channels: int
    format: str = "WAV"

    @property
    def duration_seconds(self) -> float:
        return self.samples.shape[0] / self.sample_rate_hz


def detect_audio_format(data: bytes) -> str | None:
    """Identifica o formato pelo conteúdo, sem confiar em extensão ou MIME."""
    if len(data) >= 12 and data[:4] in {b"RIFF", b"RF64"} and data[8:12] == b"WAVE":
        return "WAV"
    if data[:4] == b"fLaC":
        return "FLAC"
    if data[:4] == b"OggS":
        return "OGG"
    if len(data) >= 8 and data[4:8] == b"ftyp":
        return "M4A"
    if data[:3] == b"ID3":
        return "MP3"
    if len(data) < 2:
        return None

    first, second = data[0], data[1]
    if first == 0xFF and (second & 0xE0) == 0xE0:
        # MPEG audio (MP3): camada diferente de zero.
        if (second & 0x06) != 0:
            return "MP3"
        # AAC ADTS: sincronismo de 12 bits e camada zero.
        if (second & 0xF6) == 0xF0:
            return "AAC"

    return None


def load_audio(
    source: Path | BinaryIO,
    target_sample_rate_hz: int,
    *,
    max_duration_seconds: float | None = None,
) -> LoadedAudio:
    """Decodifica, valida e reamostra um arquivo de áudio para o pipeline.

    O arquivo pode ser mono ou estéreo. Formatos com mais de dois canais são
    rejeitados para manter o comportamento do laboratório. A duração é
    verificada antes de carregar o sinal inteiro quando o decodificador permite.
    """
    if target_sample_rate_hz <= 0:
        raise AudioLoadError("target_sample_rate_hz deve ser positivo.")

    raw = _read_source(source)
    if not raw:
        raise AudioLoadError("O arquivo de áudio está vazio.")

    audio_format = detect_audio_format(raw)
    if audio_format is None:
        raise AudioLoadError(_UNSUPPORTED_FORMAT_MESSAGE)

    if audio_format in {"M4A", "AAC"}:
        samples, sample_rate_hz, channels = _decode_with_ffmpeg(raw, max_duration_seconds)
    else:
        try:
            samples, sample_rate_hz, channels = _decode_with_soundfile(raw, max_duration_seconds)
        except AudioDurationError:
            raise
        except AudioLoadError:
            # Alguns codecs OGG/MP3 dependem da versão do libsndfile; o FFmpeg
            # serve como fallback sem mudar a validação de formato.
            if audio_format not in {"MP3", "OGG"}:
                raise
            samples, sample_rate_hz, channels = _decode_with_ffmpeg(raw, max_duration_seconds)

    _validate_sample_rate(sample_rate_hz)
    if channels not in {MIN_CHANNELS, MAX_CHANNELS}:
        raise AudioLoadError("O áudio deve ser mono ou estéreo.")
    if samples.size == 0:
        raise AudioLoadError("O áudio não contém amostras.")
    if not np.all(np.isfinite(samples)):
        raise AudioLoadError("O áudio está vazio ou contém amostras inválidas.")

    duration_seconds = samples.shape[0] / sample_rate_hz
    if max_duration_seconds is not None and duration_seconds > max_duration_seconds:
        raise AudioDurationError(f"O áudio deve ter até {max_duration_seconds:g} segundos.")

    if sample_rate_hz != target_sample_rate_hz:
        try:
            samples = librosa.resample(
                samples,
                orig_sr=sample_rate_hz,
                target_sr=target_sample_rate_hz,
                res_type="soxr_hq",
                axis=0,
            )
        except (TypeError, ValueError, ParameterError) as error:
            raise AudioLoadError("Não foi possível preparar o áudio para análise.") from error

    return LoadedAudio(
        samples=np.ascontiguousarray(samples, dtype=np.float64),
        sample_rate_hz=target_sample_rate_hz,
        original_sample_rate_hz=sample_rate_hz,
        channels=channels,
        format=audio_format,
    )


def probe_audio(data: bytes, *, max_duration_seconds: float | None = None) -> AudioInfo:
    """Lê os metadados de um áudio validando conteúdo, canais e duração.

    WAV, FLAC, OGG e MP3 usam apenas o cabeçalho do SoundFile mais um bloco
    curto de amostras para confirmar que o arquivo é decodificável. M4A/AAC
    passam pelo FFmpeg já empacotado, em taxa reduzida, porque o libsndfile não
    os lê. O formato é sempre detectado pelo conteúdo.
    """
    if not data:
        raise AudioLoadError("O arquivo de áudio está vazio.")

    audio_format = detect_audio_format(data)
    if audio_format is None:
        raise AudioLoadError(_UNSUPPORTED_FORMAT_MESSAGE)

    if audio_format in {"WAV", "FLAC", "OGG", "MP3"}:
        try:
            return _probe_with_soundfile(data, audio_format, max_duration_seconds)
        except AudioDurationError:
            raise
        except AudioLoadError:
            if audio_format not in {"MP3", "OGG"}:
                raise

    # FFmpeg cobre M4A/AAC e serve de fallback para MP3/OGG exóticos. A taxa
    # reduzida mantém memória baixa; os metadados originais são preservados.
    loaded = load_audio(
        BytesIO(data),
        MIN_SAMPLE_RATE_HZ,
        max_duration_seconds=max_duration_seconds,
    )
    return AudioInfo(
        format=loaded.format,
        sample_rate_hz=loaded.original_sample_rate_hz,
        channels=loaded.channels,
        duration_seconds=loaded.duration_seconds,
    )


def _probe_with_soundfile(
    data: bytes,
    audio_format: str,
    max_duration_seconds: float | None,
) -> AudioInfo:
    try:
        with sf.SoundFile(BytesIO(data)) as handle:
            sample_rate_hz = int(handle.samplerate)
            channels = int(handle.channels)
            _validate_sample_rate(sample_rate_hz)
            if channels not in {MIN_CHANNELS, MAX_CHANNELS}:
                raise AudioLoadError("O áudio deve ser mono ou estéreo.")
            if handle.frames == 0:
                raise AudioLoadError("O áudio não contém amostras.")

            duration_seconds = handle.frames / sample_rate_hz
            if max_duration_seconds is not None and duration_seconds > max_duration_seconds:
                raise AudioDurationError(f"O áudio deve ter até {max_duration_seconds:g} segundos.")

            block = handle.read(frames=min(2048, int(handle.frames)), dtype="float64")
            if block.size == 0 or not np.all(np.isfinite(block)):
                raise AudioLoadError("O áudio está vazio ou contém amostras inválidas.")
    except AudioLoadError:
        raise
    except (sf.SoundFileError, OSError, ValueError) as error:
        raise AudioLoadError("Não foi possível decodificar o áudio.") from error

    return AudioInfo(
        format=audio_format,
        sample_rate_hz=sample_rate_hz,
        channels=channels,
        duration_seconds=duration_seconds,
    )


def _read_source(source: Path | BinaryIO) -> bytes:
    if isinstance(source, Path):
        try:
            return source.read_bytes()
        except OSError as error:
            raise AudioLoadError("Não foi possível ler o arquivo de áudio.") from error

    try:
        data = source.read()
    except (OSError, ValueError) as error:
        raise AudioLoadError("Não foi possível ler o arquivo de áudio.") from error
    if not isinstance(data, (bytes, bytearray)):
        raise AudioLoadError("O arquivo de áudio não pôde ser lido.")
    return bytes(data)


def _decode_with_soundfile(
    data: bytes,
    max_duration_seconds: float | None,
) -> tuple[np.ndarray, int, int]:
    try:
        with sf.SoundFile(BytesIO(data)) as handle:
            sample_rate_hz = int(handle.samplerate)
            channels = int(handle.channels)
            if sample_rate_hz <= 0:
                raise AudioLoadError("Taxa de amostragem inválida.")
            if channels not in {MIN_CHANNELS, MAX_CHANNELS}:
                raise AudioLoadError("O áudio deve ser mono ou estéreo.")
            if handle.frames == 0:
                raise AudioLoadError("O áudio não contém amostras.")
            if (
                max_duration_seconds is not None
                and handle.frames / sample_rate_hz > max_duration_seconds
            ):
                raise AudioDurationError(f"O áudio deve ter até {max_duration_seconds:g} segundos.")
            samples = handle.read(dtype="float64")
    except AudioLoadError:
        raise
    except (sf.SoundFileError, OSError, ValueError) as error:
        raise AudioLoadError("Não foi possível decodificar o áudio.") from error

    return samples, sample_rate_hz, channels


def _decode_with_ffmpeg(
    data: bytes,
    max_duration_seconds: float | None,
) -> tuple[np.ndarray, int, int]:
    command = [
        _ffmpeg_executable(),
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        "pipe:0",
        "-vn",
        "-map",
        "0:a:0",
    ]
    if max_duration_seconds is not None:
        # Decodifica um segundo além do limite para distinguir um arquivo
        # exatamente no limite de um arquivo acima dele.
        command.extend(["-t", f"{max_duration_seconds + 1.0:.3f}"])
    command.extend(["-f", "wav", "-acodec", "pcm_f32le", "pipe:1"])

    try:
        completed = subprocess.run(
            command,
            input=data,
            capture_output=True,
            check=False,
            timeout=60,
        )
    except (OSError, subprocess.SubprocessError) as error:
        raise AudioLoadError("Não foi possível decodificar o áudio.") from error

    if completed.returncode != 0 or not completed.stdout:
        raise AudioLoadError("Não foi possível decodificar o áudio.")

    return _decode_with_soundfile(completed.stdout, max_duration_seconds)


def _ffmpeg_executable() -> str:
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except (ImportError, OSError, RuntimeError) as error:
        raise AudioLoadError("Decodificação de áudio indisponível neste servidor.") from error


def _validate_sample_rate(sample_rate_hz: int) -> None:
    if not MIN_SAMPLE_RATE_HZ <= sample_rate_hz <= MAX_SAMPLE_RATE_HZ:
        raise AudioLoadError(
            "Taxa de amostragem não suportada: "
            f"use entre {MIN_SAMPLE_RATE_HZ} e {MAX_SAMPLE_RATE_HZ} Hz."
        )
