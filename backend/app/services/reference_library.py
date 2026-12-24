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
from collections.abc import Callable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from threading import Event, Lock, RLock
from time import perf_counter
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
    ReferenceExtractionCancelled,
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
from app.reference.processing import (
    ProcessingProgress,
    ProcessingStage,
    ensure_manual_status_update,
    ensure_transition,
)
from app.reference.storage import LocalReferenceAudioStorage

logger = logging.getLogger(__name__)

_EDITABLE_FIELDS = frozenset({"title", "artist", "bpm", "key_signature", "time_signature"})
_NOTE_EDITABLE_FIELDS = frozenset(
    {"midi_note", "start_seconds", "end_seconds", "confidence", "voice"}
)
_CONTROL_CHARACTERS = re.compile(r"[\x00-\x1f\x7f]")
#: Intervalo mínimo entre atualizações de progresso da mesma etapa (segundos).
_PROGRESS_MIN_INTERVAL_SECONDS = 0.1
VocalSource = Literal["track", "separate", "stem"]
ExtractionKind = Literal["notes", "pitch_trajectory"]
_STAGE_MAP: dict[str, ProcessingStage] = {
    "yin": ProcessingStage.YIN,
    "observations": ProcessingStage.OBSERVATIONS,
    "viterbi": ProcessingStage.VITERBI,
    "segmenting": ProcessingStage.SEGMENTING,
}
_JobState = Literal[
    "running",
    "cancelling",
    "finalizing",
    "completed",
    "cancelled",
    "failed",
]


