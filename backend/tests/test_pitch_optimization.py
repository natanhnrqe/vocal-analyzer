"""Regressões do Marco 2.15: pYIN vetorizado equivalente e seguro.

Os testes comparam bit a bit ``app.audio_engine.pyin.pyin`` com
``librosa.pyin`` (baseline do Marco 2.14) e garantem que frames, notas,
silêncio, baixa confiança, transições, vibrato, lacunas, análises simultâneas,
interrupção e persistência preservam os contratos existentes.
"""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO

import librosa
import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient
from librosa import sequence as librosa_sequence

from app.audio_engine import pyin as pyin_module
from app.audio_engine.pitch import PitchConfig, analyze_pitch
from app.audio_engine.pyin import _transition_plan, _viterbi_states, pyin
from app.audio_engine.segmentation import SegmentationConfig
from app.reference.errors import ReferenceExtractionError
from app.reference.models import ProcessingStatus
from app.services import reference_library
from evaluation.extraction_benchmark import (
    baseline_analyze,
    compare_analytical,
    make_synthetic_wav,
)

SAMPLE_RATE = 22050
ENDPOINT = "/references"


def _sine(
    frequency_hz: float,
    *,
    seconds: float = 0.7,
    sample_rate: int = SAMPLE_RATE,
    amplitude: float = 0.4,
    phase: float = 0.0,
) -> np.ndarray:
    times = np.arange(int(seconds * sample_rate)) / sample_rate
    return amplitude * np.sin(2 * np.pi * frequency_hz * times + phase)


def _signal(name: str) -> tuple[np.ndarray, int]:
    rng = np.random.default_rng(2025)
    if name == "low-65":
        return _sine(65.0, seconds=0.8), SAMPLE_RATE
    if name == "mid-220":
        return _sine(220.0), SAMPLE_RATE
    if name == "high-880":
        return _sine(880.0), SAMPLE_RATE
    if name == "soprano-1046-fmax1200":
        return _sine(1046.5), SAMPLE_RATE
    if name == "b5-octave-down-fmax1000":
        return _sine(987.77), SAMPLE_RATE
    if name == "silence":
        return np.zeros(int(0.5 * SAMPLE_RATE)), SAMPLE_RATE
    if name == "white-noise":
        return 0.2 * rng.standard_normal(int(0.6 * SAMPLE_RATE)), SAMPLE_RATE
    if name == "vibrato-harmonics":
        times = np.arange(int(0.9 * SAMPLE_RATE)) / SAMPLE_RATE
        frequency = 210.0 + 35.0 * np.sin(2 * np.pi * 5.5 * times)
        phase = 2 * np.pi * np.cumsum(frequency) / SAMPLE_RATE
        return 0.25 * np.sin(phase) + 0.1 * np.sin(2 * phase), SAMPLE_RATE
    if name == "gaps-and-transition":
        first = _sine(220.0, seconds=0.45)
        second = _sine(440.0, seconds=0.45)
        gap = np.zeros(int(0.2 * SAMPLE_RATE))
        return np.concatenate([first, gap, second]), SAMPLE_RATE
    if name == "noisy-voice":
        voice = _sine(330.0, seconds=0.8, amplitude=0.25)
        noise = 0.035 * rng.standard_normal(voice.size)
        return voice + noise, SAMPLE_RATE
    raise AssertionError(f"sinal desconhecido: {name}")


def _config_for_signal(name: str) -> PitchConfig:
    if name == "soprano-1046-fmax1200":
        return PitchConfig(fmax_hz=1200.0)
    return PitchConfig()


