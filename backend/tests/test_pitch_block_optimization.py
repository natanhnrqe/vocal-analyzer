"""Regressões do Marco 2.16: processamento em blocos do YIN/observações.

O bloco limita apenas o pico de memória; cada frame do pYIN é independente nos
estágios YIN, interpolação parabólica e observações. Os testes comparam bit a
bit com ``librosa.pyin`` em fronteiras de bloco, cobrem estruturas derivadas e
verificam que o Viterbi/in-place e interrupções não introduzem estado
compartilhado.
"""

from __future__ import annotations

import tracemalloc

import librosa
import numpy as np
import pytest
from librosa import sequence as librosa_sequence

from app.audio_engine import pyin as pyin_module
from app.audio_engine.pitch import PitchConfig, analyze_pitch
from app.audio_engine.pyin import (
    _transition_plan,
    _viterbi_states,
    _ViterbiBlockDecoder,
    pyin,
)
from app.audio_engine.segmentation import SegmentationConfig
from evaluation.extraction_benchmark import baseline_analyze, compare_analytical

SAMPLE_RATE = 22050


def _sine(frequency_hz: float, *, seconds: float = 0.5, sr: int = SAMPLE_RATE) -> np.ndarray:
    times = np.arange(int(seconds * sr)) / sr
    return 0.35 * np.sin(2 * np.pi * frequency_hz * times)


def _vibrato_with_gaps_and_glide() -> np.ndarray:
    sr = SAMPLE_RATE
    times = np.arange(int(1.1 * sr)) / sr
    frequency = 210.0 + 35.0 * np.sin(2 * np.pi * 5.5 * times)
    frequency = np.where(times > 0.55, 330.0 + 80.0 * (times - 0.55), frequency)
    phase = 2 * np.pi * np.cumsum(frequency) / sr
    signal = 0.28 * np.sin(phase) + 0.08 * np.sin(2 * phase)
    signal[int(0.35 * sr) : int(0.45 * sr)] = 0.0
    return signal


@pytest.mark.parametrize("block_frames", [1, 3, 17, 128, 256, 257, 10_000])
def test_block_sizes_match_librosa_bit_for_bit(block_frames: int) -> None:
    signal = _sine(220.0, seconds=0.45)
    kwargs = {
        "fmin": 65.0,
        "fmax": 1000.0,
        "sr": SAMPLE_RATE,
        "frame_length": 2048,
        "hop_length": 256,
        "resolution": 0.1,
        "center": True,
        "fill_na": np.nan,
    }
    reference = pyin(signal, **kwargs, block_frames=10_000)
    candidate = pyin(signal, **kwargs, block_frames=block_frames)
    for left, right in zip(reference, candidate, strict=True):
        assert np.array_equal(left, right, equal_nan=True)


@pytest.mark.parametrize("block_frames", [1, 2, 13, 10_000])
@pytest.mark.parametrize("fill_na", [np.nan, None])
def test_block_processing_matches_librosa_on_noisy_low_confidence(
    block_frames: int, fill_na: float | None
) -> None:
    rng = np.random.default_rng(1616)
    times = np.arange(int(0.6 * SAMPLE_RATE)) / SAMPLE_RATE
    signal = 0.015 * rng.standard_normal(times.size) + 0.06 * np.sin(2 * np.pi * 185.0 * times)
    kwargs = {
        "fmin": 65.0,
        "fmax": 1000.0,
        "sr": SAMPLE_RATE,
        "frame_length": 2048,
        "hop_length": 256,
        "resolution": 0.1,
        "center": True,
        "fill_na": fill_na,
    }
    reference = librosa.pyin(signal, **kwargs)
    candidate = pyin(signal, block_frames=block_frames, **kwargs)
    for left, right in zip(reference, candidate, strict=True):
        assert np.array_equal(left, right, equal_nan=True)


