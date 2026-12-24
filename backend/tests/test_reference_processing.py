"""Testes do Marco 2.17: estados, progresso, cancelamento e recuperação."""

from __future__ import annotations

import sqlite3
import threading
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.audio_engine.pitch import PitchConfig, analyze_pitch
from app.audio_engine.pyin import pyin
from app.persistence.reference_repository import SqliteReferenceRepository
from app.reference.errors import (
    ReferenceExtractionCancelled,
    ReferenceExtractionError,
    ReferenceNotFound,
    ReferenceValidationError,
)
from app.reference.models import (
    DataSource,
    PitchSample,
    PitchTrajectory,
    ProcessingStatus,
    ReferenceNote,
    ReferenceNoteSequence,
    ReferenceTrack,
    ValidationState,
)
from app.reference.processing import (
    ProcessingProgress,
    ProcessingStage,
    can_transition,
    ensure_manual_status_update,
    ensure_transition,
)
from app.reference.storage import LocalReferenceAudioStorage
from app.services import reference_library as reference_library_module
from app.services.reference_library import ReferenceLibraryService, _ActiveJob

SAMPLE_RATE_HZ = 8000
ENDPOINT = "/references"


def wav_bytes(*, seconds: float = 0.8, frequency_hz: float = 440.0) -> bytes:
    time_axis = np.arange(int(SAMPLE_RATE_HZ * seconds)) / SAMPLE_RATE_HZ
    mono = 0.4 * np.sin(2 * np.pi * frequency_hz * time_axis)
    buffer = BytesIO()
    sf.write(buffer, mono, SAMPLE_RATE_HZ, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def build_service(
    tmp_path: Path, name: str = "processing"
) -> tuple[ReferenceLibraryService, SqliteReferenceRepository]:
    repository = SqliteReferenceRepository(tmp_path / f"{name}.sqlite3")
    storage = LocalReferenceAudioStorage(tmp_path / f"{name}_audio")
    service = ReferenceLibraryService(
        repository=repository,
        storage=storage,
        max_audio_bytes=10 * 1024 * 1024,
        max_duration_seconds=60.0,
    )
    return service, repository


def create_track(service: ReferenceLibraryService, title: str = "Referência") -> ReferenceTrack:
    return service.create_track(
        title=title,
        data=wav_bytes(),
        original_name="referencia.wav",
    )


def start_worker(callable_: Callable[[], object]) -> tuple[threading.Thread, dict[str, object]]:
    outcome: dict[str, object] = {}

    def run() -> None:
        try:
            outcome["result"] = callable_()
        except BaseException as error:  # o teste inspeciona a exceção
            outcome["error"] = error

    thread = threading.Thread(target=run, daemon=True)
    thread.start()
    return thread, outcome


def join_worker(thread: threading.Thread, release: threading.Event) -> None:
    release.set()
    thread.join(timeout=10)
    assert not thread.is_alive(), "job de análise não terminou após liberar o bloqueio"


def install_progress_blocker(
    monkeypatch: pytest.MonkeyPatch,
    *,
    analyze: bool = True,
    target: str = "yin",
    fail: bool = False,
):
    """Bloqueia (ou falha) a análise real no instante em que a etapa é relatada."""
    module = reference_library_module
    original = module.analyze_pitch if analyze else module.estimate_pitch
    entered = threading.Event()
    release = threading.Event()
    state = {"enabled": True, "blocked": False}

    def wrapped(signal, sample_rate_hz, **kwargs):
        progress = kwargs.get("progress")

        def observe(stage: str, completed: int | None, total: int | None) -> None:
            if progress is not None:
                progress(stage, completed, total)
            if stage != target or not state["enabled"]:
                return
            if fail:
                raise RuntimeError(f"falha simulada em {stage}")
            if not state["blocked"]:
                state["blocked"] = True
                entered.set()
                release.wait(timeout=10)

        kwargs["progress"] = observe
        return original(signal, sample_rate_hz, **kwargs)

    attribute = "analyze_pitch" if analyze else "estimate_pitch"
    monkeypatch.setattr(module, attribute, wrapped)
    return entered, release, state


def install_stage_blocker(
    monkeypatch: pytest.MonkeyPatch,
    service: ReferenceLibraryService,
    target: ProcessingStage,
):
    original_set_stage = service._set_job_stage
    entered = threading.Event()
    release = threading.Event()
    state = {"enabled": True}

    def wrapped(job: _ActiveJob, stage: ProcessingStage) -> None:
        original_set_stage(job, stage)
        if stage is target and state["enabled"]:
            state["enabled"] = False
            entered.set()
            release.wait(timeout=10)

    monkeypatch.setattr(service, "_set_job_stage", wrapped)
    return entered, release, state


def manual_sequence(
    *, validation_state: ValidationState = ValidationState.NEEDS_REVIEW
) -> ReferenceNoteSequence:
    return ReferenceNoteSequence(
        notes=(
            ReferenceNote(
                midi_note=60,
                start_seconds=0.0,
                end_seconds=0.5,
            ),
        ),
        source=DataSource.MANUAL,
        extraction_method="fixture",
        validation_state=validation_state,
    )


def manual_trajectory() -> PitchTrajectory:
    return PitchTrajectory(
        samples=(PitchSample(time_seconds=0.0, frequency_hz=440.0, confidence=0.9),),
        extraction_method="fixture",
    )


def persist_manual_data(
    service: ReferenceLibraryService,
    repository: SqliteReferenceRepository,
    track_id: str,
    *,
    validation_state: ValidationState = ValidationState.NEEDS_REVIEW,
) -> tuple[ReferenceNoteSequence, PitchTrajectory]:
    sequence = manual_sequence(validation_state=validation_state)
    service.replace_note_sequence(track_id, sequence)
    trajectory = manual_trajectory()
    assert repository.replace_pitch_trajectory(track_id, trajectory)
    if validation_state is ValidationState.REVIEWED:
        service.review_notes(track_id)
    loaded_sequence = service.get_note_sequence(track_id)
    loaded_trajectory = service.get_pitch_trajectory(track_id)
    assert loaded_sequence is not None
    assert loaded_trajectory is not None
    return loaded_sequence, loaded_trajectory


def create_http_reference(client: TestClient, *, title: str = "Música") -> dict[str, object]:
    response = client.post(
        ENDPOINT,
        data={"title": title},
        files={"audio": ("musica.wav", wav_bytes(), "audio/wav")},
    )
    assert response.status_code == 201
    return response.json()


# ---------------------------------------------------------------------------
# Domínio: estados, transições e progresso
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("current", "target", "allowed"),
    [
        (ProcessingStatus.PENDING, ProcessingStatus.PROCESSING, True),
        (ProcessingStatus.PENDING, ProcessingStatus.CANCELLED, True),
        (ProcessingStatus.PROCESSING, ProcessingStatus.CANCELLING, True),
        (ProcessingStatus.PROCESSING, ProcessingStatus.CANCELLED, True),
        (ProcessingStatus.PROCESSING, ProcessingStatus.NEEDS_REVIEW, True),
        (ProcessingStatus.CANCELLING, ProcessingStatus.CANCELLED, True),
        (ProcessingStatus.CANCELLING, ProcessingStatus.PROCESSING, False),
        (ProcessingStatus.CANCELLED, ProcessingStatus.PROCESSING, True),
        (ProcessingStatus.COMPLETED, ProcessingStatus.PROCESSING, True),
        (ProcessingStatus.COMPLETED, ProcessingStatus.CANCELLING, False),
        (ProcessingStatus.COMPLETED, ProcessingStatus.CANCELLED, False),
        (ProcessingStatus.NEEDS_REVIEW, ProcessingStatus.CANCELLING, False),
        (ProcessingStatus.FAILED, ProcessingStatus.CANCELLED, False),
        (ProcessingStatus.FAILED, ProcessingStatus.PROCESSING, True),
    ],
)
def test_transition_table_is_validated(
    current: ProcessingStatus, target: ProcessingStatus, allowed: bool
) -> None:
    assert can_transition(current, target) is allowed
    if allowed:
        ensure_transition(current, target)
    else:
        with pytest.raises(ReferenceValidationError):
            ensure_transition(current, target)


