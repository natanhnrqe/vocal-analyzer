"""Modelos de domínio de uma música de referência.

Convenções:

- Tempo em segundos, relativo ao início do áudio. O intervalo de uma nota é
  ``[start_seconds, end_seconds)``; o fim é exclusivo.
- ``midi_note`` é a altura temperada (0-127). Nome, oitava e frequência são
  derivados de ``app.audio_engine.notes`` para não duplicar dados.
- Notas com a mesma altura **não** são unificadas. A sequência preserva notas
  repetidas e permite sobreposição entre vozes (preparação para polifonia).
- ``voice`` identifica a voz/parte. O valor padrão 0 representa melodia única.
- O domínio não arredonda tempos nem confiança.
"""

from __future__ import annotations

import math
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime
from enum import StrEnum
from pathlib import PurePosixPath

from app.audio_engine.notes import NOTE_NAMES, midi_to_frequency
from app.reference.errors import ReferenceValidationError

SCHEMA_VERSION = 1
MAX_TITLE_LENGTH = 200
MAX_ARTIST_LENGTH = 200
MAX_KEY_SIGNATURE_LENGTH = 32
MAX_TIME_SIGNATURE_LENGTH = 16
_TIME_EPSILON = 1e-9


class DataSource(StrEnum):
    """Origem de uma referência ou de suas notas."""

    MIDI_IMPORT = "midi_import"
    AUDIO_EXTRACTION = "audio_extraction"
    MANUAL = "manual"
    EXTERNAL = "external"


class ProcessingStatus(StrEnum):
    """Estado persistido do processamento da referência.

    ``pending`` é o estado ocioso persistido (a interface o apresenta como
    ``idle``). ``uploading`` acontece apenas no frontend, antes da referência
    existir, e ``queued`` só seria emitido se houvesse uma fila real no
    backend; não há fila hoje. ``needs_review`` continua sendo o estado após
    uma extração bem-sucedida que aguarda revisão humana.
    """

    PENDING = "pending"
    PROCESSING = "processing"
    CANCELLING = "cancelling"
    CANCELLED = "cancelled"
    COMPLETED = "completed"
    FAILED = "failed"
    NEEDS_REVIEW = "needs_review"


class ValidationState(StrEnum):
    """Estado de validação da sequência de notas."""

    UNVALIDATED = "unvalidated"
    NEEDS_REVIEW = "needs_review"
    REVIEWED = "reviewed"


def _require_text(value: object, field_name: str, *, max_length: int) -> str:
    if not isinstance(value, str):
        raise ReferenceValidationError(f"{field_name} deve ser texto.")
    text = value.strip()
    if not text:
        raise ReferenceValidationError(f"{field_name} não pode ser vazio.")
    if len(text) > max_length:
        raise ReferenceValidationError(f"{field_name} deve ter até {max_length} caracteres.")
    return text


def _optional_text(value: object, field_name: str, *, max_length: int) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ReferenceValidationError(f"{field_name} deve ser texto ou nulo.")
    text = value.strip()
    if not text:
        return None
    if len(text) > max_length:
        raise ReferenceValidationError(f"{field_name} deve ter até {max_length} caracteres.")
    return text