@pytest.mark.parametrize("center", [True, False])
@pytest.mark.parametrize("fill_na", [np.nan, None])
def test_block_processing_handles_boundaries_center_and_fill_na(
    center: bool, fill_na: float | None
) -> None:
    signal = _vibrato_with_gaps_and_glide()
    reference = pyin(
        signal,
        fmin=65.0,
        fmax=1000.0,
        sr=SAMPLE_RATE,
        center=center,
        fill_na=fill_na,
        block_frames=10_000,
    )
    blocked = pyin(
        signal,
        fmin=65.0,
        fmax=1000.0,
        sr=SAMPLE_RATE,
        center=center,
        fill_na=fill_na,
        block_frames=13,
    )
    assert blocked[0].shape == reference[0].shape
    assert np.array_equal(blocked[0], reference[0], equal_nan=True)
    assert np.array_equal(blocked[1], reference[1])
    assert np.array_equal(blocked[2], reference[2])
    # O bloco de 13 frames fixa fronteiras em índices 12/13, 25/26, ...
    for boundary in (0, 12, 13, 25, 26, len(blocked[0]) - 1):
        if boundary < len(blocked[0]):
            left = blocked[0][boundary]
            right = reference[0][boundary]
            assert (np.isnan(left) and np.isnan(right)) or left == right
            assert blocked[1][boundary] == reference[1][boundary]
            assert blocked[2][boundary] == reference[2][boundary]


@pytest.mark.parametrize(
    ("sample_rate", "fmin", "fmax", "frame_length", "hop_length", "resolution", "center"),
    [
        (22050, 65.0, 1000.0, 2048, 256, 0.1, True),
        (22050, 65.0, 1200.0, 2048, 128, 0.2, True),
        (16000, 80.0, 900.0, 2048, 256, 0.1, False),
        (8000, 80.0, 900.0, 1024, 128, 0.25, False),
    ],
)
def test_block_processing_matches_librosa_across_configurations(
    sample_rate: int,
    fmin: float,
    fmax: float,
    frame_length: int,
    hop_length: int,
    resolution: float,
    center: bool,
) -> None:
    signal = _sine(237.0, seconds=0.8, sr=sample_rate)
    kwargs = {
        "fmin": fmin,
        "fmax": fmax,
        "sr": sample_rate,
        "frame_length": frame_length,
        "hop_length": hop_length,
        "resolution": resolution,
        "center": center,
        "fill_na": np.nan,
    }
    reference = pyin(signal, **kwargs, block_frames=10_000)
    candidate = pyin(signal, **kwargs, block_frames=11)
    for left, right in zip(reference, candidate, strict=True):
        assert np.array_equal(left, right, equal_nan=True)


def test_block_processing_long_reference_derived_structures_match_baseline() -> None:
    signal = _vibrato_with_gaps_and_glide()
    signal = np.tile(signal, 4)
    config = PitchConfig(hop_length=256, resolution_semitones=0.1)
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
    difference = compare_analytical(
        baseline_frames,
        baseline_notes,
        result.pitch_frames,
        result.notes,
    )
    assert difference["frequency_exact_mismatches"] == 0
    assert difference["voiced_mismatches"] == 0
    assert difference["max_absolute_confidence_difference"] == 0.0
    assert difference["notes_exact"] == len(baseline_notes)
    assert difference["note_midi_mismatches"] == 0
    assert difference["max_note_boundary_difference_seconds"] == 0.0


def test_stage_memory_diagnostics_do_not_change_result() -> None:
    signal = _sine(220.0, seconds=0.35)
    reference = pyin(
        signal,
        fmin=65.0,
        fmax=1000.0,
        sr=SAMPLE_RATE,
        block_frames=5,
    )
    timings: dict[str, float] = {}
    memory: dict[str, dict[str, int]] = {}
    was_tracing = tracemalloc.is_tracing()
    if not was_tracing:
        tracemalloc.start()
    try:
        candidate = pyin(
            signal,
            fmin=65.0,
            fmax=1000.0,
            sr=SAMPLE_RATE,
            stage_timings=timings,
            stage_memory=memory,
            block_frames=5,
        )
    finally:
        if not was_tracing:
            tracemalloc.stop()
    for left, right in zip(reference, candidate, strict=True):
        assert np.array_equal(left, right, equal_nan=True)
    assert set(memory) == set(timings)
    expected_blocks = (len(candidate[0]) + 4) // 5
    assert memory["yin"]["calls"] == expected_blocks
    assert memory["observations"]["calls"] == expected_blocks
    for stage in memory.values():
        assert set(stage) == {
            "calls",
            "before_bytes",
            "after_bytes",
            "peak_bytes",
            "increment_peak_bytes",
        }
        assert stage["calls"] >= 1
        assert stage["increment_peak_bytes"] >= 0


