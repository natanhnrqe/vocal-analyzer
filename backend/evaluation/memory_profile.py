"""Perfil reproduzível de memória por estágio do pYIN (Marco 2.16).

Uso a partir de ``backend/``::

    uv run python -m evaluation.memory_profile --case short-10s --impl production
    uv run python -m evaluation.memory_profile --case creep-242s --impl baseline

Cada execução mede, em um processo próprio, os mesmos cenários do benchmark
(sintéticos de 10/60/180 s e o Creep local quando presente). ``tracemalloc``
acompanha as alocações Python/NumPy de cada estágio (sem contar o áudio já
carregado) e ``WorkingSetSize``/``PeakWorkingSetSize`` do processo registra o
pico global. O perfil é apenas diagnóstico: não altera parâmetros nem
resultados do pYIN.
"""

from __future__ import annotations

import argparse
import gc
import json
import platform
import time
import tracemalloc
from io import BytesIO
from pathlib import Path
from typing import Any

import librosa
import numpy as np
import scipy.stats
from librosa import sequence as librosa_sequence
from librosa import util as librosa_util
from librosa.core import pitch as librosa_pitch

from app.audio_engine.audio import load_audio
from app.audio_engine.pyin import pyin
from evaluation.extraction_benchmark import (
    CREEP_RELATIVE_PATH,
    SAMPLE_RATE_HZ,
    _peak_memory_bytes,
    make_synthetic_wav,
)


def _load_case(case: str, creep_path: Path) -> tuple[np.ndarray, int]:
    if case == "creep-242s":
        data = creep_path.read_bytes()
    else:
        seconds = int(case.rsplit("-", 1)[1].removesuffix("s"))
        data = make_synthetic_wav(seconds)
    loaded = load_audio(BytesIO(data), SAMPLE_RATE_HZ)
    samples = loaded.samples
    if samples.ndim == 2:
        samples = samples.mean(axis=1)
    return samples, loaded.sample_rate_hz


class _StageMemory:
    """Acumula amostras (before, after, peak, increment, seconds) por estágio."""

    def __init__(self) -> None:
        self.samples: dict[str, list[tuple[int, int, int, int, float]]] = {}

    def measure(self, name: str, function):
        before, _peak = tracemalloc.get_traced_memory()
        tracemalloc.reset_peak()
        start = time.perf_counter()
        result = function()
        elapsed = time.perf_counter() - start
        after, peak = tracemalloc.get_traced_memory()
        self.samples.setdefault(name, []).append(
            (before, after, peak, max(0, peak - before), elapsed)
        )
        return result

    def as_dict(self) -> dict[str, dict[str, int | float]]:
        result: dict[str, dict[str, int | float]] = {}
        for name, samples in self.samples.items():
            result[name] = {
                "calls": len(samples),
                "before_bytes": min(sample[0] for sample in samples),
                "after_bytes": max(sample[1] for sample in samples),
                "peak_bytes": max(sample[2] for sample in samples),
                "increment_peak_bytes": max(sample[3] for sample in samples),
                "seconds": sum(sample[4] for sample in samples),
            }
        return result


