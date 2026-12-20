"""Benchmark reproduzível da extração de F0 (pYIN original versus implementação vetorizada).

Uso a partir de ``backend/``::

    uv run python -m evaluation.extraction_benchmark --out "$env:TEMP/bench.json"

O script não usa serviços externos: gera WAVs sintéticos de 10 s, 60 s e 180 s
(22.050 Hz, senoide de 220 Hz) e, quando presente, inclui a referência local
``test/Radiohead - Creep (Vocals Only).wav`` sem versioná-la nem alterá-la.
A implementação de referência chama ``librosa.pyin`` diretamente com os mesmos
parâmetros de :class:`PitchConfig`; a implementação de produção chama
``analyze_pitch``. Tempos são medidos em segundos; memória é o pico de working
set do processo, obtido em um processo filho por cenário/implementação.
"""

from __future__ import annotations

import argparse
import json
import math
import platform
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from typing import Any

import librosa
import numpy as np
import soundfile as sf

from app.audio_engine.audio import load_audio, probe_audio
from app.audio_engine.contracts import NoteEvent, PitchFrame
from app.audio_engine.pitch import PitchConfig, _frame_times, analyze_pitch, estimate_pitch
from app.audio_engine.pyin import pyin
from app.audio_engine.segmentation import SegmentationConfig, segment_notes
from app.persistence.reference_repository import SqliteReferenceRepository
from app.reference.models import (
    DataSource,
    PitchSample,
    PitchTrajectory,
    ProcessingStatus,
    ReferenceAudio,
    ReferenceNote,
    ReferenceNoteSequence,
    ReferenceTrack,
)

SAMPLE_RATE_HZ = 22050
FREQUENCY_HZ = 220.0
CREEP_RELATIVE_PATH = Path("../test/Radiohead - Creep (Vocals Only).wav")