def test_same_state_transition_and_invalid_values() -> None:
    for status in ProcessingStatus:
        assert can_transition(status, status)
    assert not can_transition("processing", ProcessingStatus.PROCESSING)  # type: ignore[arg-type]


@pytest.mark.parametrize(
    "status",
    [
        ProcessingStatus.PROCESSING,
        ProcessingStatus.CANCELLING,
        ProcessingStatus.CANCELLED,
    ],
)
def test_manual_endpoint_cannot_fabricate_job_controlled_statuses(
    status: ProcessingStatus,
) -> None:
    with pytest.raises(ReferenceValidationError):
        ensure_manual_status_update(status)


@pytest.mark.parametrize(
    "status",
    [
        ProcessingStatus.PENDING,
        ProcessingStatus.FAILED,
        ProcessingStatus.NEEDS_REVIEW,
        ProcessingStatus.COMPLETED,
    ],
)
def test_manual_endpoint_accepts_non_job_statuses(status: ProcessingStatus) -> None:
    ensure_manual_status_update(status)


def _moment(seconds: int = 0) -> datetime:
    return datetime(2026, 12, 23, 12, 0, tzinfo=UTC) + timedelta(seconds=seconds)


@pytest.mark.parametrize(
    "kwargs",
    [
        {"started_at": datetime(2026, 12, 23, 12, 0)},
        {"updated_at": _moment(-1)},
        {"completed_frames": -1},
        {"total_frames": -1},
        {"completed_frames": 5, "total_frames": 4},
        {"stage": "yin"},
    ],
)
def test_processing_progress_rejects_inconsistent_values(kwargs: dict[str, object]) -> None:
    payload: dict[str, object] = {
        "stage": ProcessingStage.YIN,
        "started_at": _moment(),
        "updated_at": _moment(1),
        "completed_frames": None,
        "total_frames": None,
    }
    payload.update(kwargs)
    with pytest.raises((ReferenceValidationError, ValueError)):
        ProcessingProgress(**payload)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Motor de áudio: callbacks cooperativos não alteram resultados
# ---------------------------------------------------------------------------