def _assert_pyin_equal(
    signal: np.ndarray,
    sample_rate: int,
    *,
    fmin: float,
    fmax: float,
    frame_length: int = 2048,
    hop_length: int | None = 256,
    resolution: float = 0.1,
    center: bool = True,
    fill_na: float | None = np.nan,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    reference = librosa.pyin(
        signal,
        fmin=fmin,
        fmax=fmax,
        sr=sample_rate,
        frame_length=frame_length,
        hop_length=hop_length,
        resolution=resolution,
        center=center,
        fill_na=fill_na,
    )
    optimized = pyin(
        signal,
        fmin=fmin,
        fmax=fmax,
        sr=sample_rate,
        frame_length=frame_length,
        hop_length=hop_length,
        resolution=resolution,
        center=center,
        fill_na=fill_na,
    )
    assert [array.shape for array in optimized] == [array.shape for array in reference]
    assert np.array_equal(optimized[0], reference[0], equal_nan=True)
    assert np.array_equal(optimized[1], reference[1])
    assert np.array_equal(optimized[2], reference[2])
    return optimized


@pytest.mark.parametrize(
    "name",
    [
        "low-65",
        "mid-220",
        "high-880",
        "soprano-1046-fmax1200",
        "b5-octave-down-fmax1000",
        "silence",
        "white-noise",
        "vibrato-harmonics",
        "gaps-and-transition",
        "noisy-voice",
    ],
)
def test_pyin_matches_librosa_bit_for_bit(name: str) -> None:
    signal, sample_rate = _signal(name)
    config = _config_for_signal(name)
    f0, voiced_flag, voiced_prob = _assert_pyin_equal(
        signal,
        sample_rate,
        fmin=config.fmin_hz,
        fmax=config.fmax_hz,
        frame_length=config.frame_length,
        hop_length=config.hop_length,
        resolution=config.resolution_semitones,
        center=config.center,
        fill_na=np.nan,
    )
    if name == "silence":
        assert not np.any(voiced_flag)
        assert np.all(f0[np.isnan(f0)])
        assert np.max(voiced_prob) <= 0.05
    if name == "white-noise":
        assert np.mean(voiced_flag) < 0.1
        assert np.min(voiced_prob) >= 0.0 and np.max(voiced_prob) <= 1.0
    if name == "noisy-voice":
        assert np.min(voiced_prob) < 0.5
    if name == "b5-octave-down-fmax1000":
        voiced = f0[voiced_flag]
        assert voiced.size > 0
        assert abs(float(np.median(voiced)) - 493.88) < 20.0


@pytest.mark.parametrize(
    ("sample_rate", "fmin", "fmax", "frame_length", "hop_length", "resolution", "center"),
    [
        (22050, 65.0, 1000.0, 2048, 128, 0.2, True),
        (22050, 65.0, 1000.0, 2048, 512, 0.5, True),
        (22050, 65.0, 1000.0, 2048, 256, 0.05, True),
        (16000, 80.0, 900.0, 2048, 256, 0.1, False),
        (8000, 80.0, 900.0, 1024, 128, 0.25, False),
        (22050, 65.0, 1200.0, 2048, 256, 0.1, True),
    ],
)
def test_pyin_matches_librosa_across_configurations(
    sample_rate: int,
    fmin: float,
    fmax: float,
    frame_length: int,
    hop_length: int,
    resolution: float,
    center: bool,
) -> None:
    signal = _sine(237.0, seconds=0.45, sample_rate=sample_rate)
    _assert_pyin_equal(
        signal,
        sample_rate,
        fmin=fmin,
        fmax=fmax,
        frame_length=frame_length,
        hop_length=hop_length,
        resolution=resolution,
        center=center,
    )


@pytest.mark.parametrize("seconds", [0.25, 4.0])
def test_pyin_matches_librosa_short_and_long_references(seconds: float) -> None:
    signal = _sine(220.0, seconds=seconds)
    _assert_pyin_equal(
        signal,
        SAMPLE_RATE,
        fmin=65.0,
        fmax=1000.0,
        frame_length=2048,
        hop_length=256,
        resolution=0.1,
        center=True,
    )


def test_pyin_fill_na_none_matches_librosa() -> None:
    signal = _sine(196.0, seconds=0.5)
    reference = librosa.pyin(
        signal,
        fmin=65.0,
        fmax=1000.0,
        sr=SAMPLE_RATE,
        fill_na=None,
    )
    optimized = pyin(
        signal,
        fmin=65.0,
        fmax=1000.0,
        sr=SAMPLE_RATE,
        fill_na=None,
    )
    for left, right in zip(optimized, reference, strict=True):
        assert np.array_equal(left, right, equal_nan=True)


def test_stage_timings_do_not_change_result() -> None:
    signal = _sine(220.0, seconds=0.5)
    reference = pyin(signal, fmin=65.0, fmax=1000.0, sr=SAMPLE_RATE)
    timings: dict[str, float] = {}
    optimized = pyin(
        signal,
        fmin=65.0,
        fmax=1000.0,
        sr=SAMPLE_RATE,
        stage_timings=timings,
    )
    for left, right in zip(optimized, reference, strict=True):
        assert np.array_equal(left, right, equal_nan=True)
    assert set(timings) == {
        "framing",
        "yin",
        "observations",
        "transition_plan",
        "viterbi",
        "output",
    }
    assert all(value >= 0.0 for value in timings.values())


@pytest.mark.parametrize("name", ["vibrato-harmonics", "gaps-and-transition", "white-noise"])
def test_analyze_pitch_frames_and_notes_match_baseline(name: str) -> None:
    signal, sample_rate = _signal(name)
    baseline_frames, baseline_notes = baseline_analyze(signal, sample_rate)
    result = analyze_pitch(signal, sample_rate)

    assert result.pitch_frames == baseline_frames
    assert result.notes == baseline_notes
    assert result.algorithm.name == "librosa.pyin"
    assert result.algorithm.version == librosa.__version__


def test_analyze_pitch_silence_and_stereo_match_baseline() -> None:
    silence = np.zeros(int(0.4 * SAMPLE_RATE))
    baseline_frames, baseline_notes = baseline_analyze(silence, SAMPLE_RATE)
    silent_result = analyze_pitch(silence, SAMPLE_RATE)
    assert silent_result.pitch_frames == baseline_frames
    assert silent_result.notes == baseline_notes
    assert any("Nenhum frame com pitch" in warning for warning in silent_result.warnings)

    mono = _sine(330.0, seconds=0.5)
    stereo = np.column_stack([mono, 0.5 * mono])
    baseline_frames, baseline_notes = baseline_analyze(stereo, SAMPLE_RATE)
    stereo_result = analyze_pitch(stereo, SAMPLE_RATE)
    assert stereo_result.pitch_frames == baseline_frames
    assert stereo_result.notes == baseline_notes
    assert stereo_result.audio.channels == 2


@pytest.mark.parametrize(
    ("frequency_hz", "config"),
    [
        (65.0, PitchConfig()),
        (880.0, PitchConfig()),
        (1046.5, PitchConfig(fmax_hz=1200.0)),
    ],
)
def test_analyze_pitch_low_and_high_frequencies_match_baseline(
    frequency_hz: float, config: PitchConfig
) -> None:
    signal = _sine(frequency_hz, seconds=0.45)
    baseline_frames, baseline_notes = baseline_analyze(signal, SAMPLE_RATE, config=config)
    result = analyze_pitch(signal, SAMPLE_RATE, config=config)
    assert result.pitch_frames == baseline_frames
    assert result.notes == baseline_notes
    voiced = [frame.frequency_hz for frame in result.pitch_frames if frame.voiced]
    assert voiced
    assert all(value is not None for value in voiced)
    assert abs(float(np.median(voiced)) - frequency_hz) < 15.0


def test_analyze_pitch_low_confidence_frames_match_baseline() -> None:
    signal, sample_rate = _signal("noisy-voice")
    baseline_frames, baseline_notes = baseline_analyze(signal, sample_rate)
    result = analyze_pitch(signal, sample_rate)
    assert result.pitch_frames == baseline_frames
    assert result.notes == baseline_notes
    confidences = [frame.confidence for frame in result.pitch_frames]
    assert min(confidences) < 0.5
    assert all(0.0 <= confidence <= 1.0 for confidence in confidences)


def test_custom_resolution_and_segmentation_match_baseline() -> None:
    signal = _sine(261.63, seconds=0.7)
    config = PitchConfig(resolution_semitones=0.25, hop_length=256)
    segmentation = SegmentationConfig(min_note_seconds=0.1)
    baseline_frames, baseline_notes = baseline_analyze(
        signal,
        SAMPLE_RATE,
        config=config,
        segmentation_config=segmentation,
    )
    result = analyze_pitch(
        signal,
        SAMPLE_RATE,
        config=config,
        segmentation_config=segmentation,
    )
    assert result.pitch_frames == baseline_frames
    assert result.notes == baseline_notes


@pytest.mark.parametrize(("n_bins", "transition_width"), [(6, 1), (7, 3), (5, 5)])
def test_banded_viterbi_ties_match_librosa_viterbi(n_bins: int, transition_width: int) -> None:
    rng = np.random.default_rng(n_bins * 100 + transition_width)
    n_states = 2 * n_bins
    transition = np.kron(
        librosa_sequence.transition_loop(2, 0.99),
        librosa_sequence.transition_local(n_bins, transition_width, window="triangle", wrap=False),
    )
    p_init = np.ones(n_states) / n_states
    plan = _transition_plan(n_bins, transition_width, 0.01)
    for steps in (1, 2, 17):
        # Probabilidades repetidas criam empates reais em vários estados.
        prob = rng.integers(1, 5, size=(n_states, steps)).astype(np.float64)
        prob /= prob.sum(axis=0, keepdims=True)
        reference = librosa_sequence.viterbi(prob, transition, p_init=p_init)
        optimized = _viterbi_states(prob, plan, p_init)
        assert np.array_equal(optimized, reference)


def test_transition_plan_is_cached_and_read_only() -> None:
    first = _transition_plan(10, 3, 0.01)
    second = _transition_plan(10, 3, 0.01)
    assert first is second
    with pytest.raises(ValueError):
        first.log_weights[0, 0, 0, 0] = 0.0


def test_analyze_pitch_concurrent_isolated_results() -> None:
    frequencies = (110.0, 220.0, 440.0, 880.0, 523.25, 330.0)
    configs = (
        PitchConfig(),
        PitchConfig(),
        PitchConfig(),
        PitchConfig(),
        PitchConfig(resolution_semitones=0.2),
        PitchConfig(fmax_hz=1200.0),
    )
    cases = [
        (frequency, _sine(frequency, seconds=0.5), config)
        for frequency, config in zip(frequencies, configs, strict=True)
    ]
    expected = [
        analyze_pitch(signal, SAMPLE_RATE, config=config) for _frequency, signal, config in cases
    ]
    barrier = threading.Barrier(len(cases))

    def run(index: int):
        _frequency, signal, config = cases[index]
        barrier.wait(timeout=30)
        return index, analyze_pitch(
            signal,
            SAMPLE_RATE,
            config=config,
            analysis_id=f"concurrent-{index}",
        )

    with ThreadPoolExecutor(max_workers=len(cases)) as pool:
        results = list(pool.map(run, range(len(cases))))

    for index, result in results:
        assert result.pitch_frames == expected[index].pitch_frames
        assert result.notes == expected[index].notes
        assert result.analysis_id == f"concurrent-{index}"


def test_interrupted_pyin_leaves_cache_and_later_results_intact(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signal = _sine(220.0, seconds=0.4)
    baseline = librosa.pyin(signal, fmin=65.0, fmax=1000.0, sr=SAMPLE_RATE)
    original_consume = pyin_module._ViterbiBlockDecoder.consume

    def interrupted(*_args, **_kwargs):
        raise KeyboardInterrupt

    monkeypatch.setattr(pyin_module._ViterbiBlockDecoder, "consume", interrupted)
    with pytest.raises(KeyboardInterrupt):
        pyin(signal, fmin=65.0, fmax=1000.0, sr=SAMPLE_RATE)

    monkeypatch.setattr(pyin_module._ViterbiBlockDecoder, "consume", original_consume)
    recovered = pyin(signal, fmin=65.0, fmax=1000.0, sr=SAMPLE_RATE)
    assert np.array_equal(recovered[0], baseline[0], equal_nan=True)
    assert np.array_equal(recovered[1], baseline[1])
    assert np.array_equal(recovered[2], baseline[2])


def test_compare_analytical_reports_exact_and_differences() -> None:
    signal = _sine(220.0, seconds=0.5)
    baseline_frames, baseline_notes = baseline_analyze(signal, SAMPLE_RATE)
    result = analyze_pitch(signal, SAMPLE_RATE)
    exact = compare_analytical(
        baseline_frames,
        baseline_notes,
        result.pitch_frames,
        result.notes,
    )
    assert exact["frame_count_equal"] is True
    assert exact["frequency_exact_mismatches"] == 0
    assert exact["max_absolute_frequency_difference_hz"] == 0.0
    assert exact["max_absolute_cents_difference"] == 0.0
    assert exact["max_absolute_confidence_difference"] == 0.0
    assert exact["voiced_mismatches"] == 0
    assert exact["note_count_equal"] is True
    assert exact["notes_exact"] == len(baseline_notes)
    assert exact["note_midi_mismatches"] == 0

    frame = result.pitch_frames[10]
    changed = (
        *result.pitch_frames[:10],
        type(frame)(
            time_seconds=frame.time_seconds,
            frequency_hz=(frame.frequency_hz or 220.0) + 1.0,
            confidence=frame.confidence,
            voiced=frame.voiced,
        ),
        *result.pitch_frames[11:],
    )
    diff = compare_analytical(
        baseline_frames,
        baseline_notes,
        changed,
        result.notes,
    )
    assert diff["frequency_exact_mismatches"] == 1
    assert diff["max_absolute_frequency_difference_hz"] > 0.0
    assert diff["max_absolute_cents_difference"] > 0.0


def _wav_bytes(*, seconds: float = 0.8, frequency_hz: float = 440.0) -> bytes:
    times = np.arange(int(8000 * seconds)) / 8000
    mono = 0.4 * np.sin(2 * np.pi * frequency_hz * times)
    buffer = BytesIO()
    sf.write(buffer, mono, 8000, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def _create_track(client: TestClient) -> str:
    response = client.post(
        ENDPOINT,
        data={"title": "Benchmark de pitch"},
        files={"audio": ("musica.wav", _wav_bytes(), "audio/wav")},
    )
    assert response.status_code == 201
    return response.json()["id"]


def test_extraction_lock_returns_busy_and_recovers_after_release(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    first_id = _create_track(client)
    second_id = _create_track(client)
    service = client.app.state.reference_service
    original_analyze = reference_library.analyze_pitch
    started = threading.Event()
    release = threading.Event()
    calls = 0

    def gated_analyze(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            started.set()
            if not release.wait(timeout=30):
                raise RuntimeError("tempo esgotado aguardando liberação")
        return original_analyze(*args, **kwargs)

    monkeypatch.setattr(reference_library, "analyze_pitch", gated_analyze)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(service.extract_notes, first_id)
        try:
            assert started.wait(timeout=30)
            busy = client.post(f"{ENDPOINT}/{second_id}/notes/extract")
            assert busy.status_code == 409
            assert busy.json()["error"]["code"] == "reference_extraction_busy"
            assert service.get_track(second_id).processing_status == ProcessingStatus.PENDING
        finally:
            release.set()
        first_track = future.result(timeout=30)

    assert first_track.processing_status == ProcessingStatus.NEEDS_REVIEW
    retry = client.post(f"{ENDPOINT}/{second_id}/notes/extract")
    assert retry.status_code == 200
    assert retry.json()["note_sequence"]["notes"]


def test_interrupted_extraction_restores_status_releases_lock_and_preserves_data(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    track_id = _create_track(client)
    service = client.app.state.reference_service
    initial = service.extract_notes(track_id)
    initial_notes = initial.note_sequence
    initial_trajectory = service.get_pitch_trajectory(track_id)
    assert initial_notes is not None
    assert initial_trajectory is not None

    def interrupted(*_args, **_kwargs):
        raise KeyboardInterrupt

    monkeypatch.setattr(reference_library, "analyze_pitch", interrupted)
    with pytest.raises(KeyboardInterrupt):
        service.extract_notes(track_id)

    restored = service.get_track(track_id)
    assert restored.processing_status == ProcessingStatus.NEEDS_REVIEW
    assert restored.note_sequence == initial_notes
    assert service.get_pitch_trajectory(track_id) == initial_trajectory
    assert service._extraction_lock.acquire(blocking=False)
    service._extraction_lock.release()

    monkeypatch.undo()
    recovered = service.extract_notes(track_id)
    assert recovered.processing_status == ProcessingStatus.NEEDS_REVIEW
    assert recovered.note_sequence is not None
    assert recovered.note_sequence.notes
    assert service.get_pitch_trajectory(track_id) is not None


def test_failed_extraction_releases_lock_and_restores_previous_state(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    track_id = _create_track(client)
    service = client.app.state.reference_service
    initial = service.extract_notes(track_id)
    initial_notes = initial.note_sequence
    initial_trajectory = service.get_pitch_trajectory(track_id)

    def broken(*_args, **_kwargs):
        raise RuntimeError("falha simulada")

    monkeypatch.setattr(reference_library, "analyze_pitch", broken)
    with pytest.raises(ReferenceExtractionError):
        service.extract_notes(track_id)

    restored = service.get_track(track_id)
    assert restored.processing_status == ProcessingStatus.NEEDS_REVIEW
    assert restored.note_sequence == initial_notes
    assert service.get_pitch_trajectory(track_id) == initial_trajectory
    assert service._extraction_lock.acquire(blocking=False)
    service._extraction_lock.release()


def test_benchmark_synthetic_wav_is_deterministic() -> None:
    first = make_synthetic_wav(1)
    second = make_synthetic_wav(1)
    assert first == second
    assert len(first) > 40_000