def make_synthetic_wav(
    seconds: int,
    *,
    sample_rate_hz: int = SAMPLE_RATE_HZ,
    frequency_hz: float = FREQUENCY_HZ,
) -> bytes:
    """Gera um WAV PCM_16 idêntico ao usado nas medições do Marco 2.14."""
    times = np.arange(int(seconds * sample_rate_hz)) / sample_rate_hz
    samples = (0.3 * np.sin(2 * np.pi * frequency_hz * times)).astype(np.float32)
    buffer = BytesIO()
    sf.write(buffer, samples, sample_rate_hz, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def baseline_analyze(
    samples: np.ndarray,
    sample_rate_hz: int,
    *,
    config: PitchConfig | None = None,
    segmentation_config: SegmentationConfig | None = None,
    timings: dict[str, float] | None = None,
) -> tuple[tuple[PitchFrame, ...], tuple[NoteEvent, ...]]:
    """Caminho fiel do Marco 2.14: ``librosa.pyin`` + frames + segmentação."""
    effective_config = config or PitchConfig()
    effective_segmentation = segmentation_config or SegmentationConfig()
    array = np.asarray(samples, dtype=np.float64)
    mono = array.mean(axis=1) if array.ndim == 2 else array
    start = time.perf_counter()
    f0, voiced_flag, voiced_prob = librosa.pyin(
        mono,
        fmin=effective_config.fmin_hz,
        fmax=effective_config.fmax_hz,
        sr=sample_rate_hz,
        frame_length=effective_config.frame_length,
        hop_length=effective_config.hop_length,
        resolution=effective_config.resolution_semitones,
        center=effective_config.center,
        fill_na=np.nan,
    )
    if timings is not None:
        timings["pyin"] = time.perf_counter() - start
    start = time.perf_counter()
    times = _frame_times(len(f0), sample_rate_hz, effective_config)
    frames: list[PitchFrame] = []
    for index, time_seconds in enumerate(times):
        frequency = float(f0[index])
        confidence = float(voiced_prob[index])
        if not math.isfinite(confidence):
            confidence = 0.0
        confidence = min(1.0, max(0.0, confidence))
        voiced = bool(voiced_flag[index]) and math.isfinite(frequency)
        frames.append(
            PitchFrame(
                time_seconds=float(time_seconds),
                frequency_hz=frequency if voiced else None,
                confidence=confidence,
                voiced=voiced,
            )
        )
    frame_tuple = tuple(frames)
    if timings is not None:
        timings["frames"] = time.perf_counter() - start
    start = time.perf_counter()
    notes = segment_notes(frame_tuple, effective_segmentation)
    if timings is not None:
        timings["segmentation"] = time.perf_counter() - start
    return frame_tuple, notes


def production_pyin_stages(
    samples: np.ndarray,
    sample_rate_hz: int,
    *,
    config: PitchConfig | None = None,
) -> dict[str, float]:
    """Tempos internos do pYIN vetorizado (uma chamada de ``pyin``)."""
    effective_config = config or PitchConfig()
    array = np.asarray(samples, dtype=np.float64)
    mono = array.mean(axis=1) if array.ndim == 2 else array
    timings: dict[str, float] = {}
    pyin(
        mono,
        fmin=effective_config.fmin_hz,
        fmax=effective_config.fmax_hz,
        sr=sample_rate_hz,
        frame_length=effective_config.frame_length,
        hop_length=effective_config.hop_length,
        resolution=effective_config.resolution_semitones,
        center=effective_config.center,
        fill_na=np.nan,
        stage_timings=timings,
    )
    return timings


def compare_analytical(
    reference_frames: tuple[PitchFrame, ...],
    reference_notes: tuple[NoteEvent, ...],
    candidate_frames: tuple[PitchFrame, ...],
    candidate_notes: tuple[NoteEvent, ...],
) -> dict[str, Any]:
    """Compara resultados analíticos preservando diferenças exatas."""
    frame_count_equal = len(reference_frames) == len(candidate_frames)
    voiced_reference = sum(frame.voiced for frame in reference_frames)
    voiced_candidate = sum(frame.voiced for frame in candidate_frames)
    voiced_mismatches = sum(
        left.voiced != right.voiced
        for left, right in zip(reference_frames, candidate_frames, strict=False)
    )
    frequencies_equal = 0
    max_frequency_delta = 0.0
    max_cents_delta = 0.0
    max_confidence_delta = 0.0
    for left, right in zip(reference_frames, candidate_frames, strict=False):
        if left.frequency_hz is None or right.frequency_hz is None:
            if left.frequency_hz is right.frequency_hz:
                frequencies_equal += 1
        else:
            delta = abs(left.frequency_hz - right.frequency_hz)
            if delta == 0.0:
                frequencies_equal += 1
            max_frequency_delta = max(max_frequency_delta, delta)
            cents = abs(1200.0 * math.log2(left.frequency_hz / right.frequency_hz))
            max_cents_delta = max(max_cents_delta, cents)
        max_confidence_delta = max(max_confidence_delta, abs(left.confidence - right.confidence))

    notes_exact = 0
    max_note_bound_delta = 0.0
    max_note_confidence_delta = 0.0
    for left, right in zip(reference_notes, candidate_notes, strict=False):
        if left == right:
            notes_exact += 1
        max_note_bound_delta = max(
            max_note_bound_delta,
            abs(left.start_seconds - right.start_seconds),
            abs(left.end_seconds - right.end_seconds),
        )
        max_note_confidence_delta = max(
            max_note_confidence_delta, abs(left.confidence - right.confidence)
        )
    midi_mismatches = sum(
        left.midi != right.midi
        for left, right in zip(reference_notes, candidate_notes, strict=False)
    )
    return {
        "frame_count_reference": len(reference_frames),
        "frame_count_candidate": len(candidate_frames),
        "frame_count_equal": frame_count_equal,
        "voiced_count_reference": voiced_reference,
        "voiced_count_candidate": voiced_candidate,
        "voiced_mismatches": voiced_mismatches,
        "frequency_exact_mismatches": sum(
            not (
                (left.frequency_hz is None and right.frequency_hz is None)
                or (
                    left.frequency_hz is not None
                    and right.frequency_hz is not None
                    and left.frequency_hz == right.frequency_hz
                )
            )
            for left, right in zip(reference_frames, candidate_frames, strict=False)
        ),
        "frequency_exact_matches": frequencies_equal,
        "max_absolute_frequency_difference_hz": max_frequency_delta,
        "max_absolute_cents_difference": max_cents_delta,
        "max_absolute_confidence_difference": max_confidence_delta,
        "note_count_reference": len(reference_notes),
        "note_count_candidate": len(candidate_notes),
        "note_count_equal": len(reference_notes) == len(candidate_notes),
        "notes_exact": notes_exact,
        "note_midi_mismatches": midi_mismatches,
        "max_note_boundary_difference_seconds": max_note_bound_delta,
        "max_note_confidence_difference": max_note_confidence_delta,
    }


def _timed(function, repeats: int) -> tuple[Any, list[float]]:
    times: list[float] = []
    result = None
    for _ in range(repeats):
        start = time.perf_counter()
        result = function()
        times.append(time.perf_counter() - start)
    return result, times


def _warmup_and_measure(function, repeats: int) -> tuple[Any, list[float]]:
    warmup = function()
    result, times = _timed(function, repeats)
    del warmup
    return result, times


def _probe_and_load_meta(data: bytes) -> dict[str, Any]:
    info = probe_audio(data)
    _, probe_times = _timed(lambda: probe_audio(data), 3)
    loaded, load_times = _timed(lambda: load_audio(BytesIO(data), SAMPLE_RATE_HZ), 3)
    return {
        "bytes": len(data),
        "duration_seconds": round(info.duration_seconds, 3),
        "format": info.format,
        "sample_rate_hz": info.sample_rate_hz,
        "channels": info.channels,
        "probe_s": probe_times,
        "probe_median_s": statistics.median(probe_times),
        "load_s": load_times,
        "load_median_s": statistics.median(load_times),
        "loaded_samples": int(loaded.samples.shape[0]),
        "loaded_channels": loaded.channels,
        "_loaded": loaded,
    }


def _make_track(track_id: str, size: int, duration: float) -> ReferenceTrack:
    moment = datetime(2026, 12, 1, tzinfo=UTC)
    return ReferenceTrack(
        id=track_id,
        title="Benchmark",
        audio=ReferenceAudio(
            original_name="benchmark.wav",
            format="WAV",
            size_bytes=size,
            duration_seconds=duration,
            sample_rate_hz=44100,
            channels=2,
            storage_key=f"{track_id}/audio.wav",
            checksum_sha256="a" * 64,
        ),
        created_at=moment,
        updated_at=moment,
    )


def _persist_measure(
    track_id: str,
    frames: tuple[PitchFrame, ...],
    notes: tuple[NoteEvent, ...],
    method: str,
    database_path: Path,
) -> tuple[float, float]:
    trajectory = PitchTrajectory(
        samples=tuple(
            PitchSample(
                time_seconds=frame.time_seconds,
                frequency_hz=frame.frequency_hz,
                confidence=frame.confidence,
            )
            for frame in frames
        ),
        extraction_method=method,
    )
    sequence = ReferenceNoteSequence(
        notes=tuple(
            ReferenceNote(
                midi_note=note.midi,
                start_seconds=note.start_seconds,
                end_seconds=note.end_seconds,
                confidence=note.confidence,
                source=DataSource.AUDIO_EXTRACTION,
            )
            for note in notes
        ),
        source=DataSource.AUDIO_EXTRACTION,
        extraction_method=method,
    )
    repository = SqliteReferenceRepository(database_path)
    repository.create(_make_track(track_id, 1000, frames[-1].time_seconds + 0.1))
    start = time.perf_counter()
    repository.replace_note_sequence(
        track_id,
        sequence,
        updated_at=datetime.now(UTC),
        processing_status=ProcessingStatus.NEEDS_REVIEW,
        data_source=DataSource.AUDIO_EXTRACTION,
        pitch_trajectory=trajectory,
        replace_pitch_trajectory=True,
    )
    write_seconds = time.perf_counter() - start
    start = time.perf_counter()
    loaded_trajectory = repository.get_pitch_trajectory(track_id)
    loaded_track = repository.get(track_id)
    read_seconds = time.perf_counter() - start
    if loaded_trajectory is None or loaded_track is None:
        raise RuntimeError("Persistência de benchmark não pôde ser lida de volta.")
    return write_seconds, read_seconds


def _peak_memory_bytes() -> dict[str, int | None]:
    """Working set atual/pico do processo, cross-platform quando disponível."""
    if sys.platform == "win32":
        import ctypes
        from ctypes import wintypes

        class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD),
                ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        psapi = ctypes.WinDLL("psapi", use_last_error=True)
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        psapi.GetProcessMemoryInfo.argtypes = [
            wintypes.HANDLE,
            ctypes.POINTER(PROCESS_MEMORY_COUNTERS),
            wintypes.DWORD,
        ]
        psapi.GetProcessMemoryInfo.restype = wintypes.BOOL
        counters = PROCESS_MEMORY_COUNTERS()
        counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
        if not psapi.GetProcessMemoryInfo(
            kernel32.GetCurrentProcess(), ctypes.byref(counters), counters.cb
        ):
            return {"working_set_bytes": None, "peak_working_set_bytes": None}
        return {
            "working_set_bytes": int(counters.WorkingSetSize),
            "peak_working_set_bytes": int(counters.PeakWorkingSetSize),
        }
    try:
        import resource

        usage = resource.getrusage(resource.RUSAGE_SELF)
        peak = int(usage.ru_maxrss) * (1024 if sys.platform != "darwin" else 1)
        return {"working_set_bytes": None, "peak_working_set_bytes": peak}
    except (ImportError, AttributeError):
        return {"working_set_bytes": None, "peak_working_set_bytes": None}


