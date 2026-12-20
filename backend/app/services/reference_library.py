"""Casos de uso da biblioteca de referências.

O serviço coordena domínio, persistência e armazenamento de arquivos. A ordem
das operações evita estados inconsistentes:

- criação: valida o áudio, grava o arquivo, persiste a referência; se o banco
  falhar, o arquivo recém-gravado é removido;
- exclusão: remove o registro (com cascata nas notas) e depois o arquivo; uma
  falha ao apagar o arquivo é registrada em log, sem desfazer a exclusão já
  confirmada no banco.
"""

from __future__ import annotations

import hashlib
import logging
import re
import uuid
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from threading import Lock
from typing import Literal

from app.audio_engine.audio import (
    DEFAULT_ANALYSIS_SAMPLE_RATE_HZ,
    AudioDurationError,
    AudioLoadError,
    LoadedAudio,
    load_audio,
    probe_audio,
)
from app.audio_engine.comparison import (
    ComparableNote,
    ComparisonConfig,
    ComparisonPitchSample,
    ComparisonResult,
    compare_notes,
)
from app.audio_engine.contracts import PitchFrame
from app.audio_engine.midi_import import (
    MAX_MIDI_BYTES,
    MidiImportError,
    import_midi,
)
from app.audio_engine.pitch import ANALYZER_NAME, ANALYZER_VERSION, analyze_pitch, estimate_pitch
from app.audio_engine.vocal_separation import isolate_vocals
from app.persistence.reference_repository import SqliteReferenceRepository
from app.reference.errors import (
    ReferenceAudioError,
    ReferenceComparisonError,
    ReferenceError,
    ReferenceExtractionError,
    ReferenceMidiError,
    ReferenceNoteNotFound,
    ReferenceNotesNotFound,
    ReferenceNotFound,
    ReferenceStorageError,
    ReferenceValidationError,
)
from app.reference.models import (
    DataSource,
    PitchSample,
    PitchTrajectory,
    ProcessingStatus,
    ReferenceAudio,
    ReferenceNote,
    ReferenceNoteSequence,
    ReferenceTrack,
    ValidationState,
)
from app.reference.storage import LocalReferenceAudioStorage

logger = logging.getLogger(__name__)

_EDITABLE_FIELDS = frozenset({"title", "artist", "bpm", "key_signature", "time_signature"})
_NOTE_EDITABLE_FIELDS = frozenset(
    {"midi_note", "start_seconds", "end_seconds", "confidence", "voice"}
)
_CONTROL_CHARACTERS = re.compile(r"[\x00-\x1f\x7f]")
VocalSource = Literal["track", "separate", "stem"]