def test_pyin_progress_and_cancel_callbacks_preserve_results_bit_for_bit() -> None:
    time_axis = np.arange(int(0.5 * SAMPLE_RATE_HZ)) / SAMPLE_RATE_HZ
    mono = 0.35 * np.sin(2 * np.pi * 220.0 * time_axis)

    def run(**callbacks):
        events: list[tuple[str, int | None, int | None]] = []
        progress = callbacks.get("progress")
        if progress is not None:

            def report(stage: str, completed: int | None, total: int | None) -> None:
                events.append((stage, completed, total))
                progress(stage, completed, total)

            callbacks["progress"] = report
        result = pyin(
            mono,
            fmin=65.0,
            fmax=1000.0,
            sr=SAMPLE_RATE_HZ,
            frame_length=1024,
            hop_length=128,
            block_frames=4,
            **callbacks,
        )
        return result, events

    baseline, _ = run()
    observed, events = run(progress=lambda *_args: None, cancel_check=lambda: None)
    for left, right in zip(baseline, observed, strict=True):
        assert np.array_equal(left, right, equal_nan=True)
    stages = {stage for stage, _, _ in events}
    assert stages == {"yin", "observations", "viterbi"}
    totals = {total for _, _, total in events}
    assert len(totals) == 1
    total_frames = next(iter(totals))
    assert total_frames and total_frames > 0
    assert events[-1][0] == "viterbi" and events[-1][1] == total_frames


@pytest.mark.parametrize("limit", [1, 2, 5, 12, 25])
def test_pyin_cancellation_is_cooperative_between_checks(limit: int) -> None:
    time_axis = np.arange(int(0.5 * SAMPLE_RATE_HZ)) / SAMPLE_RATE_HZ
    mono = 0.35 * np.sin(2 * np.pi * 220.0 * time_axis)
    calls = 0

    def stop() -> None:
        nonlocal calls
        calls += 1
        if calls == limit:
            raise ReferenceExtractionCancelled()

    with pytest.raises(ReferenceExtractionCancelled):
        pyin(
            mono,
            fmin=65.0,
            fmax=1000.0,
            sr=SAMPLE_RATE_HZ,
            frame_length=1024,
            hop_length=128,
            block_frames=2,
            cancel_check=stop,
        )
    assert calls == limit


def test_analyze_pitch_cancellation_before_segmentation() -> None:
    time_axis = np.arange(int(0.5 * SAMPLE_RATE_HZ)) / SAMPLE_RATE_HZ
    mono = 0.35 * np.sin(2 * np.pi * 220.0 * time_axis)

    def cancel_on_segmenting(stage: str, _completed, _total) -> None:
        if stage == "segmenting":
            raise ReferenceExtractionCancelled()

    with pytest.raises(ReferenceExtractionCancelled):
        analyze_pitch(
            mono,
            SAMPLE_RATE_HZ,
            config=PitchConfig(frame_length=1024, hop_length=128),
            progress=cancel_on_segmenting,
        )


# ---------------------------------------------------------------------------
# Serviço: progresso real, throttling e cancelamento por etapa
# ---------------------------------------------------------------------------