def _memory_worker(case: str, impl: str, creep_path: Path) -> dict[str, Any]:
    if case == "creep-242s":
        data = creep_path.read_bytes()
    else:
        seconds = int(case.rsplit("-", 1)[1].removesuffix("s"))
        data = make_synthetic_wav(seconds)
    loaded = load_audio(BytesIO(data), SAMPLE_RATE_HZ)
    before = _peak_memory_bytes()
    analysis_peak = before["working_set_bytes"]
    stop_sampling = threading.Event()

    def _sample_analysis_memory() -> None:
        nonlocal analysis_peak
        while not stop_sampling.wait(0.005):
            current = _peak_memory_bytes()["working_set_bytes"]
            if current is not None and (analysis_peak is None or current > analysis_peak):
                analysis_peak = current

    sampler = threading.Thread(target=_sample_analysis_memory, daemon=True)
    sampler.start()
    start = time.perf_counter()
    stage_timings: dict[str, float] = {}
    try:
        if impl == "baseline":
            frames, notes = baseline_analyze(
                loaded.samples, loaded.sample_rate_hz, timings=stage_timings
            )
        else:
            result = analyze_pitch(loaded.samples, loaded.sample_rate_hz)
            frames, notes = result.pitch_frames, result.notes
    finally:
        stop_sampling.set()
        sampler.join(timeout=10)
    elapsed = time.perf_counter() - start
    after = _peak_memory_bytes()
    return {
        "case": case,
        "impl": impl,
        "elapsed_s": elapsed,
        "frames": len(frames),
        "notes": len(notes),
        "working_set_before_bytes": before["working_set_bytes"],
        "peak_before_analysis_bytes": before["peak_working_set_bytes"],
        "analysis_peak_working_set_bytes": analysis_peak,
        "peak_working_set_bytes": after["peak_working_set_bytes"],
        "working_set_after_bytes": after["working_set_bytes"],
        "stage_timings_s": stage_timings,
    }


