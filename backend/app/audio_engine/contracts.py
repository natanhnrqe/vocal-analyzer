"""Contratos de domínio da análise vocal.

Estes tipos descrevem o resultado do motor de áudio e **não** dependem de
FastAPI nem de Pydantic. A borda HTTP os converte para os schemas de
``app.schemas.analysis``.

Convenções:

- Tempo em segundos, relativo ao início do áudio analisado.
- Frequência em hertz (Hz).
- Confiança em ``[0, 1]``, sem garantia de calibração probabilística.
- ``PitchFrame`` representa uma janela de análise; ``NoteEvent`` representa um
  evento musical segmentado; ``AnalysisResult`` agrega os dois.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass
from types import MappingProxyType

from app.audio_engine.notes import NOTE_NAMES, describe_frequency

# Tolerância para comparações de ponto flutuante em fronteiras de tempo.
_TIME_EPSILON = 1e-6


def _require_finite(value: float, field: str) -> None:
    if not math.isfinite(value):
        raise ValueError(f"{field} deve ser finito.")


def _require_non_negative(value: float, field: str) -> None:
    _require_finite(value, field)
    if value < 0:
        raise ValueError(f"{field} não pode ser negativo.")


def _require_positive(value: float, field: str) -> None:
    _require_finite(value, field)
    if value <= 0:
        raise ValueError(f"{field} deve ser positivo.")


def _require_confidence(value: float) -> None:
    _require_finite(value, "confidence")
    if not 0.0 <= value <= 1.0:
        raise ValueError("confidence deve estar no intervalo [0, 1].")


@dataclass(frozen=True, slots=True)
class PitchFrame:
    """Estimativa de F0 em uma janela de análise.

    Um frame sem pitch (silêncio, ruído ou consoante) é representado por
    ``voiced=False`` e ``frequency_hz=None``. Nunca force um frame sem pitch a
    virar nota.
    """

    time_seconds: float
    """Instante de referência do frame (centro da janela), em segundos."""

    frequency_hz: float | None
    """F0 estimada em Hz, ou ``None`` quando não há pitch."""

    confidence: float
    """Confiança do estimador em ``[0, 1]``; não é probabilidade calibrada."""

    voiced: bool
    """Indica se o frame contém pitch periódico confiável."""

    def __post_init__(self) -> None:
        _require_non_negative(self.time_seconds, "time_seconds")
        _require_confidence(self.confidence)

        if self.voiced and self.frequency_hz is None:
            raise ValueError("Um frame voiced exige frequency_hz.")
        if not self.voiced and self.frequency_hz is not None:
            raise ValueError("Um frame não voiced não pode ter frequency_hz.")
        if self.frequency_hz is not None:
            _require_positive(self.frequency_hz, "frequency_hz")


@dataclass(frozen=True, slots=True)
class NoteEvent:
    """Nota musical segmentada a partir de um contorno de F0.

    ``midi``, ``name``, ``octave`` e ``cents`` são derivados de
    ``frequency_hz`` e validados para permanecerem consistentes. ``cents`` é o
    desvio em relação à nota temperada mais próxima, no intervalo ``[-50, 50]``.
    """

    start_seconds: float
    """Início da nota, em segundos."""

    end_seconds: float
    """Fim da nota, em segundos (exclusivo)."""

    frequency_hz: float
    """Frequência representativa da nota (por exemplo, mediana da F0), em Hz."""

    midi: int
    """Nota MIDI inteira (0-127)."""

    name: str
    """Nome da nota sem oitava (``C``, ``C#``, ...)."""

    octave: int
    """Oitava científica; MIDI 60 = C4."""

    cents: float
    """Desvio médio em cents em relação à nota temperada."""

    confidence: float
    """Confiança agregada da nota em ``[0, 1]``."""

    pitch_curve_hz: tuple[float, ...] | None = None
    """Contorno de F0 dentro da nota, reservado para vibrato/transições.

    Ainda não é populado nesta etapa; existe para evitar perda de informação
    quando a segmentação for implementada.
    """

    def __post_init__(self) -> None:
        _require_non_negative(self.start_seconds, "start_seconds")
        _require_finite(self.end_seconds, "end_seconds")
        if self.end_seconds <= self.start_seconds:
            raise ValueError("end_seconds deve ser maior que start_seconds.")

        _require_positive(self.frequency_hz, "frequency_hz")
        _require_confidence(self.confidence)

        if not isinstance(self.midi, int) or not 0 <= self.midi <= 127:
            raise ValueError("midi deve ser um inteiro entre 0 e 127.")
        if self.name not in NOTE_NAMES:
            raise ValueError(f"name inválido: {self.name!r}.")
        if self.name != NOTE_NAMES[self.midi % 12]:
            raise ValueError("name não corresponde ao midi informado.")
        if self.octave != self.midi // 12 - 1:
            raise ValueError("octave não corresponde ao midi informado.")
        if not -50.0 <= self.cents <= 50.0:
            raise ValueError("cents deve estar no intervalo [-50, 50].")

        if self.pitch_curve_hz is not None:
            if len(self.pitch_curve_hz) == 0:
                raise ValueError("pitch_curve_hz, quando informado, não pode ser vazio.")
            for frequency in self.pitch_curve_hz:
                _require_positive(frequency, "pitch_curve_hz")

    @property
    def duration_seconds(self) -> float:
        """Duração da nota em segundos."""
        return self.end_seconds - self.start_seconds

    @classmethod
    def from_frequency(
        cls,
        *,
        start_seconds: float,
        end_seconds: float,
        frequency_hz: float,
        confidence: float,
        pitch_curve_hz: tuple[float, ...] | None = None,
    ) -> NoteEvent:
        """Cria um evento derivando nome, oitava, MIDI e cents da frequência."""
        description = describe_frequency(frequency_hz)
        return cls(
            start_seconds=start_seconds,
            end_seconds=end_seconds,
            frequency_hz=frequency_hz,
            midi=description.midi,
            name=description.name,
            octave=description.octave,
            cents=description.cents,
            confidence=confidence,
            pitch_curve_hz=pitch_curve_hz,
        )


@dataclass(frozen=True, slots=True)
class AudioMetadata:
    """Metadados básicos do áudio analisado."""

    sample_rate_hz: int
    """Taxa de amostragem em Hz."""

    duration_seconds: float
    """Duração do áudio em segundos."""

    channels: int
    """Número de canais do áudio original."""

    def __post_init__(self) -> None:
        if not isinstance(self.sample_rate_hz, int) or self.sample_rate_hz <= 0:
            raise ValueError("sample_rate_hz deve ser um inteiro positivo.")
        _require_positive(self.duration_seconds, "duration_seconds")
        if not isinstance(self.channels, int) or self.channels < 1:
            raise ValueError("channels deve ser um inteiro positivo.")


@dataclass(frozen=True, slots=True)
class AlgorithmInfo:
    """Algoritmo e parâmetros usados em uma análise."""

    name: str
    """Identificador do algoritmo (por exemplo, ``librosa.pyin``)."""

    version: str
    """Versão da biblioteca ou do modelo."""

    parameters: Mapping[str, object]
    """Parâmetros efetivos da análise (valores serializáveis em JSON)."""

    def __post_init__(self) -> None:
        if not self.name:
            raise ValueError("name não pode ser vazio.")
        if not self.version:
            raise ValueError("version não pode ser vazia.")

        for key, value in self.parameters.items():
            if not isinstance(key, str) or not key:
                raise ValueError("Chaves de parameters devem ser strings não vazias.")
            if value is not None and not isinstance(value, (str, int, float, bool)):
                raise ValueError(f"Parâmetro {key!r} não é serializável em JSON.")

        # Impede mutação acidental do dicionário recebido.
        object.__setattr__(self, "parameters", MappingProxyType(dict(self.parameters)))


@dataclass(frozen=True, slots=True)
class AnalysisResult:
    """Resultado completo de uma análise vocal."""

    audio: AudioMetadata
    pitch_frames: tuple[PitchFrame, ...]
    notes: tuple[NoteEvent, ...]
    algorithm: AlgorithmInfo
    analysis_id: str | None = None
    warnings: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        if self.analysis_id is not None and not self.analysis_id:
            raise ValueError("analysis_id, quando informado, não pode ser vazio.")

        frames = tuple(self.pitch_frames)
        notes = tuple(self.notes)
        warnings = tuple(self.warnings)

        if any(not warning for warning in warnings):
            raise ValueError("warnings não pode conter mensagens vazias.")

        previous_time = -1.0
        for frame in frames:
            if frame.time_seconds <= previous_time:
                raise ValueError("pitch_frames deve estar em ordem estritamente crescente.")
            if frame.time_seconds > self.audio.duration_seconds + _TIME_EPSILON:
                raise ValueError("pitch_frames contém instante posterior à duração do áudio.")
            previous_time = frame.time_seconds

        previous_start = -1.0
        for note in notes:
            if note.start_seconds < previous_start:
                raise ValueError("notes deve estar ordenado por start_seconds.")
            if note.end_seconds > self.audio.duration_seconds + _TIME_EPSILON:
                raise ValueError("notes contém nota posterior à duração do áudio.")
            previous_start = note.start_seconds

        object.__setattr__(self, "pitch_frames", frames)
        object.__setattr__(self, "notes", notes)
        object.__setattr__(self, "warnings", warnings)