@pytest.mark.parametrize("chunk_frames", [1, 2, 5, 10_000])
def test_streaming_viterbi_preserves_ties_across_block_boundaries(chunk_frames: int) -> None:
    rng = np.random.default_rng(1616)
    n_bins, transition_width, steps = 6, 3, 17
    n_states = 2 * n_bins
    transition = np.kron(
        librosa_sequence.transition_loop(2, 0.99),
        librosa_sequence.transition_local(n_bins, transition_width, window="triangle", wrap=False),
    )
    p_init = np.ones(n_states) / n_states
    plan = _transition_plan(n_bins, transition_width, 0.01)
    # Probabilidades repetidas criam empates reais em vários estados.
    prob = rng.integers(1, 5, size=(n_states, steps)).astype(np.float64)
    prob /= prob.sum(axis=0, keepdims=True)
    reference = librosa_sequence.viterbi(prob, transition, p_init=p_init)
    epsilon = float(librosa.util.tiny(prob))
    log_prob = np.log(prob + epsilon)
    decoder = _ViterbiBlockDecoder(n_states, steps, plan, p_init, epsilon)
    for start in range(0, steps, chunk_frames):
        decoder.consume(log_prob.T[start : start + chunk_frames])
    assert np.array_equal(decoder.finish(), reference)


def test_viterbi_default_preserves_input_and_inplace_matches() -> None:
    rng = np.random.default_rng(1616)
    n_bins, transition_width, steps = 7, 3, 23
    n_states = 2 * n_bins
    prob = rng.integers(1, 5, size=(n_states, steps)).astype(np.float64)
    prob /= prob.sum(axis=0, keepdims=True)
    original = prob.copy()
    plan = _transition_plan(n_bins, transition_width, 0.01)
    p_init = np.ones(n_states) / n_states
    reference = _viterbi_states(prob, plan, p_init)
    assert np.array_equal(prob, original)
    inplace = _viterbi_states(prob, plan, p_init, inplace=True)
    assert np.array_equal(inplace, reference)
    assert not np.array_equal(prob, original)


def test_block_stage_timings_and_invalid_block_size() -> None:
    signal = _sine(220.0, seconds=0.35)
    timings: dict[str, float] = {}
    reference = pyin(
        signal,
        fmin=65.0,
        fmax=1000.0,
        sr=SAMPLE_RATE,
        block_frames=10_000,
    )
    candidate = pyin(
        signal,
        fmin=65.0,
        fmax=1000.0,
        sr=SAMPLE_RATE,
        stage_timings=timings,
        block_frames=5,
    )
    for left, right in zip(reference, candidate, strict=True):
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
    with pytest.raises(ValueError, match="block_frames"):
        pyin(signal, fmin=65.0, fmax=1000.0, sr=SAMPLE_RATE, block_frames=0)


def test_interruption_during_a_block_leaves_later_results_intact(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    signal = _sine(220.0, seconds=0.45)
    kwargs = {
        "fmin": 65.0,
        "fmax": 1000.0,
        "sr": SAMPLE_RATE,
        "block_frames": 9,
    }
    baseline = pyin(signal, **kwargs)
    original = pyin_module._observation_probabilities
    calls = 0

    def interrupted(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise KeyboardInterrupt
        return original(*args, **kwargs)

    monkeypatch.setattr(pyin_module, "_observation_probabilities", interrupted)
    with pytest.raises(KeyboardInterrupt):
        pyin(signal, **kwargs)
    monkeypatch.setattr(pyin_module, "_observation_probabilities", original)
    recovered = pyin(signal, **kwargs)
    for left, right in zip(baseline, recovered, strict=True):
        assert np.array_equal(left, right, equal_nan=True)


def test_concurrent_block_analyses_do_not_share_output_arrays() -> None:
    from concurrent.futures import ThreadPoolExecutor

    signals = [_sine(frequency, seconds=0.4) for frequency in (130.0, 220.0, 440.0, 660.0)]
    with ThreadPoolExecutor(max_workers=len(signals)) as pool:
        results = list(
            pool.map(
                lambda pair: pyin(
                    pair[1],
                    fmin=65.0,
                    fmax=1000.0,
                    sr=SAMPLE_RATE,
                    block_frames=7,
                ),
                enumerate(signals),
            )
        )
    for index, result in enumerate(results):
        for other in results[index + 1 :]:
            assert not np.shares_memory(result[0], other[0])
            assert not np.shares_memory(result[1], other[1])
            assert not np.shares_memory(result[2], other[2])
        expected = pyin(
            signals[index],
            fmin=65.0,
            fmax=1000.0,
            sr=SAMPLE_RATE,
            block_frames=10_000,
        )
        for left, right in zip(result, expected, strict=True):
            assert np.array_equal(left, right, equal_nan=True)