def test_service_progress_is_real_and_disappears_after_completion(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    service, _repository = build_service(tmp_path)
    track = create_track(service)
    entered, release, _state = install_progress_blocker(monkeypatch, target="yin")

    thread, outcome = start_worker(lambda: service.extract_notes(track.id))
    try:
        assert entered.wait(timeout=10)
        track_mid, progress = service.get_status_snapshot(track.id)
        assert track_mid.processing_status is ProcessingStatus.PROCESSING
        assert progress is not None
        assert progress.stage is ProcessingStage.YIN
        assert progress.cancel_requested is False
        assert progress.total_frames is not None and progress.total_frames > 0
        assert progress.completed_frames == 0
        assert progress.started_at <= progress.updated_at
        assert service.get_job_progress(track.id) == progress
    finally:
        join_worker(thread, release)

    assert "error" not in outcome
    assert outcome["result"].processing_status is ProcessingStatus.NEEDS_REVIEW
    final_track = service.get_track(track.id)
    assert final_track.processing_status is ProcessingStatus.NEEDS_REVIEW
    assert final_track.note_sequence is not None and not final_track.note_sequence.is_empty
    assert service.get_pitch_trajectory(track.id) is not None
    assert service.get_job_progress(track.id) is None
    assert service.get_status_snapshot(track.id)[1] is None


def test_progress_updates_are_throttled_per_stage_but_stage_and_completion_are_not(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    service, _repository = build_service(tmp_path)
    clock = {"now": 100.0}
    monkeypatch.setattr(reference_library_module, "perf_counter", lambda: clock["now"])
    now = datetime.now(UTC)
    job = _ActiveJob(
        track_id="track",
        kind="notes",
        previous_status=ProcessingStatus.PENDING,
        started_at=now,
        updated_at=now,
    )
    with service._job_lock:
        service._active_job = job
    try:
        service._record_progress(job, ProcessingStage.YIN, 0, 100)
        assert service.get_job_progress("track").completed_frames == 0

        clock["now"] = 100.05
        service._record_progress(job, ProcessingStage.YIN, 10, 100)
        assert service.get_job_progress("track").completed_frames == 0

        clock["now"] = 100.06
        service._record_progress(job, ProcessingStage.OBSERVATIONS, 10, 100)
        assert service.get_job_progress("track").stage is ProcessingStage.OBSERVATIONS

        clock["now"] = 100.07
        service._record_progress(job, ProcessingStage.YIN, 10, 100)
        assert service.get_job_progress("track").stage is ProcessingStage.YIN

        clock["now"] = 100.08
        service._record_progress(job, ProcessingStage.YIN, 100, 100)
        assert service.get_job_progress("track").completed_frames == 100

        clock["now"] = 100.09
        service._record_progress(job, ProcessingStage.YIN, 90, 100)
        assert service.get_job_progress("track").completed_frames == 100
    finally:
        with service._job_lock:
            service._active_job = None


@pytest.mark.parametrize(
    "stage",
    [
        "yin",
        "observations",
        "viterbi",
        "segmenting",
    ],
)
def test_cancel_during_audio_analysis_stage(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, stage: str
) -> None:
    service, _repository = build_service(tmp_path)
    track = create_track(service)
    entered, release, _state = install_progress_blocker(monkeypatch, target=stage)
    thread, outcome = start_worker(lambda: service.extract_notes(track.id))
    try:
        assert entered.wait(timeout=10)
        _track, progress = service.get_status_snapshot(track.id)
        assert progress is not None
        assert progress.stage is ProcessingStage(stage)
        assert progress.cancel_requested is False

        cancelling, cancel_progress = service.request_cancellation(track.id)
        assert cancelling.processing_status is ProcessingStatus.CANCELLING
        assert cancel_progress is not None
        assert cancel_progress.cancel_requested is True
        assert cancel_progress.stage is ProcessingStage(stage)

        repeated, repeated_progress = service.request_cancellation(track.id)
        assert repeated.processing_status is ProcessingStatus.CANCELLING
        assert repeated_progress is not None
        assert repeated_progress.cancel_requested is True
    finally:
        join_worker(thread, release)

    assert isinstance(outcome.get("error"), ReferenceExtractionCancelled)
    final = service.get_track(track.id)
    assert final.processing_status is ProcessingStatus.CANCELLED
    assert final.note_sequence is None
    assert service.get_pitch_trajectory(track.id) is None
    assert service.get_job_progress(track.id) is None

    after, after_progress = service.request_cancellation(track.id)
    assert after.processing_status is ProcessingStatus.CANCELLED
    assert after_progress is None
    assert service._extraction_lock.acquire(blocking=False)
    service._extraction_lock.release()


@pytest.mark.parametrize(
    "target",
    [
        ProcessingStage.DECODING,
        ProcessingStage.PREPARING,
        ProcessingStage.PERSISTING,
    ],
)
def test_cancel_during_service_stage(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, target: ProcessingStage
) -> None:
    service, _repository = build_service(tmp_path)
    track = create_track(service)
    entered, release, _state = install_stage_blocker(monkeypatch, service, target)
    thread, outcome = start_worker(lambda: service.extract_notes(track.id))
    try:
        assert entered.wait(timeout=10)
        _track, progress = service.get_status_snapshot(track.id)
        assert progress is not None
        assert progress.stage is target

        cancelling, cancel_progress = service.request_cancellation(track.id)
        assert cancelling.processing_status is ProcessingStatus.CANCELLING
        assert cancel_progress is not None
        assert cancel_progress.cancel_requested is True
    finally:
        join_worker(thread, release)

    assert isinstance(outcome.get("error"), ReferenceExtractionCancelled)
    final = service.get_track(track.id)
    assert final.processing_status is ProcessingStatus.CANCELLED
    assert final.note_sequence is None
    assert service.get_pitch_trajectory(track.id) is None
    assert service.get_job_progress(track.id) is None
    assert service._extraction_lock.acquire(blocking=False)
    service._extraction_lock.release()


def test_cancel_is_isolated_per_reference_and_unknown_returns_not_found(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    service, _repository = build_service(tmp_path)
    first = create_track(service, "Primeira")
    second = create_track(service, "Segunda")
    entered, release, _state = install_progress_blocker(monkeypatch, target="yin")
    thread, outcome = start_worker(lambda: service.extract_notes(first.id))
    try:
        assert entered.wait(timeout=10)
        other, other_progress = service.request_cancellation(second.id)
        assert other.processing_status is ProcessingStatus.PENDING
        assert other_progress is None

        _track, progress = service.get_status_snapshot(first.id)
        assert progress is not None and progress.cancel_requested is False

        with pytest.raises(ReferenceNotFound):
            service.request_cancellation("missing")

        cancelling, cancel_progress = service.request_cancellation(first.id)
        assert cancelling.processing_status is ProcessingStatus.CANCELLING
        assert cancel_progress is not None and cancel_progress.cancel_requested is True
    finally:
        join_worker(thread, release)

    assert isinstance(outcome.get("error"), ReferenceExtractionCancelled)
    assert service.get_track(first.id).processing_status is ProcessingStatus.CANCELLED
    assert service.get_track(second.id).processing_status is ProcessingStatus.PENDING


def test_cancel_after_completion_and_on_idle_track_are_no_ops(tmp_path: Path) -> None:
    service, _repository = build_service(tmp_path)
    idle = create_track(service, "Ociosa")
    idle_after, idle_progress = service.request_cancellation(idle.id)
    assert idle_after.processing_status is ProcessingStatus.PENDING
    assert idle_progress is None

    completed = create_track(service, "Concluída")
    result = service.extract_notes(completed.id)
    assert result.processing_status is ProcessingStatus.NEEDS_REVIEW
    notes_before = result.note_sequence
    trajectory_before = service.get_pitch_trajectory(completed.id)

    after, progress = service.request_cancellation(completed.id)
    assert after.processing_status is ProcessingStatus.NEEDS_REVIEW
    assert progress is None
    assert service.get_track(completed.id).note_sequence == notes_before
    assert service.get_pitch_trajectory(completed.id) == trajectory_before


def test_cancel_during_reprocessing_preserves_previous_notes_and_trajectory(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    service, _repository = build_service(tmp_path)
    track = create_track(service)
    first = service.extract_notes(track.id)
    saved_notes = first.note_sequence
    saved_trajectory = service.get_pitch_trajectory(track.id)
    assert saved_notes is not None and not saved_notes.is_empty
    assert saved_trajectory is not None

    entered, release, state = install_progress_blocker(monkeypatch, target="yin")
    thread, outcome = start_worker(lambda: service.extract_notes(track.id))
    try:
        assert entered.wait(timeout=10)
        in_progress = service.get_track(track.id)
        assert in_progress.processing_status is ProcessingStatus.PROCESSING
        assert in_progress.note_sequence == saved_notes
        assert service.get_pitch_trajectory(track.id) == saved_trajectory
        service.request_cancellation(track.id)
    finally:
        join_worker(thread, release)

    assert isinstance(outcome.get("error"), ReferenceExtractionCancelled)
    cancelled = service.get_track(track.id)
    assert cancelled.processing_status is ProcessingStatus.CANCELLED
    assert cancelled.note_sequence == saved_notes
    assert service.get_pitch_trajectory(track.id) == saved_trajectory
    assert service.get_job_progress(track.id) is None

    state["enabled"] = False
    reprocessed = service.extract_notes(track.id)
    assert reprocessed.processing_status is ProcessingStatus.NEEDS_REVIEW
    assert reprocessed.note_sequence is not None and not reprocessed.note_sequence.is_empty
    assert service.get_pitch_trajectory(track.id) is not None


def test_cancel_isolated_trajectory_does_not_change_persisted_status(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    service, _repository = build_service(tmp_path)
    track = create_track(service)
    service.extract_notes(track.id)
    service.review_notes(track.id)
    saved_track = service.get_track(track.id)
    saved_trajectory = service.get_pitch_trajectory(track.id)
    assert saved_track.processing_status is ProcessingStatus.COMPLETED
    assert saved_trajectory is not None

    entered, release, _state = install_progress_blocker(monkeypatch, analyze=False, target="yin")
    thread, outcome = start_worker(lambda: service.extract_pitch_trajectory(track.id))
    try:
        assert entered.wait(timeout=10)
        _track, progress = service.get_status_snapshot(track.id)
        assert progress is not None
        assert progress.stage is ProcessingStage.YIN
        assert progress.cancel_requested is False

        cancelling, cancel_progress = service.request_cancellation(track.id)
        assert cancelling.processing_status is ProcessingStatus.COMPLETED
        assert cancel_progress is not None
        assert cancel_progress.cancel_requested is True
    finally:
        join_worker(thread, release)

    assert isinstance(outcome.get("error"), ReferenceExtractionCancelled)
    final = service.get_track(track.id)
    assert final.processing_status is ProcessingStatus.COMPLETED
    assert service.get_pitch_trajectory(track.id) == saved_trajectory
    assert service.get_job_progress(track.id) is None
    after, after_progress = service.request_cancellation(track.id)
    assert after.processing_status is ProcessingStatus.COMPLETED
    assert after_progress is None
    assert service._extraction_lock.acquire(blocking=False)
    service._extraction_lock.release()


# ---------------------------------------------------------------------------
# Falhas por etapa, SQLite e recuperação
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("stage", ["yin", "observations", "viterbi", "segmenting"])
def test_analysis_failure_restores_state_without_partial_write(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, stage: str
) -> None:
    service, _repository = build_service(tmp_path)
    track = create_track(service)
    _entered, _release, state = install_progress_blocker(monkeypatch, target=stage, fail=True)

    with pytest.raises(ReferenceExtractionError):
        service.extract_notes(track.id)

    final = service.get_track(track.id)
    assert final.processing_status is ProcessingStatus.FAILED
    assert final.note_sequence is None
    assert service.get_pitch_trajectory(track.id) is None
    assert service.get_job_progress(track.id) is None
    assert service._extraction_lock.acquire(blocking=False)
    service._extraction_lock.release()

    state["enabled"] = False
    recovered = service.extract_notes(track.id)
    assert recovered.processing_status is ProcessingStatus.NEEDS_REVIEW
    assert recovered.note_sequence is not None and not recovered.note_sequence.is_empty


def test_reprocessing_failure_preserves_previous_completed_data(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    service, _repository = build_service(tmp_path)
    track = create_track(service)
    service.extract_notes(track.id)
    service.review_notes(track.id)
    saved_track = service.get_track(track.id)
    saved_notes = saved_track.note_sequence
    saved_trajectory = service.get_pitch_trajectory(track.id)
    assert saved_track.processing_status is ProcessingStatus.COMPLETED
    assert saved_notes is not None
    assert saved_trajectory is not None

    _entered, _release, state = install_progress_blocker(monkeypatch, target="yin", fail=True)
    with pytest.raises(ReferenceExtractionError):
        service.extract_notes(track.id)

    restored = service.get_track(track.id)
    assert restored.processing_status is ProcessingStatus.COMPLETED
    assert restored.note_sequence == saved_notes
    assert service.get_pitch_trajectory(track.id) == saved_trajectory
    assert service.get_job_progress(track.id) is None

    state["enabled"] = False
    reprocessed = service.extract_notes(track.id)
    assert reprocessed.processing_status is ProcessingStatus.NEEDS_REVIEW


def test_corrupt_stored_audio_fails_cleanly_and_can_recover(tmp_path: Path) -> None:
    service, _repository = build_service(tmp_path)
    track = create_track(service)
    path, _track = service.get_audio_path(track.id)
    original_bytes = path.read_bytes()
    path.write_bytes(b"arquivo corrompido")

    with pytest.raises(ReferenceExtractionError):
        service.extract_notes(track.id)

    failed = service.get_track(track.id)
    assert failed.processing_status is ProcessingStatus.FAILED
    assert failed.note_sequence is None
    assert service.get_pitch_trajectory(track.id) is None
    assert service.get_job_progress(track.id) is None
    assert service._extraction_lock.acquire(blocking=False)
    service._extraction_lock.release()

    path.write_bytes(original_bytes)
    recovered = service.extract_notes(track.id)
    assert recovered.processing_status is ProcessingStatus.NEEDS_REVIEW
    assert recovered.note_sequence is not None and not recovered.note_sequence.is_empty


def test_repository_cancel_check_rolls_back_notes_and_trajectory_atomically(
    tmp_path: Path,
) -> None:
    service, repository = build_service(tmp_path)
    track = create_track(service)
    baseline_notes, baseline_trajectory = persist_manual_data(service, repository, track.id)

    replacement_sequence = ReferenceNoteSequence(
        notes=(
            ReferenceNote(
                midi_note=67,
                start_seconds=0.0,
                end_seconds=0.5,
            ),
        ),
        source=DataSource.AUDIO_EXTRACTION,
        extraction_method="replacement",
    )
    replacement_trajectory = PitchTrajectory(
        samples=(PitchSample(time_seconds=0.0, frequency_hz=523.25, confidence=0.8),),
        extraction_method="replacement",
    )
    checks = {"count": 0}

    def cancel_on_commit() -> None:
        checks["count"] += 1
        if checks["count"] == 2:
            raise ReferenceExtractionCancelled()

    with pytest.raises(ReferenceExtractionCancelled):
        repository.replace_note_sequence(
            track.id,
            replacement_sequence,
            updated_at=datetime.now(UTC),
            processing_status=ProcessingStatus.NEEDS_REVIEW,
            data_source=DataSource.AUDIO_EXTRACTION,
            pitch_trajectory=replacement_trajectory,
            replace_pitch_trajectory=True,
            cancel_check=cancel_on_commit,
        )

    assert checks["count"] == 2
    loaded = repository.get(track.id)
    assert loaded is not None
    assert loaded.note_sequence == baseline_notes
    assert repository.get_pitch_trajectory(track.id) == baseline_trajectory


def test_sqlite_failure_on_final_commit_restores_previous_state(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    service, repository = build_service(tmp_path)
    track = create_track(service)
    baseline_notes, baseline_trajectory = persist_manual_data(
        service,
        repository,
        track.id,
        validation_state=ValidationState.REVIEWED,
    )
    assert service.get_track(track.id).processing_status is ProcessingStatus.COMPLETED

    def fail_replace(*_args, **_kwargs):
        raise sqlite3.OperationalError("disco indisponível")

    monkeypatch.setattr(repository, "replace_note_sequence", fail_replace)
    with pytest.raises(ReferenceExtractionError):
        service.extract_notes(track.id)

    restored = service.get_track(track.id)
    assert restored.processing_status is ProcessingStatus.COMPLETED
    assert restored.note_sequence == baseline_notes
    assert service.get_pitch_trajectory(track.id) == baseline_trajectory
    assert service.get_job_progress(track.id) is None
    assert service._extraction_lock.acquire(blocking=False)
    service._extraction_lock.release()


def test_failed_restore_recovers_on_next_operation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    service, repository = build_service(tmp_path)
    track = create_track(service)
    persist_manual_data(
        service,
        repository,
        track.id,
        validation_state=ValidationState.REVIEWED,
    )

    original_update_status = repository.update_processing_status
    calls = {"count": 0}

    def flaky_update_status(track_id, status, updated_at):
        calls["count"] += 1
        if status is ProcessingStatus.COMPLETED and calls["count"] >= 2:
            raise sqlite3.OperationalError("falha temporária")
        return original_update_status(track_id, status, updated_at)

    def fail_replace(*_args, **_kwargs):
        raise sqlite3.OperationalError("disco indisponível")

    monkeypatch.setattr(repository, "update_processing_status", flaky_update_status)
    monkeypatch.setattr(repository, "replace_note_sequence", fail_replace)
    with pytest.raises(ReferenceExtractionError):
        service.extract_notes(track.id)

    persisted = repository.get(track.id)
    assert persisted is not None
    assert persisted.processing_status is ProcessingStatus.PROCESSING

    monkeypatch.setattr(repository, "update_processing_status", original_update_status)
    recovered = service.get_track(track.id)
    assert recovered.processing_status is ProcessingStatus.COMPLETED
    assert service.get_job_progress(track.id) is None


def test_recovery_after_restart_classifies_orphans_and_is_idempotent(
    tmp_path: Path,
) -> None:
    service, repository = build_service(tmp_path, "restart")

    no_notes = create_track(service, "Sem notas")
    needs_review = create_track(service, "Revisão")
    service.replace_note_sequence(needs_review.id, manual_sequence())
    assert repository.update_processing_status(
        needs_review.id, ProcessingStatus.PROCESSING, datetime.now(UTC)
    )

    reviewed = create_track(service, "Revisada")
    persist_manual_data(
        service,
        repository,
        reviewed.id,
        validation_state=ValidationState.REVIEWED,
    )
    assert repository.update_processing_status(
        reviewed.id, ProcessingStatus.PROCESSING, datetime.now(UTC)
    )

    cancelling = create_track(service, "Cancelando")
    service.replace_note_sequence(cancelling.id, manual_sequence())
    assert repository.update_processing_status(
        cancelling.id, ProcessingStatus.CANCELLING, datetime.now(UTC)
    )

    healthy = create_track(service, "Concluída")
    assert repository.update_processing_status(
        healthy.id, ProcessingStatus.COMPLETED, datetime.now(UTC)
    )
    for track_id in (no_notes.id,):
        assert repository.update_processing_status(
            track_id, ProcessingStatus.PROCESSING, datetime.now(UTC)
        )

    restarted, _restarted_repository = build_service(tmp_path, "restart")
    recovered = restarted.recover_interrupted_processes()
    assert set(recovered) == {
        no_notes.id,
        needs_review.id,
        reviewed.id,
        cancelling.id,
    }
    assert restarted.get_track(no_notes.id).processing_status is ProcessingStatus.FAILED
    assert restarted.get_track(needs_review.id).processing_status is ProcessingStatus.NEEDS_REVIEW
    assert restarted.get_track(reviewed.id).processing_status is ProcessingStatus.COMPLETED
    assert restarted.get_track(cancelling.id).processing_status is ProcessingStatus.CANCELLED
    assert restarted.get_track(healthy.id).processing_status is ProcessingStatus.COMPLETED
    assert restarted.recover_interrupted_processes() == []


def test_lazy_recovery_runs_before_first_status_read(tmp_path: Path) -> None:
    service, repository = build_service(tmp_path, "lazy")
    track = create_track(service)
    assert repository.update_processing_status(
        track.id, ProcessingStatus.PROCESSING, datetime.now(UTC)
    )

    restarted, _restarted_repository = build_service(tmp_path, "lazy")
    recovered_track, progress = restarted.get_status_snapshot(track.id)

    assert recovered_track.processing_status is ProcessingStatus.FAILED
    assert progress is None


# ---------------------------------------------------------------------------
# Guarda de mutações durante job ativo
# ---------------------------------------------------------------------------


def test_mutation_guard_rejects_changes_on_active_reference_only(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    service, _repository = build_service(tmp_path)
    track = create_track(service, "Em análise")
    other = create_track(service, "Outra")

    entered, release, _state = install_progress_blocker(monkeypatch, target="yin")
    thread, outcome = start_worker(lambda: service.extract_notes(track.id))
    try:
        assert entered.wait(timeout=10)

        blocked_calls: list[Callable[[], object]] = [
            lambda: service.import_midi_notes(track.id, b""),
            lambda: service.update_note(track.id, "missing", {}),
            lambda: service.delete_note(track.id, "missing"),
            lambda: service.review_notes(track.id),
            lambda: service.replace_note_sequence(track.id, manual_sequence()),
            lambda: service.update_metadata(track.id, {"title": "Nova"}),
            lambda: service.update_manual_processing_status(
                track.id, ProcessingStatus.NEEDS_REVIEW
            ),
            lambda: service.delete_track(track.id),
            lambda: service.extract_notes(track.id),
            lambda: service.extract_pitch_trajectory(track.id),
        ]
        for call in blocked_calls:
            with pytest.raises(ReferenceExtractionError) as excinfo:
                call()
            assert excinfo.value.code == "reference_extraction_busy"

        updated_other = service.update_metadata(other.id, {"title": "Outra atualizada"})
        assert updated_other.title == "Outra atualizada"
        service.delete_track(other.id)
        with pytest.raises(ReferenceNotFound):
            service.get_track(other.id)
    finally:
        join_worker(thread, release)

    assert "error" not in outcome
    assert service.get_track(track.id).processing_status is ProcessingStatus.NEEDS_REVIEW
    assert service.update_metadata(track.id, {"title": "Depois"}).title == "Depois"


def test_http_mutations_are_blocked_during_active_analysis(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    created = create_http_reference(client)
    track_id = str(created["id"])
    base = f"{ENDPOINT}/{track_id}"
    service: ReferenceLibraryService = client.app.state.reference_service  # type: ignore[attr-defined]

    entered, release, _state = install_progress_blocker(monkeypatch, target="yin")
    thread, outcome = start_worker(lambda: service.extract_notes(track_id))
    try:
        assert entered.wait(timeout=10)

        requests = [
            client.patch(base, json={"title": "Outro título"}),
            client.put(f"{base}/status", json={"status": "completed"}),
            client.post(f"{base}/notes/midi", files={"midi": ("vazio.mid", b"", "audio/midi")}),
            client.patch(f"{base}/notes/missing", json={"midi": 60}),
            client.delete(f"{base}/notes/missing"),
            client.post(f"{base}/notes/review"),
            client.delete(base),
        ]
        for response in requests:
            assert response.status_code == 409
            assert response.json()["error"]["code"] == "reference_extraction_busy"

        assert client.get(base).status_code == 200
        assert client.get(f"{base}/status").json()["processing_status"] == "processing"
    finally:
        join_worker(thread, release)

    assert "error" not in outcome
    status = client.get(f"{base}/status")
    assert status.status_code == 200
    assert status.json()["processing_status"] == "needs_review"
    assert client.patch(base, json={"title": "Depois"}).status_code == 200


# ---------------------------------------------------------------------------
# HTTP: status, cancelamento, duplicidade e isolamento
# ---------------------------------------------------------------------------


def test_http_status_and_manual_update_contract(client: TestClient) -> None:
    created = create_http_reference(client)
    track_id = created["id"]
    assert isinstance(track_id, str)

    status = client.get(f"{ENDPOINT}/{track_id}/status")
    assert status.status_code == 200
    assert status.json()["processing_status"] == "pending"
    assert status.json()["progress"] is None
    assert status.json()["data_source"] == "manual"

    for forbidden in ("processing", "cancelling", "cancelled"):
        rejected = client.put(f"{ENDPOINT}/{track_id}/status", json={"status": forbidden})
        assert rejected.status_code == 400
        assert rejected.json()["error"]["code"] == "invalid_reference"

    away = client.post(f"{ENDPOINT}/{track_id}/cancel")
    assert away.status_code == 200
    assert away.json()["processing_status"] == "pending"
    assert away.json()["progress"] is None

    missing = client.post(f"{ENDPOINT}/missing/cancel")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "reference_not_found"


def test_http_progress_cancel_busy_and_duplicate_requests(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    created = create_http_reference(client)
    track_id = str(created["id"])
    base = f"{ENDPOINT}/{track_id}"
    service: ReferenceLibraryService = client.app.state.reference_service  # type: ignore[attr-defined]

    entered, release, _state = install_progress_blocker(monkeypatch, target="yin")
    thread, outcome = start_worker(lambda: service.extract_notes(track_id))
    try:
        assert entered.wait(timeout=10)

        snapshot = client.get(f"{base}/status")
        assert snapshot.status_code == 200
        body = snapshot.json()
        assert body["processing_status"] == "processing"
        progress = body["progress"]
        assert progress["stage"] == "yin"
        assert progress["total_frames"] > 0
        assert progress["completed_frames"] == 0
        assert progress["cancel_requested"] is False

        manual = client.put(f"{base}/status", json={"status": "needs_review"})
        assert manual.status_code == 409
        assert manual.json()["error"]["code"] == "reference_extraction_busy"

        duplicate = client.post(f"{base}/notes/extract")
        assert duplicate.status_code == 409
        assert duplicate.json()["error"]["code"] == "reference_extraction_busy"

        first_cancel = client.post(f"{base}/cancel")
        assert first_cancel.status_code == 200
        assert first_cancel.json()["processing_status"] == "cancelling"
        assert first_cancel.json()["progress"]["cancel_requested"] is True

        second_cancel = client.post(f"{base}/cancel")
        assert second_cancel.status_code == 200
        assert second_cancel.json()["processing_status"] == "cancelling"
        assert second_cancel.json()["progress"]["cancel_requested"] is True
    finally:
        join_worker(thread, release)

    assert isinstance(outcome.get("error"), ReferenceExtractionCancelled)
    final = client.get(f"{base}/status")
    assert final.status_code == 200
    assert final.json()["processing_status"] == "cancelled"
    assert final.json()["progress"] is None
    assert client.get(f"{base}/notes").status_code == 404
    trajectory = client.get(f"{base}/pitch-trajectory")
    assert trajectory.status_code == 200
    assert trajectory.json() is None


def test_http_cancelled_extraction_maps_to_conflict(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    created = create_http_reference(client)
    track_id = str(created["id"])
    module = reference_library_module
    original = module.analyze_pitch

    def cancel_immediately(signal, sample_rate_hz, **kwargs):
        if kwargs.get("progress") is not None:
            kwargs["progress"]("yin", 0, 10)
        raise ReferenceExtractionCancelled()

    monkeypatch.setattr(module, "analyze_pitch", cancel_immediately)
    try:
        response = client.post(f"{ENDPOINT}/{track_id}/notes/extract")
    finally:
        monkeypatch.setattr(module, "analyze_pitch", original)

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "reference_extraction_cancelled"
    status = client.get(f"{ENDPOINT}/{track_id}/status")
    assert status.status_code == 200
    assert status.json()["processing_status"] == "cancelled"
    assert status.json()["progress"] is None


def test_http_corrupt_audio_failure_is_persisted(client: TestClient) -> None:
    created = create_http_reference(client)
    track_id = str(created["id"])
    service: ReferenceLibraryService = client.app.state.reference_service  # type: ignore[attr-defined]
    path, _track = service.get_audio_path(track_id)
    path.write_bytes(b"corrompido")

    response = client.post(f"{ENDPOINT}/{track_id}/notes/extract")
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "reference_extraction_failed"

    status = client.get(f"{ENDPOINT}/{track_id}/status")
    assert status.status_code == 200
    assert status.json()["processing_status"] == "failed"
    assert status.json()["progress"] is None
    assert client.get(f"{ENDPOINT}/{track_id}/notes").status_code == 404


def test_http_cancel_other_reference_does_not_interrupt_active_job(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = create_http_reference(client, title="Primeira")
    second = create_http_reference(client, title="Segunda")
    first_id = str(first["id"])
    second_id = str(second["id"])
    service: ReferenceLibraryService = client.app.state.reference_service  # type: ignore[attr-defined]

    entered, release, _state = install_progress_blocker(monkeypatch, target="yin")
    thread, outcome = start_worker(lambda: service.extract_notes(first_id))
    try:
        assert entered.wait(timeout=10)
        response = client.post(f"{ENDPOINT}/{second_id}/cancel")
        assert response.status_code == 200
        assert response.json()["processing_status"] == "pending"

        first_status = client.get(f"{ENDPOINT}/{first_id}/status")
        assert first_status.status_code == 200
        assert first_status.json()["processing_status"] == "processing"
        assert first_status.json()["progress"]["cancel_requested"] is False

        cancelled = client.post(f"{ENDPOINT}/{first_id}/cancel")
        assert cancelled.status_code == 200
        assert cancelled.json()["processing_status"] == "cancelling"
    finally:
        join_worker(thread, release)

    assert isinstance(outcome.get("error"), ReferenceExtractionCancelled)
    assert client.get(f"{ENDPOINT}/{second_id}/status").json()["processing_status"] == "pending"
    assert client.get(f"{ENDPOINT}/{first_id}/status").json()["processing_status"] == "cancelled"