def _run_memory_worker(case: str, impl: str, creep_path: Path) -> dict[str, Any]:
    command = [
        sys.executable,
        "-m",
        "evaluation.extraction_benchmark",
        "--memory-worker",
        "--case",
        case,
        "--impl",
        impl,
        "--creep-path",
        str(creep_path),
    ]
    completed = subprocess.run(
        command,
        check=True,
        capture_output=True,
        text=True,
        timeout=900,
    )
    return json.loads(completed.stdout.strip().splitlines()[-1])


def _resolve_creep_path(path: Path | None) -> Path | None:
    candidate = path or CREEP_RELATIVE_PATH
    if not candidate.is_absolute():
        candidate = (Path.cwd() / candidate).resolve()
    return candidate if candidate.is_file() else None


def _benchmark_case(
    *,
    label: str,
    data: bytes,
    impls: tuple[str, ...],
    repeats: int,
    database_path: Path,
    run_memory: bool,
    creep_path: Path,
) -> dict[str, Any]:
    meta = _probe_and_load_meta(data)
    loaded = meta.pop("_loaded")
    row: dict[str, Any] = {"label": label, **meta}
    results: dict[str, tuple[tuple[PitchFrame, ...], tuple[NoteEvent, ...]]] = {}
    for impl in impls:
        if impl == "baseline":
            timings: dict[str, float] = {}

            def analyze(
                captured_timings: dict[str, float] = timings,
            ) -> tuple[tuple[PitchFrame, ...], tuple[NoteEvent, ...]]:
                return baseline_analyze(
                    loaded.samples, loaded.sample_rate_hz, timings=captured_timings
                )

            result, times = _warmup_and_measure(analyze, repeats)
            # Última chamada cronometrada atualiza o dicionário de etapas.
            stage_times = dict(timings)
            frames, notes = result
            row[f"{impl}_stages_s"] = stage_times
        else:
            result, times = _warmup_and_measure(
                lambda: analyze_pitch(loaded.samples, loaded.sample_rate_hz),
                repeats,
            )
            frames, notes = result.pitch_frames, result.notes
            estimate_times = _timed(
                lambda: estimate_pitch(loaded.samples, loaded.sample_rate_hz), 1
            )[1]
            row[f"{impl}_estimate_pitch_s"] = estimate_times[0]
            row[f"{impl}_pyin_stage_breakdown_s"] = production_pyin_stages(
                loaded.samples, loaded.sample_rate_hz
            )
        results[impl] = (frames, notes)
        row[f"{impl}_analyze_s"] = times
        row[f"{impl}_analyze_median_s"] = statistics.median(times)
        row[f"{impl}_frames"] = len(frames)
        row[f"{impl}_notes"] = len(notes)
        write_s, read_s = _persist_measure(
            f"{label}-{impl}", frames, notes, "benchmark", database_path
        )
        row[f"{impl}_persist_write_s"] = write_s
        row[f"{impl}_persist_read_s"] = read_s
        if run_memory:
            row[f"{impl}_memory"] = _run_memory_worker(label, impl, creep_path)
    if "baseline" in results and "production" in results:
        baseline_frames, baseline_notes = results["baseline"]
        production_frames, production_notes = results["production"]
        row["analytical_difference"] = compare_analytical(
            baseline_frames, baseline_notes, production_frames, production_notes
        )
    return row