@dataclass(slots=True)
class _ActiveJob:
    """Job de análise em andamento; existe apenas em memória."""

    track_id: str
    kind: ExtractionKind
    previous_status: ProcessingStatus
    started_at: datetime
    updated_at: datetime
    cancel_event: Event = field(default_factory=Event)
    state: _JobState = "running"
    stage: ProcessingStage = ProcessingStage.DECODING
    completed_frames: int | None = None
    total_frames: int | None = None
    last_report_monotonic: float = 0.0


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
        # Lock dos metadados do job ativo. Nunca é mantido durante a análise
        # pesada: só em transições curtas (início, progresso, cancelamento e
        # commit final). Assim cancelar não bloqueia a análise e a finalização
        # é linearizada contra o pedido de cancelamento.
        self._job_lock = RLock()
        self._active_job: _ActiveJob | None = None
        self._recovery_lock = Lock()
        self._recovered = False

    @property
    def vocal_separation_available(self) -> bool:
        return self._demucs_python is not None and self._demucs_python.is_file()

    def list_tracks(self) -> list[ReferenceTrack]:
        self._ensure_recovered()
        return self._repository.list()

    def get_track(self, track_id: str) -> ReferenceTrack:
        self._ensure_recovered()
        track = self._repository.get(track_id)
        if track is None:
            raise ReferenceNotFound("Referência não encontrada.")
        return track

    def get_note_sequence(self, track_id: str) -> ReferenceNoteSequence | None:
        self._ensure_recovered()
        if not self._repository.exists(track_id):
            raise ReferenceNotFound("Referência não encontrada.")
        return self._repository.get_note_sequence(track_id)

    def get_pitch_trajectory(self, track_id: str) -> PitchTrajectory | None:
        """Devolve o contorno de F0 preservado, quando a referência o possui."""
        self._ensure_recovered()
        if not self._repository.exists(track_id):
            raise ReferenceNotFound("Referência não encontrada.")
        return self._repository.get_pitch_trajectory(track_id)

    def get_status_snapshot(
        self, track_id: str
    ) -> tuple[ReferenceTrack, ProcessingProgress | None]:
        """Lê estado persistido e progresso do job ativo de forma consistente."""
        self._ensure_recovered()
        with self._job_lock:
            track = self._repository.get(track_id)
            if track is None:
                raise ReferenceNotFound("Referência não encontrada.")
            progress = self._job_progress_locked(track_id)
        return track, progress

    def get_job_progress(self, track_id: str) -> ProcessingProgress | None:
        """Progresso do job ativo da referência, ou ``None`` se não houver um."""
        self._ensure_recovered()
        with self._job_lock:
            return self._job_progress_locked(track_id)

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
        with self._mutation_guard(track_id):
            return self._import_midi_notes(track_id, data)

    def _import_midi_notes(self, track_id: str, data: bytes) -> ReferenceTrack:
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
            with self._job_scope(track_id, "pitch_trajectory", track.processing_status) as job:
                cancel_check = self._cancel_check(job)
                progress = self._progress_callback(job)
                try:
                    self._set_job_stage(job, ProcessingStage.DECODING)
                    loaded, prefix = self._load_reference_vocal(path, track, source, vocal)
                    cancel_check()
                    self._set_job_stage(job, ProcessingStage.PREPARING)
                    frames = estimate_pitch(
                        loaded.samples,
                        loaded.sample_rate_hz,
                        cancel_check=cancel_check,
                        progress=progress,
                    )
                    trajectory = self._pitch_trajectory(
                        frames, f"{prefix}{ANALYZER_NAME} {ANALYZER_VERSION}"
                    )
                    self._set_job_stage(job, ProcessingStage.PERSISTING)
                    with self._job_lock:
                        if job.cancel_event.is_set():
                            raise ReferenceExtractionCancelled()
                        job.state = "finalizing"
                        job.updated_at = datetime.now(UTC)
                        if not self._repository.replace_pitch_trajectory(
                            track_id, trajectory, cancel_check=cancel_check
                        ):
                            raise ReferenceNotFound("Referência não encontrada.")
                        job.state = "completed"
                        job.updated_at = datetime.now(UTC)
                        if self._active_job is job:
                            self._active_job = None
                    return trajectory
                except ReferenceExtractionCancelled:
                    self._finish_job_cancelled(job)
                    raise
                except ReferenceError:
                    if job.state == "completed":
                        raise
                    self._finish_job_failure(job, track, cancelled=job.cancel_event.is_set())
                    raise
                except (AudioLoadError, ValueError) as error:
                    if job.state == "completed":
                        raise
                    self._finish_job_failure(job, track, cancelled=job.cancel_event.is_set())
                    raise ReferenceExtractionError(
                        f"Não foi possível extrair a trajetória vocal: {error}"
                    ) from error
                except BaseException:
                    if job.state != "completed":
                        self._finish_job_failure(job, track, cancelled=job.cancel_event.is_set())
                    raise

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
        with self._job_scope(track_id, "notes", track.processing_status) as job:
            cancel_check = self._cancel_check(job)
            progress = self._progress_callback(job)
            try:
                self._set_job_stage(job, ProcessingStage.DECODING)
                with self._job_lock:
                    if job.cancel_event.is_set():
                        raise ReferenceExtractionCancelled()
                    self.update_processing_status(track_id, ProcessingStatus.PROCESSING)
                cancel_check()
                loaded, method_prefix = self._load_reference_vocal(path, track, source, vocal)
                cancel_check()
                self._set_job_stage(job, ProcessingStage.PREPARING)
                result = analyze_pitch(
                    loaded.samples,
                    loaded.sample_rate_hz,
                    cancel_check=cancel_check,
                    progress=progress,
                )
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
                self._set_job_stage(job, ProcessingStage.PERSISTING)
                with self._job_lock:
                    if job.cancel_event.is_set():
                        raise ReferenceExtractionCancelled()
                    job.state = "finalizing"
                    job.updated_at = datetime.now(UTC)
                    if not self._repository.replace_note_sequence(
                        track_id,
                        sequence,
                        updated_at=datetime.now(UTC),
                        processing_status=ProcessingStatus.NEEDS_REVIEW,
                        data_source=DataSource.AUDIO_EXTRACTION,
                        pitch_trajectory=trajectory,
                        replace_pitch_trajectory=True,
                        cancel_check=cancel_check,
                    ):
                        raise ReferenceNotFound("Referência não encontrada.")
                    job.stage = ProcessingStage.FINALIZING
                    job.state = "completed"
                    job.updated_at = datetime.now(UTC)
                    if self._active_job is job:
                        self._active_job = None
                return self.get_track(track_id)
            except ReferenceExtractionCancelled:
                self._finish_job_cancelled(job)
                raise
            except ReferenceError:
                if job.state == "completed":
                    raise
                self._finish_job_failure(job, track, cancelled=job.cancel_event.is_set())
                raise
            except (AudioLoadError, ValueError) as error:
                if job.state == "completed":
                    raise
                self._finish_job_failure(job, track, cancelled=job.cancel_event.is_set())
                raise ReferenceExtractionError(
                    f"Não foi possível extrair a melodia: {error}"
                ) from error
            except Exception as error:
                if job.state == "completed":
                    raise
                self._finish_job_failure(job, track, cancelled=job.cancel_event.is_set())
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
                if job.state != "completed":
                    self._finish_job_failure(job, track, cancelled=job.cancel_event.is_set())
                raise

    def _ensure_recovered(self) -> None:
        if self._recovered:
            return
        with self._recovery_lock:
            if self._recovered:
                return
            self._recover_stale_tracks()
            self._recovered = True

    def recover_interrupted_processes(self) -> list[str]:
        """Recupera estados de análise órfãos após reinício do processo.

        Um ``processing`` persistido sem job ativo nunca será concluído por
        esta instância: com notas anteriores ele volta a ``needs_review`` ou
        ``completed`` (conforme validação); sem notas vira ``failed``. Um
        ``cancelling`` órfão é confirmado como ``cancelled``. A operação é
        idempotente e não fabrica notas nem trajetória.
        """
        with self._recovery_lock:
            recovered = self._recover_stale_tracks()
            self._recovered = True
            return recovered

    def _recover_stale_tracks(self) -> list[str]:
        recovered: list[str] = []
        candidate_ids = self._repository.list_ids_by_status(
            {ProcessingStatus.PROCESSING, ProcessingStatus.CANCELLING}
        )
        for track_id in candidate_ids:
            with self._job_lock:
                job = self._active_job
                if job is not None and job.track_id == track_id:
                    continue
                track = self._repository.get(track_id)
                if track is None:
                    continue
                if track.processing_status not in {
                    ProcessingStatus.PROCESSING,
                    ProcessingStatus.CANCELLING,
                }:
                    continue
                if track.processing_status is ProcessingStatus.CANCELLING:
                    target = ProcessingStatus.CANCELLED
                elif track.note_sequence is not None and not track.note_sequence.is_empty:
                    target = (
                        ProcessingStatus.COMPLETED
                        if track.note_sequence.validation_state is ValidationState.REVIEWED
                        else ProcessingStatus.NEEDS_REVIEW
                    )
                else:
                    target = ProcessingStatus.FAILED
                now = datetime.now(UTC)
                if self._repository.update_processing_status(track.id, target, now):
                    recovered.append(track.id)
                    logger.warning(
                        "Estado órfão de processamento recuperado na referência %s: %s -> %s.",
                        track.id,
                        track.processing_status.value,
                        target.value,
                    )
        return recovered

    def request_cancellation(
        self, track_id: str
    ) -> tuple[ReferenceTrack, ProcessingProgress | None]:
        """Solicita cancelamento cooperativo da análise ativa da referência.

        É idempotente: repetir o pedido mantém o job em cancelamento ou
        devolve o estado já encerrado. Pedidos para outra referência nunca
        interferem no job ativo de uma referência diferente.
        """
        self._ensure_recovered()
        with self._job_lock:
            job = self._active_job
            if (
                job is not None
                and job.track_id == track_id
                and job.state in {"running", "cancelling"}
            ):
                job.cancel_event.set()
                if job.state == "running":
                    job.state = "cancelling"
                    job.updated_at = datetime.now(UTC)
                    if job.kind == "notes":
                        try:
                            self._transition_status(track_id, ProcessingStatus.CANCELLING)
                        except Exception:
                            logger.warning(
                                "Não foi possível persistir o cancelamento da referência %s.",
                                track_id,
                                exc_info=True,
                            )
                job.updated_at = datetime.now(UTC)
            else:
                track = self._repository.get(track_id)
                if track is None:
                    raise ReferenceNotFound("Referência não encontrada.")
                if track.processing_status in {
                    ProcessingStatus.PROCESSING,
                    ProcessingStatus.CANCELLING,
                }:
                    # Sem job nesta instância, não há trabalho em curso que
                    # possa gravar resultado depois: o encerramento é imediato.
                    self._repository.update_processing_status(
                        track_id,
                        ProcessingStatus.CANCELLED,
                        datetime.now(UTC),
                    )
            track = self._repository.get(track_id)
            if track is None:
                raise ReferenceNotFound("Referência não encontrada.")
            progress = self._job_progress_locked(track_id)
        return track, progress

    def _job_progress_locked(self, track_id: str) -> ProcessingProgress | None:
        job = self._active_job
        if job is None or job.track_id != track_id:
            return None
        if job.state in {"completed", "cancelled", "failed"}:
            return None
        return ProcessingProgress(
            stage=job.stage,
            started_at=job.started_at,
            updated_at=job.updated_at,
            completed_frames=job.completed_frames,
            total_frames=job.total_frames,
            cancel_requested=job.cancel_event.is_set(),
        )

    @contextmanager
    def _job_scope(
        self, track_id: str, kind: ExtractionKind, previous_status: ProcessingStatus
    ) -> Iterator[_ActiveJob]:
        now = datetime.now(UTC)
        job = _ActiveJob(
            track_id=track_id,
            kind=kind,
            previous_status=previous_status,
            started_at=now,
            updated_at=now,
        )
        with self._job_lock:
            if self._active_job is not None:
                raise ReferenceExtractionError(
                    "Outra referência está em análise. Tente novamente quando ela for concluída.",
                    code="reference_extraction_busy",
                )
            self._active_job = job
        try:
            yield job
        finally:
            with self._job_lock:
                if self._active_job is job:
                    self._active_job = None

    def _cancel_check(self, job: _ActiveJob) -> Callable[[], None]:
        def check() -> None:
            if job.cancel_event.is_set():
                raise ReferenceExtractionCancelled()

        return check

    def _progress_callback(self, job: _ActiveJob) -> Callable[[str, int | None, int | None], None]:
        def report(stage: str, completed: int | None, total: int | None) -> None:
            mapped = _STAGE_MAP.get(stage)
            if mapped is None:
                return
            self._record_progress(job, mapped, completed, total)

        return report

    def _set_job_stage(self, job: _ActiveJob, stage: ProcessingStage) -> None:
        if job.cancel_event.is_set():
            raise ReferenceExtractionCancelled()
        with self._job_lock:
            if self._active_job is not job:
                return
            job.stage = stage
            job.completed_frames = None
            job.total_frames = None
            job.updated_at = datetime.now(UTC)
            job.last_report_monotonic = perf_counter()

    def _record_progress(
        self,
        job: _ActiveJob,
        stage: ProcessingStage,
        completed: int | None,
        total: int | None,
    ) -> None:
        now_mono = perf_counter()
        with self._job_lock:
            if self._active_job is not job:
                return
            if job.state not in {"running", "cancelling"}:
                return
            changed_stage = stage is not job.stage
            changed_counts = completed != job.completed_frames or total != job.total_frames
            if not changed_stage and not changed_counts:
                return
            finished = completed is not None and total is not None and completed >= total
            if (
                not changed_stage
                and not finished
                and now_mono - job.last_report_monotonic < _PROGRESS_MIN_INTERVAL_SECONDS
            ):
                return
            job.stage = stage
            job.completed_frames = completed
            job.total_frames = total
            job.updated_at = datetime.now(UTC)
            job.last_report_monotonic = now_mono

    def _finish_job_cancelled(self, job: _ActiveJob) -> None:
        now = datetime.now(UTC)
        with self._job_lock:
            if job.state == "completed":
                return
            job.state = "cancelled"
            job.cancel_event.set()
            job.updated_at = now
            if self._active_job is job:
                self._active_job = None
            if job.kind == "notes":
                try:
                    track = self._repository.get(job.track_id)
                    if track is not None and track.processing_status in {
                        ProcessingStatus.PROCESSING,
                        ProcessingStatus.CANCELLING,
                    }:
                        ensure_transition(track.processing_status, ProcessingStatus.CANCELLED)
                        self._repository.update_processing_status(
                            job.track_id, ProcessingStatus.CANCELLED, now
                        )
                except Exception:
                    logger.warning(
                        "Não foi possível confirmar o cancelamento da referência %s.",
                        job.track_id,
                        exc_info=True,
                    )
                    self._recovered = False

    def _finish_job_failure(
        self,
        job: _ActiveJob,
        track: ReferenceTrack,
        *,
        cancelled: bool = False,
    ) -> None:
        now = datetime.now(UTC)
        with self._job_lock:
            if job.state == "completed":
                return
            if cancelled:
                job.state = "cancelled"
                job.cancel_event.set()
            else:
                job.state = "failed"
            job.updated_at = now
            if self._active_job is job:
                self._active_job = None
            if job.kind == "notes":
                if cancelled:
                    try:
                        current = self._repository.get(job.track_id)
                        if current is not None and current.processing_status in {
                            ProcessingStatus.PROCESSING,
                            ProcessingStatus.CANCELLING,
                        }:
                            self._repository.update_processing_status(
                                job.track_id, ProcessingStatus.CANCELLED, now
                            )
                    except Exception:
                        logger.warning(
                            "Não foi possível confirmar o cancelamento da referência %s.",
                            job.track_id,
                            exc_info=True,
                        )
                        self._recovered = False
                else:
                    self._restore_after_extraction_failure(track)

    def _transition_status(self, track_id: str, target: ProcessingStatus) -> ReferenceTrack:
        current = self.get_track(track_id)
        ensure_transition(current.processing_status, target)
        if current.processing_status is target:
            return current
        if not self._repository.update_processing_status(track_id, target, datetime.now(UTC)):
            raise ReferenceNotFound("Referência não encontrada.")
        return self.get_track(track_id)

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
        with self._mutation_guard(track_id):
            return self._update_note(track_id, note_id, changes)

    def _update_note(
        self, track_id: str, note_id: str, changes: Mapping[str, object]
    ) -> ReferenceTrack:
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
        with self._mutation_guard(track_id):
            return self._delete_note(track_id, note_id)

    def _delete_note(self, track_id: str, note_id: str) -> ReferenceTrack:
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
        with self._mutation_guard(track_id):
            return self._review_notes(track_id)

    def _review_notes(self, track_id: str) -> ReferenceTrack:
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
        with self._mutation_guard(track_id):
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

    @contextmanager
    def _mutation_guard(self, track_id: str) -> Iterator[None]:
        """Serializa mutações de uma referência contra um job ativo nela.

        Enquanto a análise está em curso, edições de notas/status, importação
        MIDI e exclusão são rejeitadas para não competir com o commit final.
        O lock é reentrante para permitir chamadas internas do próprio serviço.
        """
        self._ensure_recovered()
        with self._job_lock:
            job = self._active_job
            if (
                job is not None
                and job.track_id == track_id
                and job.state in {"running", "cancelling", "finalizing"}
            ):
                raise ReferenceExtractionError(
                    "A referência está em análise. Aguarde a conclusão ou "
                    "cancele antes de alterá-la.",
                    code="reference_extraction_busy",
                )
            yield

    def _restore_after_extraction_failure(self, track: ReferenceTrack) -> None:
        status = ProcessingStatus.FAILED
        if track.note_sequence is not None and track.processing_status in {
            ProcessingStatus.NEEDS_REVIEW,
            ProcessingStatus.COMPLETED,
            ProcessingStatus.CANCELLED,
        }:
            status = track.processing_status
        restored = False
        try:
            self.update_processing_status(track.id, status)
            restored = True
        except Exception:
            logger.warning(
                "Não foi possível restaurar o estado da referência %s.",
                track.id,
                exc_info=True,
            )
        if not restored:
            # Permite que uma operação futura tente recuperar o estado órfão
            # caso o SQLite volte a responder.
            self._recovered = False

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

        with self._mutation_guard(track_id):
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
        self._ensure_recovered()
        if not isinstance(status, ProcessingStatus):
            raise ReferenceValidationError("Estado de processamento inválido.")
        return self._transition_status(track_id, status)

    def update_manual_processing_status(
        self, track_id: str, status: ProcessingStatus
    ) -> ReferenceTrack:
        """Atualiza o status pelo endpoint genérico sem fabricar estados de job."""
        if not isinstance(status, ProcessingStatus):
            raise ReferenceValidationError("Estado de processamento inválido.")
        ensure_manual_status_update(status)
        with self._mutation_guard(track_id):
            return self._transition_status(track_id, status)

    def delete_track(self, track_id: str) -> None:
        with self._mutation_guard(track_id):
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