def _require_finite(value: object, field_name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ReferenceValidationError(f"{field_name} deve ser numérico.")
    number = float(value)
    if not math.isfinite(number):
        raise ReferenceValidationError(f"{field_name} deve ser finito.")
    return number


def _require_int(value: object, field_name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ReferenceValidationError(f"{field_name} deve ser inteiro.")
    return value


def _require_datetime(value: object, field_name: str) -> datetime:
    if not isinstance(value, datetime):
        raise ReferenceValidationError(f"{field_name} deve ser uma data/hora.")
    if value.tzinfo is None or value.utcoffset() is None:
        raise ReferenceValidationError(f"{field_name} deve ter fuso horário.")
    return value


def _new_id() -> str:
    return str(uuid.uuid4())


@dataclass(frozen=True, slots=True)
class ReferenceAudio:
    """Arquivo de áudio associado a uma referência.

    O binário nunca fica no SQLite: ``storage_key`` aponta para o arquivo
    gerenciado pela aplicação. ``checksum_sha256`` permite verificar a
    integridade do conteúdo armazenado.
    """

    original_name: str
    format: str
    size_bytes: int
    duration_seconds: float
    sample_rate_hz: int
    channels: int
    storage_key: str
    checksum_sha256: str

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "original_name",
            _require_text(self.original_name, "original_name", max_length=255),
        )
        object.__setattr__(
            self,
            "format",
            _require_text(self.format, "format", max_length=16).upper(),
        )

        size_bytes = _require_int(self.size_bytes, "size_bytes")
        if size_bytes <= 0:
            raise ReferenceValidationError("size_bytes deve ser positivo.")
        object.__setattr__(self, "size_bytes", size_bytes)

        duration_seconds = _require_finite(self.duration_seconds, "duration_seconds")
        if duration_seconds <= 0:
            raise ReferenceValidationError("duration_seconds deve ser positivo.")
        object.__setattr__(self, "duration_seconds", duration_seconds)

        sample_rate_hz = _require_int(self.sample_rate_hz, "sample_rate_hz")
        if sample_rate_hz <= 0:
            raise ReferenceValidationError("sample_rate_hz deve ser positivo.")
        object.__setattr__(self, "sample_rate_hz", sample_rate_hz)

        channels = _require_int(self.channels, "channels")
        if channels not in {1, 2}:
            raise ReferenceValidationError("O áudio deve ser mono ou estéreo.")
        object.__setattr__(self, "channels", channels)

        storage_key = _require_text(self.storage_key, "storage_key", max_length=512)
        _validate_storage_key(storage_key)
        object.__setattr__(self, "storage_key", storage_key)

        checksum = _require_text(self.checksum_sha256, "checksum_sha256", max_length=64).lower()
        if len(checksum) != 64 or any(char not in "0123456789abcdef" for char in checksum):
            raise ReferenceValidationError("checksum_sha256 deve ser um SHA-256 hexadecimal.")
        object.__setattr__(self, "checksum_sha256", checksum)


def _validate_storage_key(storage_key: str) -> None:
    if "\\" in storage_key:
        raise ReferenceValidationError("storage_key deve usar separadores '/'.")
    path = PurePosixPath(storage_key)
    if path.is_absolute() or ".." in path.parts or not path.parts:
        raise ReferenceValidationError("storage_key deve ser um caminho relativo seguro.")


@dataclass(frozen=True, slots=True)
class ReferenceNote:
    """Nota esperada em uma música de referência.

    O intervalo é ``[start_seconds, end_seconds)``. Notas repetidas são eventos
    distintos; a identidade é o ``id``, não a altura.
    """

    midi_note: int
    start_seconds: float
    end_seconds: float
    confidence: float = 1.0
    source: DataSource = DataSource.MANUAL
    voice: int = 0
    id: str = field(default_factory=_new_id)

    def __post_init__(self) -> None:
        midi_note = _require_int(self.midi_note, "midi_note")
        if not 0 <= midi_note <= 127:
            raise ReferenceValidationError("midi_note deve estar entre 0 e 127.")
        object.__setattr__(self, "midi_note", midi_note)

        start_seconds = _require_finite(self.start_seconds, "start_seconds")
        if start_seconds < 0:
            raise ReferenceValidationError("start_seconds não pode ser negativo.")
        object.__setattr__(self, "start_seconds", start_seconds)

        end_seconds = _require_finite(self.end_seconds, "end_seconds")
        if end_seconds <= start_seconds + _TIME_EPSILON:
            raise ReferenceValidationError("end_seconds deve ser maior que start_seconds.")
        object.__setattr__(self, "end_seconds", end_seconds)

        confidence = _require_finite(self.confidence, "confidence")
        if not 0.0 <= confidence <= 1.0:
            raise ReferenceValidationError("confidence deve estar entre 0 e 1.")
        object.__setattr__(self, "confidence", confidence)

        voice = _require_int(self.voice, "voice")
        if voice < 0:
            raise ReferenceValidationError("voice não pode ser negativo.")
        object.__setattr__(self, "voice", voice)

        note_id = _require_text(self.id, "id", max_length=64)
        object.__setattr__(self, "id", note_id)

        if not isinstance(self.source, DataSource):
            raise ReferenceValidationError("source deve ser um DataSource.")

    @property
    def duration_seconds(self) -> float:
        return self.end_seconds - self.start_seconds

    @property
    def name(self) -> str:
        return NOTE_NAMES[self.midi_note % 12]

    @property
    def octave(self) -> int:
        return self.midi_note // 12 - 1

    @property
    def frequency_hz(self) -> float:
        return midi_to_frequency(self.midi_note)

    @property
    def label(self) -> str:
        return f"{self.name}{self.octave}"


@dataclass(frozen=True, slots=True)
class ReferenceNoteSequence:
    """Sequência ordenada de notas esperadas.

    A ordenação é estável por início, voz, altura, fim e id. Sobreposições são
    permitidas para não impedir polifonia futura; a validação de que notas de
    uma mesma voz se sobrepõem fica para o consumidor que exigir monofonia.
    """

    notes: tuple[ReferenceNote, ...] = ()
    source: DataSource = DataSource.MANUAL
    extraction_method: str | None = None
    validation_state: ValidationState = ValidationState.UNVALIDATED
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))

    def __post_init__(self) -> None:
        notes = tuple(self.notes)
        if any(not isinstance(note, ReferenceNote) for note in notes):
            raise ReferenceValidationError("notes deve conter apenas ReferenceNote.")
        ordered = tuple(
            sorted(
                notes,
                key=lambda note: (
                    note.start_seconds,
                    note.voice,
                    note.midi_note,
                    note.end_seconds,
                    note.id,
                ),
            )
        )
        object.__setattr__(self, "notes", ordered)

        if not isinstance(self.source, DataSource):
            raise ReferenceValidationError("source deve ser um DataSource.")
        if not isinstance(self.validation_state, ValidationState):
            raise ReferenceValidationError("validation_state deve ser um ValidationState.")
        object.__setattr__(
            self,
            "extraction_method",
            _optional_text(self.extraction_method, "extraction_method", max_length=120),
        )
        object.__setattr__(self, "created_at", _require_datetime(self.created_at, "created_at"))

    @property
    def duration_seconds(self) -> float:
        return max((note.end_seconds for note in self.notes), default=0.0)

    @property
    def is_empty(self) -> bool:
        return not self.notes