def run_benchmark(
    *,
    impls: tuple[str, ...] = ("baseline", "production"),
    short_repeats: int = 3,
    medium_repeats: int = 3,
    long_repeats: int = 2,
    creep_repeats: int = 2,
    skip_creep: bool = False,
    skip_memory: bool = False,
    creep_path: Path | None = None,
) -> dict[str, Any]:
    """Executa os cenários e devolve um relatório serializável em JSON."""
    resolved_creep = _resolve_creep_path(creep_path)
    with tempfile.TemporaryDirectory(prefix="vocal-analyzer-bench-") as directory:
        database_path = Path(directory) / "benchmark.sqlite3"
        rows: list[dict[str, Any]] = []
        for label, seconds, repeats in (
            ("short-10s", 10, short_repeats),
            ("medium-60s", 60, medium_repeats),
            ("long-180s", 180, long_repeats),
        ):
            print(f"[benchmark] {label}", flush=True)
            rows.append(
                _benchmark_case(
                    label=label,
                    data=make_synthetic_wav(seconds),
                    impls=impls,
                    repeats=repeats,
                    database_path=database_path,
                    run_memory=not skip_memory,
                    creep_path=resolved_creep or CREEP_RELATIVE_PATH,
                )
            )
        if not skip_creep:
            if resolved_creep is None:
                print("[benchmark] Creep ausente; cenário real ignorado", flush=True)
            else:
                print("[benchmark] creep-242s", flush=True)
                rows.append(
                    _benchmark_case(
                        label="creep-242s",
                        data=resolved_creep.read_bytes(),
                        impls=impls,
                        repeats=creep_repeats,
                        database_path=database_path,
                        run_memory=not skip_memory,
                        creep_path=resolved_creep,
                    )
                )
    return {
        "generated_at": datetime.now(UTC).isoformat(),
        "environment": {
            "python": platform.python_version(),
            "platform": platform.platform(),
            "librosa": librosa.__version__,
            "numpy": np.__version__,
        },
        "config": {
            "sample_rate_hz": SAMPLE_RATE_HZ,
            "frequency_hz": FREQUENCY_HZ,
            "impls": list(impls),
            "short_repeats": short_repeats,
            "medium_repeats": medium_repeats,
            "long_repeats": long_repeats,
            "creep_repeats": creep_repeats,
            "skip_creep": skip_creep,
            "skip_memory": skip_memory,
        },
        "rows": rows,
    }