class ReferenceLibraryService:
    """Operações de leitura e escrita da biblioteca."""

    def __init__(
        self,
        repository: SqliteReferenceRepository,
        storage: LocalReferenceAudioStorage,
        *,
        max_audio_bytes: int,
        max_duration_seconds: float,
        comparison_max_duration_seconds: float = 120.0,
        comparison_config: ComparisonConfig | None = None,
        demucs_python: Path | None = None,
    ) -> None:
        if max_audio_bytes <= 0:
            raise ValueError("max_audio_bytes deve ser positivo.")
        if max_duration_seconds <= 0:
            raise ValueError("max_duration_seconds deve ser positivo.")
        if comparison_max_duration_seconds <= 0:
            raise ValueError("comparison_max_duration_seconds deve ser positivo.")
        self._repository = repository
        self._storage = storage
        self.max_audio_bytes = max_audio_bytes
        self.max_duration_seconds = max_duration_seconds
        self.comparison_max_duration_seconds = comparison_max_duration_seconds
        self.comparison_config = comparison_config or ComparisonConfig()
        self._demucs_python = demucs_python
        self._extraction_lock = Lock()

    @property
    def vocal_separation_available(self) -> bool:
        return self._demucs_python is not None and self._demucs_python.is_file()

    def list_tracks(self) -> list[ReferenceTrack]:
        return self._repository.list()

    def get_track(self, track_id: str) -> ReferenceTrack:
        track = self._repository.get(track_id)
        if track is None:
            raise ReferenceNotFound("Referência não encontrada.")
        return track

    def get_note_sequence(self, track_id: str) -> ReferenceNoteSequence | None:
        if not self._repository.exists(track_id):
            raise ReferenceNotFound("Referência não encontrada.")
        return self._repository.get_note_sequence(track_id)

    def get_pitch_trajectory(self, track_id: str) -> PitchTrajectory | None:
        """Devolve o contorno de F0 preservado, quando a referência o possui."""
        if not self._repository.exists(track_id):
            raise ReferenceNotFound("Referência não encontrada.")
        return self._repository.get_pitch_trajectory(track_id)

    def get_audio_path(self, track_id: str) -> tuple[Path, ReferenceTrack]:
        """Resolve o arquivo de áudio gerenciado para reprodução ou análise."""
        track = self.get_track(track_id)
        try:
            path = self._storage.path_for(track.audio.storage_key)
        except ReferenceStorageError as error:
            raise ReferenceExtractionError(
                "O caminho do áudio da referência é inválido.",
                code="reference_audio_not_found",
            ) from error
        if not path.is_file():
            raise ReferenceExtractionError(
                "O arquivo de áudio da referência não foi encontrado.",
                code="reference_audio_not_found",
            )
        return path, track

    def import_midi_notes(self, track_id: str, data: bytes) -> ReferenceTrack:
        """Substitui as notas esperadas pelo conteúdo de um arquivo MIDI."""
        track = self.get_track(track_id)
        if not data:
            raise ReferenceMidiError("O arquivo MIDI está vazio.", code="empty_midi")
        if len(data) > MAX_MIDI_BYTES:
            raise ReferenceMidiError(
                "O arquivo MIDI excede o limite permitido.",
                code="midi_too_large",
            )

        try:
            imported = import_midi(data)
        except MidiImportError as error:
            raise ReferenceMidiError(str(error)) from error

        sequence = ReferenceNoteSequence(
            notes=tuple(
                ReferenceNote(
                    midi_note=note.midi,
                    start_seconds=note.start_seconds,
                    end_seconds=note.end_seconds,
                    confidence=note.confidence,
                    source=DataSource.MIDI_IMPORT,
                    voice=note.voice,
                )
                for note in imported.notes
            ),
            source=DataSource.MIDI_IMPORT,
            extraction_method="midi",
            validation_state=ValidationState.UNVALIDATED,
        )

        metadata: dict[str, object] = {}
        if track.bpm is None and imported.bpm is not None and 0 < imported.bpm <= 400:
            metadata["bpm"] = imported.bpm
        if track.key_signature is None and imported.key_signature:
            metadata["key_signature"] = imported.key_signature[:32]
        if track.time_signature is None and imported.time_signature:
            metadata["time_signature"] = imported.time_signature[:16]

        return self._persist_sequence(
            track,
            sequence,
            processing_status=ProcessingStatus.NEEDS_REVIEW,
            data_source=DataSource.MIDI_IMPORT,
            metadata=metadata,
        )

    def extract_notes(
        self, track_id: str, *, source: VocalSource = "track", vocal: bytes | None = None
    ) -> ReferenceTrack:
        """Estimate the continuous vocal F0 and replace the matching note sequence."""
        with self._vocal_extraction(source, vocal):
            return self._extract_notes(track_id, source, vocal)

    def extract_pitch_trajectory(
        self, track_id: str, *, source: VocalSource = "track", vocal: bytes | None = None
    ) -> PitchTrajectory:
        """Extract and persist F0 without writing to the reference notes or review data."""
        with self._vocal_extraction(source, vocal):
            path, track = self.get_audio_path(track_id)
            try:
                loaded, prefix = self._load_reference_vocal(path, track, source, vocal)
                frames = estimate_pitch(loaded.samples, loaded.sample_rate_hz)
                trajectory = self._pitch_trajectory(
                    frames, f"{prefix}{ANALYZER_NAME} {ANALYZER_VERSION}"
                )
            except (AudioLoadError, ValueError) as error:
                raise ReferenceExtractionError(
                    f"Não foi possível extrair a trajetória vocal: {error}"
                ) from error
            if not self._repository.replace_pitch_trajectory(track_id, trajectory):
                raise ReferenceNotFound("Referência não encontrada.")
            return trajectory

    @contextmanager
    def _vocal_extraction(self, source: VocalSource, vocal: bytes | None) -> Iterator[None]:
        if source == "stem" and not vocal:
            raise ReferenceValidationError("Envie uma faixa vocal isolada.")
        if source != "stem" and vocal is not None:
            raise ReferenceValidationError(
                "Selecione a origem Faixa vocal isolada para enviar áudio."
            )
        if vocal is not None and len(vocal) > self.max_audio_bytes:
            raise ReferenceAudioError(
                "A faixa vocal excede o limite de upload.", code="audio_too_large"
            )
        if source == "separate" and not self.vocal_separation_available:
            raise ReferenceExtractionError(
                "A separação automática requer o Demucs no servidor. Envie a faixa vocal isolada.",
                code="reference_separation_unavailable",
            )
        if not self._extraction_lock.acquire(blocking=False):
            raise ReferenceExtractionError(
                "Outra referência está em análise. Tente novamente quando ela for concluída.",
                code="reference_extraction_busy",
            )
        try:
            yield
        finally:
            self._extraction_lock.release()

    def _load_reference_vocal(
        self, path: Path, track: ReferenceTrack, source: VocalSource, vocal: bytes | None
    ) -> tuple[LoadedAudio, str]:
        prefix = ""
        if source == "separate" and self._demucs_python is not None:
            loaded = isolate_vocals(path, self._demucs_python, self.max_duration_seconds)
            prefix = "Demucs + "
        else:
            loaded = load_audio(
                BytesIO(vocal) if vocal is not None else path,
                DEFAULT_ANALYSIS_SAMPLE_RATE_HZ,
                max_duration_seconds=self.max_duration_seconds + (0.1 if vocal is not None else 0),
            )
            if vocal is not None:
                prefix = "Faixa vocal + "
        if source != "track" and abs(loaded.duration_seconds - track.duration_seconds) > 0.1:
            raise ReferenceExtractionError(
                "A faixa vocal deve ter a mesma duração da música, "
                "incluindo o silêncio inicial e final.",
                code="reference_vocal_duration_mismatch",
            )
        return loaded, prefix

    @staticmethod
    def _pitch_trajectory(frames: Sequence[PitchFrame], method: str) -> PitchTrajectory:
        if not any(frame.frequency_hz is not None for frame in frames):
            raise ReferenceExtractionError(
                "Nenhuma frequência vocal foi detectada no áudio.",
                code="reference_extraction_empty",
            )
        return PitchTrajectory(
            samples=tuple(
                PitchSample(
                    time_seconds=frame.time_seconds,
                    frequency_hz=frame.frequency_hz,
                    confidence=frame.confidence,
                )
                for frame in frames
            ),
            source=DataSource.AUDIO_EXTRACTION,
            extraction_method=method,
        )

    def _extract_notes(
        self, track_id: str, source: VocalSource, vocal: bytes | None
    ) -> ReferenceTrack:
        path, track = self.get_audio_path(track_id)
        self.update_processing_status(track_id, ProcessingStatus.PROCESSING)

        try:
            loaded, method_prefix = self._load_reference_vocal(path, track, source, vocal)
            result = analyze_pitch(loaded.samples, loaded.sample_rate_hz)
            method = f"{method_prefix}{result.algorithm.name} {result.algorithm.version}"
            trajectory = self._pitch_trajectory(result.pitch_frames, method)
            sequence = ReferenceNoteSequence(
                notes=tuple(
                    ReferenceNote(
                        midi_note=note.midi,
                        start_seconds=note.start_seconds,
                        end_seconds=note.end_seconds,
                        confidence=note.confidence,
                        source=DataSource.AUDIO_EXTRACTION,
                    )
                    for note in result.notes
                ),
                source=DataSource.AUDIO_EXTRACTION,
                extraction_method=method,
                validation_state=ValidationState.NEEDS_REVIEW,
            )
            if not self._repository.replace_note_sequence(
                track_id,
                sequence,
                updated_at=datetime.now(UTC),
                processing_status=ProcessingStatus.NEEDS_REVIEW,
                data_source=DataSource.AUDIO_EXTRACTION,
                pitch_trajectory=trajectory,
                replace_pitch_trajectory=True,
            ):
                raise ReferenceNotFound("Referência não encontrada.")
            return self.get_track(track_id)
        except ReferenceError:
            self._restore_after_extraction_failure(track)
            raise
        except (AudioLoadError, ValueError) as error:
            self._restore_after_extraction_failure(track)
            raise ReferenceExtractionError(
                f"Não foi possível extrair a melodia: {error}"
            ) from error
        except Exception as error:
            self._restore_after_extraction_failure(track)
            logger.exception(
                "Falha inesperada na extração de melodia da referência %s",
                track_id,
            )
            raise ReferenceExtractionError(
                "Não foi possível extrair a melodia do áudio."
            ) from error
        except BaseException:
            # Interrupção/cancelamento (KeyboardInterrupt, SystemExit etc.) não
            # pode deixar a referência presa em PROCESSING; o lock já é liberado
            # pelo contexto de extração, e a exceção continua propagando.
            self._restore_after_extraction_failure(track)
            raise

    def compare_performance(
        self,
        track_id: str,
        data: bytes,
        *,
        voice: int | None = None,
        start_seconds: float | None = None,
    ) -> ComparisonResult:
        """Compara uma execução enviada pelo usuário com as notas esperadas.

        A execução passa pelo mesmo pYIN/segmentação da extração. O trecho da
        referência é delimitado pelas notas detectadas (ou por
        ``start_seconds``), então uma gravação curta não é penalizada pelas
        notas restantes da música.
        """
        track = self.get_track(track_id)
        sequence = track.note_sequence
        if sequence is None or sequence.is_empty:
            raise ReferenceNotesNotFound("Esta referência ainda não possui notas.")

        if voice is not None:
            if isinstance(voice, bool) or not isinstance(voice, int) or voice < 0:
                raise ReferenceValidationError("voice deve ser um inteiro não negativo.")
            reference_notes = tuple(note for note in sequence.notes if note.voice == voice)
        else:
            reference_notes = sequence.notes
        if not reference_notes:
            raise ReferenceComparisonError(
                "A voz selecionada não possui notas.",
                code="comparison_no_notes",
            )

        if start_seconds is not None and (
            isinstance(start_seconds, bool)
            or not isinstance(start_seconds, (int, float))
            or not start_seconds >= 0
        ):
            raise ReferenceValidationError("start_seconds deve ser não negativo.")

        if not data:
            raise ReferenceAudioError("O arquivo de áudio está vazio.", code="empty_audio")
        if len(data) > self.max_audio_bytes:
            raise ReferenceAudioError(
                "O arquivo de áudio excede o limite permitido.",
                code="audio_too_large",
            )

        try:
            loaded = load_audio(
                BytesIO(data),
                DEFAULT_ANALYSIS_SAMPLE_RATE_HZ,
                max_duration_seconds=self.comparison_max_duration_seconds,
            )
        except AudioDurationError as error:
            raise ReferenceAudioError(str(error), code="audio_too_long") from error
        except AudioLoadError as error:
            raise ReferenceAudioError(str(error), code="invalid_reference_audio") from error

        try:
            analyzed = analyze_pitch(loaded.samples, loaded.sample_rate_hz)
        except (ValueError, OverflowError) as error:
            raise ReferenceComparisonError(
                "Não foi possível analisar a execução.",
                code="reference_comparison_failed",
            ) from error

        if not analyzed.notes:
            raise ReferenceComparisonError(
                "Nenhuma nota estável foi detectada na execução.",
                code="comparison_no_notes",
            )

        reference_comparable = tuple(
            ComparableNote(
                id=note.id,
                midi_note=note.midi_note,
                start_seconds=note.start_seconds,
                end_seconds=note.end_seconds,
                confidence=note.confidence,
            )
            for note in reference_notes
        )
        user_comparable = tuple(
            ComparableNote(
                id=f"user-{index}",
                midi_note=note.midi,
                start_seconds=note.start_seconds,
                end_seconds=note.end_seconds,
                cents=note.cents,
                confidence=note.confidence,
            )
            for index, note in enumerate(analyzed.notes)
        )

        try:
            result = compare_notes(
                reference_comparable,
                user_comparable,
                offset_seconds=None if start_seconds is None else -start_seconds,
                config=self.comparison_config,
            )
        except ValueError as error:
            raise ReferenceComparisonError(
                str(error),
                code="comparison_no_reference_notes_in_range",
            ) from error

        return replace(
            result,
            algorithm=analyzed.algorithm,
            warnings=tuple(analyzed.warnings) + result.warnings,
            user_pitch_samples=tuple(
                ComparisonPitchSample(
                    time_seconds=frame.time_seconds - result.alignment.offset_seconds,
                    frequency_hz=frame.frequency_hz,
                    confidence=frame.confidence,
                )
                for frame in analyzed.pitch_frames
            ),
        )

    def update_note(
        self, track_id: str, note_id: str, changes: Mapping[str, object]
    ) -> ReferenceTrack:
        """Atualiza uma nota existente e devolve a referência completa."""
        unknown = set(changes) - _NOTE_EDITABLE_FIELDS
        if unknown:
            raise ReferenceValidationError(f"Campos não editáveis: {', '.join(sorted(unknown))}.")

        track = self.get_track(track_id)
        sequence = track.note_sequence
        if sequence is None:
            raise ReferenceNotesNotFound("Esta referência ainda não possui notas.")
        if not changes:
            return track

        updated_notes = []
        found = False
        for note in sequence.notes:
            if note.id == note_id:
                updated_notes.append(replace(note, **changes))
                found = True
            else:
                updated_notes.append(note)
        if not found:
            raise ReferenceNoteNotFound("Nota não encontrada.")

        updated_sequence = replace(
            sequence,
            notes=tuple(updated_notes),
            validation_state=ValidationState.NEEDS_REVIEW,
        )
        return self._persist_sequence(
            track,
            updated_sequence,
            processing_status=ProcessingStatus.NEEDS_REVIEW,
            data_source=track.data_source,
        )

    def delete_note(self, track_id: str, note_id: str) -> ReferenceTrack:
        """Remove uma nota da sequência e marca a referência para revisão."""
        track = self.get_track(track_id)
        sequence = track.note_sequence
        if sequence is None:
            raise ReferenceNotesNotFound("Esta referência ainda não possui notas.")

        remaining = tuple(note for note in sequence.notes if note.id != note_id)
        if len(remaining) == len(sequence.notes):
            raise ReferenceNoteNotFound("Nota não encontrada.")

        updated_sequence = replace(
            sequence,
            notes=remaining,
            validation_state=ValidationState.NEEDS_REVIEW,
        )
        return self._persist_sequence(
            track,
            updated_sequence,
            processing_status=ProcessingStatus.NEEDS_REVIEW,
            data_source=track.data_source,
        )

    def review_notes(self, track_id: str) -> ReferenceTrack:
        """Marca a sequência como revisada e conclui o processamento."""
        track = self.get_track(track_id)
        sequence = track.note_sequence
        if sequence is None:
            raise ReferenceNotesNotFound("Esta referência ainda não possui notas.")
        if sequence.is_empty:
            raise ReferenceValidationError("Não há notas para revisar.")

        reviewed = replace(sequence, validation_state=ValidationState.REVIEWED)
        return self._persist_sequence(
            track,
            reviewed,
            processing_status=ProcessingStatus.COMPLETED,
            data_source=track.data_source,
        )

    def replace_note_sequence(
        self, track_id: str, sequence: ReferenceNoteSequence
    ) -> ReferenceTrack:
        """Substitui as notas esperadas mantendo os metadados atuais."""
        track = self.get_track(track_id)
        return self._persist_sequence(
            track,
            sequence,
            processing_status=ProcessingStatus.NEEDS_REVIEW,
            data_source=track.data_source,
        )

    def _persist_sequence(
        self,
        track: ReferenceTrack,
        sequence: ReferenceNoteSequence,
        *,
        processing_status: ProcessingStatus,
        data_source: DataSource,
        metadata: Mapping[str, object] | None = None,
        pitch_trajectory: PitchTrajectory | None = None,
    ) -> ReferenceTrack:
        now = datetime.now(UTC)
        changes = metadata or {}
        validated = replace(
            track,
            **changes,
            note_sequence=sequence,
            processing_status=processing_status,
            data_source=data_source,
            updated_at=now,
        )
        validated_metadata = (
            {field: getattr(validated, field) for field in changes} if changes else None
        )
        if not self._repository.replace_note_sequence(
            track.id,
            sequence,
            updated_at=now,
            pitch_trajectory=pitch_trajectory,
            replace_pitch_trajectory=pitch_trajectory is not None,
            processing_status=processing_status,
            data_source=data_source,
            metadata=validated_metadata,
        ):
            raise ReferenceNotFound("Referência não encontrada.")
        return self.get_track(track.id)

    def _restore_after_extraction_failure(self, track: ReferenceTrack) -> None:
        status = ProcessingStatus.FAILED
        if track.note_sequence is not None and track.processing_status in {
            ProcessingStatus.NEEDS_REVIEW,
            ProcessingStatus.COMPLETED,
        }:
            status = track.processing_status
        try:
            self.update_processing_status(track.id, status)
        except ReferenceError:
            logger.warning(
                "Não foi possível restaurar o estado da referência %s.",
                track.id,
                exc_info=True,
            )

    def create_track(
        self,
        *,
        title: str,
        data: bytes,
        original_name: str,
        artist: str | None = None,
        bpm: float | None = None,
        key_signature: str | None = None,
        time_signature: str | None = None,
    ) -> ReferenceTrack:
        if not data:
            raise ReferenceAudioError("O arquivo de áudio está vazio.", code="empty_audio")
        if len(data) > self.max_audio_bytes:
            raise ReferenceAudioError(
                "O arquivo de áudio excede o limite permitido.",
                code="audio_too_large",
            )

        try:
            info = probe_audio(data, max_duration_seconds=self.max_duration_seconds)
        except AudioDurationError as error:
            raise ReferenceAudioError(str(error), code="audio_too_long") from error
        except AudioLoadError as error:
            raise ReferenceAudioError(str(error), code="invalid_reference_audio") from error

        track_id = str(uuid.uuid4())
        now = datetime.now(UTC)
        storage_key = self._storage.save(track_id, data, info.format)

        try:
            audio = ReferenceAudio(
                original_name=_safe_original_name(original_name),
                format=info.format,
                size_bytes=len(data),
                duration_seconds=info.duration_seconds,
                sample_rate_hz=info.sample_rate_hz,
                channels=info.channels,
                storage_key=storage_key,
                checksum_sha256=hashlib.sha256(data).hexdigest(),
            )
            track = ReferenceTrack(
                id=track_id,
                title=title,
                artist=artist,
                bpm=bpm,
                key_signature=key_signature,
                time_signature=time_signature,
                audio=audio,
                data_source=DataSource.MANUAL,
                processing_status=ProcessingStatus.PENDING,
                created_at=now,
                updated_at=now,
            )
            return self._repository.create(track)
        except Exception:
            self._delete_file_quietly(storage_key)
            raise

    def update_metadata(self, track_id: str, changes: Mapping[str, object]) -> ReferenceTrack:
        unknown = set(changes) - _EDITABLE_FIELDS
        if unknown:
            raise ReferenceValidationError(f"Campos não editáveis: {', '.join(sorted(unknown))}.")

        track = self.get_track(track_id)
        updated = replace(
            track,
            **changes,
            updated_at=datetime.now(UTC),
        )
        if not self._repository.update_metadata(updated):
            raise ReferenceNotFound("Referência não encontrada.")
        return self.get_track(track_id)

    def update_processing_status(self, track_id: str, status: ProcessingStatus) -> ReferenceTrack:
        if not isinstance(status, ProcessingStatus):
            raise ReferenceValidationError("Estado de processamento inválido.")
        if not self._repository.update_processing_status(track_id, status, datetime.now(UTC)):
            raise ReferenceNotFound("Referência não encontrada.")
        return self.get_track(track_id)

    def delete_track(self, track_id: str) -> None:
        track = self.get_track(track_id)
        if not self._repository.delete(track_id):
            raise ReferenceNotFound("Referência não encontrada.")
        self._delete_file_quietly(track.audio.storage_key)

    def _delete_file_quietly(self, storage_key: str) -> None:
        try:
            self._storage.delete(storage_key)
        except ReferenceStorageError:
            logger.warning(
                "Arquivo de referência órfão não pôde ser removido: %s",
                storage_key,
                exc_info=True,
            )


def _safe_original_name(name: str) -> str:
    """Remove diretórios e caracteres de controle do nome exibido."""
    base = (name or "").replace("\\", "/").rsplit("/", 1)[-1]
    base = _CONTROL_CHARACTERS.sub("", base).strip()
    return (base or "audio")[:255]
