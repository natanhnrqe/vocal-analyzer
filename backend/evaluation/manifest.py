"""Manifesto de avaliação: gravações e suas referências de frequência.

O manifesto é um arquivo JSON versionado. Os áudios referenciados ficam fora
do controle de versão (``evaluation/recordings``) e são resolvidos em relação
ao diretório do manifesto.

Estrutura esperada:

.. code-block:: json

    {
      "schema_version": 1,
      "analysis_sample_rate_hz": 22050,
      "recordings": [
        {
          "id": "voz-sustentada-a4",
          "path": "../recordings/voz-sustentada-a4.wav",
          "description": "A4 sustentado, voz feminina, sem vibrato",
          "notes": [
            {
              "start_seconds": 0.5,
              "end_seconds": 2.5,
              "frequency_hz": 440.0,
              "label": "A4",
              "kind": "sustained"
            }
          ]
        }
      ]
    }

Gravações sem ``notes`` são tratadas como qualitativas: o avaliador reporta
taxa de vozeamento, saltos de oitava e confiança, mas nenhuma métrica de erro.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

SCHEMA_VERSION = 1

NoteKind = Literal["sustained", "vibrato"]

_NOTE_KINDS: tuple[str, ...] = ("sustained", "vibrato")


class ManifestError(ValueError):
    """Erro de validação do manifesto, com contexto do caminho percorrido."""


def _require_finite(value: Any, field: str, context: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ManifestError(f"{context}: {field} deve ser um número.")
    number = float(value)
    if number != number or number in (float("inf"), float("-inf")):
        raise ManifestError(f"{context}: {field} deve ser finito.")
    return number


def _require_positive(value: Any, field: str, context: str) -> float:
    number = _require_finite(value, field, context)
    if number <= 0:
        raise ManifestError(f"{context}: {field} deve ser positivo.")
    return number


def _require_non_negative(value: Any, field: str, context: str) -> float:
    number = _require_finite(value, field, context)
    if number < 0:
        raise ManifestError(f"{context}: {field} não pode ser negativo.")
    return number


@dataclass(frozen=True, slots=True)
class ReferenceNote:
    """Trecho de gravação com frequência de referência conhecida."""

    start_seconds: float
    end_seconds: float
    frequency_hz: float
    label: str
    kind: NoteKind = "sustained"
    vibrato_depth_cents: float | None = None
    vibrato_rate_hz: float | None = None

    def __post_init__(self) -> None:
        if self.end_seconds <= self.start_seconds:
            raise ManifestError(
                f"nota {self.label!r}: end_seconds deve ser maior que start_seconds."
            )

        _require_non_negative(self.start_seconds, "start_seconds", f"nota {self.label!r}")
        _require_positive(self.frequency_hz, "frequency_hz", f"nota {self.label!r}")

        if self.kind not in _NOTE_KINDS:
            raise ManifestError(
                f"nota {self.label!r}: kind deve ser um de {_NOTE_KINDS}, recebido {self.kind!r}."
            )

        if self.kind == "vibrato":
            if self.vibrato_depth_cents is None or self.vibrato_rate_hz is None:
                raise ManifestError(
                    f"nota {self.label!r}: vibrato exige vibrato_depth_cents e vibrato_rate_hz."
                )
            _require_positive(
                self.vibrato_depth_cents, "vibrato_depth_cents", f"nota {self.label!r}"
            )
            _require_positive(self.vibrato_rate_hz, "vibrato_rate_hz", f"nota {self.label!r}")
        else:
            if self.vibrato_depth_cents is not None or self.vibrato_rate_hz is not None:
                raise ManifestError(
                    f"nota {self.label!r}: vibrato_depth_cents/vibrato_rate_hz só são válidos "
                    "com kind='vibrato'."
                )


@dataclass(frozen=True, slots=True)
class ReferenceRecording:
    """Gravação avaliada, com caminho relativo ao manifesto."""

    id: str
    path: str
    notes: tuple[ReferenceNote, ...] = ()
    description: str = ""

    def __post_init__(self) -> None:
        if not self.id:
            raise ManifestError("id da gravação não pode ser vazio.")
        if not self.path:
            raise ManifestError(f"gravação {self.id!r}: path não pode ser vazio.")
        if Path(self.path).is_absolute() or "\\" in self.path:
            raise ManifestError(
                f"gravação {self.id!r}: path deve ser relativo e usar '/' como separador."
            )

        notes = tuple(self.notes)
        previous_end = 0.0
        labels: set[str] = set()
        for index, note in enumerate(notes):
            if note.start_seconds < previous_end:
                raise ManifestError(
                    f"gravação {self.id!r}: nota {index} ({note.label!r}) sobrepõe "
                    "ou antecede a anterior."
                )
            if note.label in labels:
                raise ManifestError(f"gravação {self.id!r}: label {note.label!r} duplicado.")
            labels.add(note.label)
            previous_end = note.end_seconds

        object.__setattr__(self, "notes", notes)


@dataclass(frozen=True, slots=True)
class EvaluationManifest:
    """Manifesto completo de uma rodada de avaliação."""

    recordings: tuple[ReferenceRecording, ...]
    analysis_sample_rate_hz: int = 22050
    schema_version: int = SCHEMA_VERSION

    def __post_init__(self) -> None:
        if self.schema_version != SCHEMA_VERSION:
            raise ManifestError(
                f"schema_version {self.schema_version} não suportado; esperado {SCHEMA_VERSION}."
            )
        if isinstance(self.analysis_sample_rate_hz, bool) or not isinstance(
            self.analysis_sample_rate_hz, int
        ):
            raise ManifestError("analysis_sample_rate_hz deve ser um inteiro.")
        if self.analysis_sample_rate_hz <= 0:
            raise ManifestError("analysis_sample_rate_hz deve ser positivo.")

        ids = [recording.id for recording in self.recordings]
        if len(ids) != len(set(ids)):
            raise ManifestError("ids de gravação devem ser únicos.")

        recordings = tuple(self.recordings)
        object.__setattr__(self, "recordings", recordings)


def _parse_note(raw: Any, index: int, recording_id: str) -> ReferenceNote:
    context = f"gravação {recording_id!r}, nota {index}"
    if not isinstance(raw, dict):
        raise ManifestError(f"{context}: esperado um objeto.")

    label = raw.get("label")
    if not isinstance(label, str) or not label:
        raise ManifestError(f"{context}: label deve ser uma string não vazia.")
    context = f"gravação {recording_id!r}, nota {label!r}"

    kind = raw.get("kind", "sustained")
    if kind not in _NOTE_KINDS:
        raise ManifestError(f"{context}: kind deve ser um de {_NOTE_KINDS}.")

    return ReferenceNote(
        start_seconds=_require_non_negative(raw.get("start_seconds"), "start_seconds", context),
        end_seconds=_require_positive(raw.get("end_seconds"), "end_seconds", context),
        frequency_hz=_require_positive(raw.get("frequency_hz"), "frequency_hz", context),
        label=label,
        kind=kind,
        vibrato_depth_cents=(
            None
            if raw.get("vibrato_depth_cents") is None
            else _require_positive(raw.get("vibrato_depth_cents"), "vibrato_depth_cents", context)
        ),
        vibrato_rate_hz=(
            None
            if raw.get("vibrato_rate_hz") is None
            else _require_positive(raw.get("vibrato_rate_hz"), "vibrato_rate_hz", context)
        ),
    )


def _parse_recording(raw: Any, index: int) -> ReferenceRecording:
    context = f"gravação {index}"
    if not isinstance(raw, dict):
        raise ManifestError(f"{context}: esperado um objeto.")

    recording_id = raw.get("id")
    if not isinstance(recording_id, str) or not recording_id:
        raise ManifestError(f"{context}: id deve ser uma string não vazia.")
    context = f"gravação {recording_id!r}"

    path = raw.get("path")
    if not isinstance(path, str) or not path:
        raise ManifestError(f"{context}: path deve ser uma string não vazia.")

    raw_notes = raw.get("notes", [])
    if not isinstance(raw_notes, list):
        raise ManifestError(f"{context}: notes deve ser uma lista.")

    notes = tuple(
        _parse_note(item, position, recording_id) for position, item in enumerate(raw_notes)
    )
    description = raw.get("description", "")
    if not isinstance(description, str):
        raise ManifestError(f"{context}: description deve ser uma string.")

    return ReferenceRecording(
        id=recording_id,
        path=path,
        notes=notes,
        description=description,
    )


def load_manifest(path: Path) -> EvaluationManifest:
    """Carrega e valida um manifesto JSON.

    ``path`` é o arquivo; os caminhos das gravações são resolvidos em relação
    ao seu diretório.
    """
    manifest_path = Path(path)
    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    except FileNotFoundError as error:
        raise ManifestError(f"Manifesto não encontrado: {manifest_path}") from error
    except json.JSONDecodeError as error:
        raise ManifestError(f"Manifesto inválido ({manifest_path}): {error}") from error

    if not isinstance(payload, dict):
        raise ManifestError("O manifesto deve ser um objeto JSON.")

    raw_recordings = payload.get("recordings")
    if not isinstance(raw_recordings, list) or not raw_recordings:
        raise ManifestError("O manifesto deve conter uma lista 'recordings' não vazia.")

    sample_rate = payload.get("analysis_sample_rate_hz", 22050)
    if isinstance(sample_rate, bool) or not isinstance(sample_rate, int):
        raise ManifestError("analysis_sample_rate_hz deve ser um inteiro.")

    schema_version = payload.get("schema_version", SCHEMA_VERSION)
    if not isinstance(schema_version, int):
        raise ManifestError("schema_version deve ser um inteiro.")

    return EvaluationManifest(
        recordings=tuple(
            _parse_recording(item, index) for index, item in enumerate(raw_recordings)
        ),
        analysis_sample_rate_hz=sample_rate,
        schema_version=schema_version,
    )