@dataclass(frozen=True, slots=True)
class PitchSample:
    """Uma amostra do contorno de F0 do áudio de referência.

    ``frequency_hz`` nulo marca um frame analisado sem pitch válido (silêncio,
    ruído ou consoante). A amostra continua existindo para que a lacuna tenha
    posição temporal explícita: nenhuma frequência é inventada.
    """

    time_seconds: float
    frequency_hz: float | None
    confidence: float

    def __post_init__(self) -> None:
        time_seconds = _require_finite(self.time_seconds, "time_seconds")
        if time_seconds < 0:
            raise ReferenceValidationError("time_seconds não pode ser negativo.")
        object.__setattr__(self, "time_seconds", time_seconds)

        confidence = _require_finite(self.confidence, "confidence")
        if not 0.0 <= confidence <= 1.0:
            raise ReferenceValidationError("confidence deve estar entre 0 e 1.")
        object.__setattr__(self, "confidence", confidence)

        if self.frequency_hz is not None:
            frequency = _require_finite(self.frequency_hz, "frequency_hz")
            if frequency <= 0:
                raise ReferenceValidationError("frequency_hz deve ser positivo.")
            object.__setattr__(self, "frequency_hz", frequency)

    @property
    def voiced(self) -> bool:
        return self.frequency_hz is not None