def _parse_impl(value: str) -> tuple[str, ...]:
    if value == "both":
        return ("baseline", "production")
    if value in {"baseline", "production"}:
        return (value,)
    raise argparse.ArgumentTypeError("Use baseline, production ou both.")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, help="Arquivo JSON de saída.")
    parser.add_argument("--impl", type=_parse_impl, default=("baseline", "production"))
    parser.add_argument("--short-repeats", type=int, default=3)
    parser.add_argument("--medium-repeats", type=int, default=3)
    parser.add_argument("--long-repeats", type=int, default=2)
    parser.add_argument("--creep-repeats", type=int, default=2)
    parser.add_argument("--skip-creep", action="store_true")
    parser.add_argument("--skip-memory", action="store_true")
    parser.add_argument("--creep-path", type=Path)
    parser.add_argument("--memory-worker", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--case", default="short-10s", help=argparse.SUPPRESS)
    return parser


def main() -> None:
    args = build_parser().parse_args()
    creep_path = _resolve_creep_path(args.creep_path) or (args.creep_path or CREEP_RELATIVE_PATH)
    if args.memory_worker:
        print(json.dumps(_memory_worker(args.case, args.impl[0], creep_path)), flush=True)
        return
    report = run_benchmark(
        impls=args.impl,
        short_repeats=args.short_repeats,
        medium_repeats=args.medium_repeats,
        long_repeats=args.long_repeats,
        creep_repeats=args.creep_repeats,
        skip_creep=args.skip_creep,
        skip_memory=args.skip_memory,
        creep_path=args.creep_path,
    )
    payload = json.dumps(report, indent=2, ensure_ascii=False)
    if args.out is not None:
        args.out.write_text(payload, encoding="utf-8")
        print(f"Relatório salvo em {args.out}", flush=True)
    else:
        print(payload, flush=True)


if __name__ == "__main__":
    main()