def _profile_baseline(mono: np.ndarray, sample_rate: int) -> dict[str, Any]:
    profile = _StageMemory()
    frame_length, hop_length = 2048, 256
    fmin, fmax, resolution = 65.0, 1000.0, 0.1
    padding = [(0, 0) for _ in mono.shape]
    padding[-1] = (frame_length // 2, frame_length // 2)

    def framing():
        padded = np.pad(mono, padding, mode="constant")
        return librosa_util.frame(padded, frame_length=frame_length, hop_length=hop_length)

    y_frames = profile.measure("framing", framing)
    min_period = int(np.floor(sample_rate / fmax))
    max_period = min(int(np.ceil(sample_rate / fmin)), frame_length - 1)

    def yin():
        yin_frames = librosa_pitch._cumulative_mean_normalized_difference(
            y_frames, min_period, max_period
        )
        shifts = librosa_pitch._parabolic_interpolation(yin_frames)
        return yin_frames, shifts

    yin_frames, parabolic_shifts = profile.measure("yin", yin)
    n_bins_per_semitone = int(np.ceil(1.0 / resolution))
    n_pitch_bins = int(np.floor(12 * n_bins_per_semitone * np.log2(fmax / fmin))) + 1

    def observations():
        thresholds = np.linspace(0, 1, 101)
        beta_probs = np.diff(scipy.stats.beta.cdf(thresholds, 2, 18))
        helper_fn = getattr(librosa_pitch, "__pyin_helper")

        def helper(a, b):
            return helper_fn(
                a,
                b,
                sample_rate,
                thresholds,
                2,
                beta_probs,
                0.01,
                min_period,
                fmin,
                n_pitch_bins,
                n_bins_per_semitone,
            )

        return np.vectorize(helper, signature="(f,t),(k,t)->(1,d,t),(j,t)")(
            yin_frames, parabolic_shifts
        )

    observation_probs, voiced_prob = profile.measure("observations", observations)

    def transition_plan():
        max_semitones_per_frame = round(35.92 * 12 * hop_length / sample_rate)
        transition_width = max_semitones_per_frame * n_bins_per_semitone + 1
        local = librosa_sequence.transition_local(
            n_pitch_bins, transition_width, window="triangle", wrap=False
        )
        t_switch = librosa_sequence.transition_loop(2, 0.99)
        transition = np.kron(t_switch, local)
        p_init = np.ones(2 * n_pitch_bins) / (2 * n_pitch_bins)
        return transition, p_init

    transition, p_init = profile.measure("transition_plan", transition_plan)
    states = profile.measure(
        "viterbi",
        lambda: librosa_sequence.viterbi(observation_probs, transition, p_init=p_init),
    )

    def output():
        freqs = fmin * 2 ** (np.arange(n_pitch_bins) / (12 * n_bins_per_semitone))
        f0 = freqs[states % n_pitch_bins]
        voiced_flag = states < n_pitch_bins
        return f0, voiced_flag

    profile.measure("output", output)
    return {
        "frames": int(yin_frames.shape[1]),
        "yin_shape": list(yin_frames.shape),
        "observation_shape": list(observation_probs.shape),
        "stages": profile.as_dict(),
        "voiced_prob_shape": list(voiced_prob.shape),
    }


def _profile_production(
    mono: np.ndarray, sample_rate: int, *, block_frames: int | None
) -> dict[str, Any]:
    memory: dict[str, dict[str, int]] = {}
    timings: dict[str, float] = {}
    start = time.perf_counter()
    f0, _voiced_flag, _voiced_prob = pyin(
        mono,
        fmin=65.0,
        fmax=1000.0,
        sr=sample_rate,
        frame_length=2048,
        hop_length=256,
        resolution=0.1,
        center=True,
        fill_na=np.nan,
        stage_timings=timings,
        stage_memory=memory,
        **_block_argument(block_frames),
    )
    elapsed = time.perf_counter() - start
    stages: dict[str, dict[str, int | float]] = {}
    for name, values in memory.items():
        stages[name] = {
            "calls": values["calls"],
            "before_bytes": values["before_bytes"],
            "after_bytes": values["after_bytes"],
            "peak_bytes": values["peak_bytes"],
            "increment_peak_bytes": values["increment_peak_bytes"],
            "seconds": timings.get(name, 0.0),
        }
    return {
        "frames": int(f0.shape[0]),
        "elapsed_s": elapsed,
        "stages": stages,
    }


def _block_argument(block_frames: int | None) -> dict[str, int]:
    if block_frames is None:
        return {}
    return {"block_frames": block_frames}


def run_profile(
    case: str,
    impl: str,
    *,
    creep_path: Path | None = None,
    block_frames: int | None = None,
) -> dict[str, Any]:
    resolved_creep = creep_path or CREEP_RELATIVE_PATH
    if case == "creep-242s":
        if not resolved_creep.is_file():
            raise FileNotFoundError(f"WAV local ausente: {resolved_creep}")
    elif case not in {"short-10s", "medium-60s", "long-180s"}:
        raise ValueError(f"Cenário desconhecido: {case}")

    mono, sample_rate = _load_case(case, resolved_creep)
    gc.collect()
    working_set_before = _peak_memory_bytes()
    tracemalloc.start()
    start = time.perf_counter()
    try:
        if impl == "baseline":
            result = _profile_baseline(mono, sample_rate)
        else:
            result = _profile_production(mono, sample_rate, block_frames=block_frames)
        elapsed = time.perf_counter() - start
    finally:
        tracemalloc.stop()
    working_set_after = _peak_memory_bytes()
    return {
        "case": case,
        "impl": impl,
        "block_frames": block_frames,
        "environment": {
            "python": platform.python_version(),
            "platform": platform.platform(),
            "librosa": librosa.__version__,
            "numpy": np.__version__,
        },
        "elapsed_s": result.get("elapsed_s", elapsed),
        "frames": result["frames"],
        "yin_shape": result.get("yin_shape"),
        "observation_shape": result.get("observation_shape"),
        "working_set_before_analysis_bytes": working_set_before["working_set_bytes"],
        "peak_before_analysis_bytes": working_set_before["peak_working_set_bytes"],
        "working_set_after_analysis_bytes": working_set_after["working_set_bytes"],
        "peak_working_set_bytes": working_set_after["peak_working_set_bytes"],
        "stages": result["stages"],
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--case",
        choices=("short-10s", "medium-60s", "long-180s", "creep-242s"),
        default="short-10s",
    )
    parser.add_argument("--impl", choices=("baseline", "production"), default="production")
    parser.add_argument("--block-frames", type=int)
    parser.add_argument("--creep-path", type=Path)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    result = run_profile(
        args.case,
        args.impl,
        creep_path=args.creep_path,
        block_frames=args.block_frames,
    )
    payload = json.dumps(result, indent=2, ensure_ascii=False)
    if args.out is not None:
        args.out.write_text(payload, encoding="utf-8")
        print(f"Perfil salvo em {args.out}", flush=True)
    else:
        print(payload, flush=True)


if __name__ == "__main__":
    main()