@dataclass(frozen=True, slots=True)
class PitchTrajectory:
    """Contorno de F0 completo preservado junto à referência.

    As amostras ficam em ordem temporal estritamente crescente e mantêm a
    resolução original do analisador. O domínio não arredonda frequências nem
    converte para MIDI: a trajetória é a série de F0, não uma sequência de
    notas.
    """

    samples: tuple[PitchSample, ...] = ()
    source: DataSource = DataSource.AUDIO_EXTRACTION
    extraction_method: str | None = None
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))

    def __post_init__(self) -> None:
        samples = tuple(self.samples)
        if any(not isinstance(sample, PitchSample) for sample in samples):
            raise ReferenceValidationError("samples deve conter apenas PitchSample.")

        previous_time = -1.0
        for sample in samples:
            if sample.time_seconds <= previous_time:
                raise ReferenceValidationError(
                    "samples deve estar em ordem temporal estritamente crescente."
                )
            previous_time = sample.time_seconds

        if not isinstance(self.source, DataSource):
            raise ReferenceValidationError("source deve ser um DataSource.")
        object.__setattr__(self, "samples", samples)
        object.__setattr__(
            self,
            "extraction_method",
            _optional_text(self.extraction_method, "extraction_method", max_length=120),
        )
        object.__setattr__(self, "created_at", _require_datetime(self.created_at, "created_at"))

    @property
    def duration_seconds(self) -> float:
        return self.samples[-1].time_seconds if self.samples else 0.0

    @property
    def voiced_samples(self) -> tuple[PitchSample, ...]:
        return tuple(sample for sample in self.samples if sample.voiced)

    @property
    def is_empty(self) -> bool:
        return not self.samples


@dataclass(frozen=True, slots=True)
class ReferenceTrack:
    """Música de referência: áudio, metadados musicais e notas esperadas."""

    title: str
    audio: ReferenceAudio
    artist: str | None = None
    bpm: float | None = None
    key_signature: str | None = None
    time_signature: str | None = None
    processing_status: ProcessingStatus = ProcessingStatus.PENDING
    data_source: DataSource = DataSource.MANUAL
    note_sequence: ReferenceNoteSequence | None = None
    schema_version: int = SCHEMA_VERSION
    created_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    updated_at: datetime = field(default_factory=lambda: datetime.now(UTC))
    id: str = field(default_factory=_new_id)

    def __post_init__(self) -> None:
        object.__setattr__(
            self,
            "title",
            _require_text(self.title, "title", max_length=MAX_TITLE_LENGTH),
        )
        object.__setattr__(
            self,
            "artist",
            _optional_text(self.artist, "artist", max_length=MAX_ARTIST_LENGTH),
        )

        if self.bpm is not None:
            bpm = _require_finite(self.bpm, "bpm")
            if not 0 < bpm <= 400:
                raise ReferenceValidationError("bpm deve estar entre 0 e 400.")
            object.__setattr__(self, "bpm", bpm)

        object.__setattr__(
            self,
            "key_signature",
            _optional_text(
                self.key_signature,
                "key_signature",
                max_length=MAX_KEY_SIGNATURE_LENGTH,
            ),
        )
        object.__setattr__(
            self,
            "time_signature",
            _optional_text(
                self.time_signature,
                "time_signature",
                max_length=MAX_TIME_SIGNATURE_LENGTH,
            ),
        )

        if not isinstance(self.audio, ReferenceAudio):
            raise ReferenceValidationError("audio deve ser ReferenceAudio.")
        if self.note_sequence is not None and not isinstance(
            self.note_sequence, ReferenceNoteSequence
        ):
            raise ReferenceValidationError("note_sequence deve ser ReferenceNoteSequence ou nulo.")
        if not isinstance(self.processing_status, ProcessingStatus):
            raise ReferenceValidationError("processing_status deve ser um ProcessingStatus.")
        if not isinstance(self.data_source, DataSource):
            raise ReferenceValidationError("data_source deve ser um DataSource.")

        schema_version = _require_int(self.schema_version, "schema_version")
        if schema_version < 1:
            raise ReferenceValidationError("schema_version deve ser positivo.")
        object.__setattr__(self, "schema_version", schema_version)

        created_at = _require_datetime(self.created_at, "created_at")
        updated_at = _require_datetime(self.updated_at, "updated_at")
        if updated_at < created_at:
            raise ReferenceValidationError("updated_at não pode ser anterior a created_at.")
        object.__setattr__(self, "created_at", created_at)
        object.__setattr__(self, "updated_at", updated_at)
        object.__setattr__(self, "id", _require_text(self.id, "id", max_length=64))

    @property
    def duration_seconds(self) -> float:
        return self.audio.duration_seconds

    @property
    def has_notes(self) -> bool:
        return self.note_sequence is not None and not self.note_sequence.is_empty
