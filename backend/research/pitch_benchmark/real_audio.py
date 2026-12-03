"""Avaliação de uma gravação real de canto com anotação de referência.

A gravação é analisada na mesma taxa e no mesmo enquadramento do monitor ao
vivo (24 kHz, janela de 48 ms, hop de 12 ms). A anotação traz os trechos de
silêncio e as notas estáveis; a referência de cada nota é a mediana entre pYIN
e Praat no mesmo trecho.

O áudio não é versionado (fica em ``evaluation/recordings/``, ignorado pelo
git). O JSON de anotação é versionado para que os testes possam pular de forma
explícita quando a gravação não estiver presente.
"""

from __future__ import annotations

import argparse
import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import soundfile as sf
from scipy.signal import resample_poly

from research.pitch_benchmark.detectors import DEFAULT_ORDER, create_detector
from research.pitch_benchmark.models import DetectorUnavailable, FrameEstimate, Framing

#: Guarda nas bordas dos trechos de silêncio para não contar a cauda da nota.
SILENCE_GUARD_SECONDS = 0.05
#: Tolerância para considerar dois quadros consecutivos na mesma oitava.
OCTAVE_TOLERANCE_CENTS = 50.0
#: Limite para alinhar as trilhas do YIN cru e do YIN com tracker.
TRACKER_LAG_TOLERANCE_CENTS = 150.0
#: Um subharmônico de onset é uma leitura abaixo de 60% da nota anotada.
SUBHARMONIC_ONSET_RATIO = 0.6
SUBHARMONIC_ONSET_WINDOW_SECONDS = 0.06

DEFAULT_ANNOTATION = Path("research/pitch_benchmark/data/singing_annotations.json")


@dataclass(frozen=True, slots=True)
class NoteAnnotation:
    start_seconds: float
    end_seconds: float
    reference_hz: float
    note: str

    @property
    def duration_seconds(self) -> float:
        return self.end_seconds - self.start_seconds


@dataclass(frozen=True, slots=True)
class SingingAnnotation:
    name: str
    audio: str
    source: str
    analysis_rate_hz: int
    window_seconds: float
    hop_seconds: float
    fmin_hz: float
    fmax_hz: float
    duration_seconds: float
    range_hz: tuple[float, float]
    notes: tuple[NoteAnnotation, ...]
    silence_windows: tuple[tuple[float, float], ...]
    energy_onsets: tuple[float, ...]

    @classmethod
    def from_json(cls, path: Path) -> SingingAnnotation:
        raw = json.loads(path.read_text(encoding="utf-8"))
        notes = tuple(
            NoteAnnotation(
                start_seconds=float(item["start"]),
                end_seconds=float(item["end"]),
                reference_hz=float(item["reference_hz"]),
                note=str(item["note"]),
            )
            for item in raw["notes"]
        )
        return cls(
            name=str(raw["name"]),
            audio=str(raw["audio"]).replace("\\", "/"),
            source=str(raw["source"]),
            analysis_rate_hz=int(raw["analysis_rate_hz"]),
            window_seconds=float(raw["window_seconds"]),
            hop_seconds=float(raw["hop_seconds"]),
            fmin_hz=float(raw["fmin_hz"]),
            fmax_hz=float(raw["fmax_hz"]),
            duration_seconds=float(raw["duration_seconds"]),
            range_hz=(float(raw["range_hz"][0]), float(raw["range_hz"][1])),
            notes=notes,
            silence_windows=tuple(
                (float(start), float(end)) for start, end in raw["silence_windows"]
            ),
            energy_onsets=tuple(float(item) for item in raw["energy_onsets"]),
        )

    def resolve_audio(self, base_dir: Path) -> Path:
        path = Path(self.audio)
        return path if path.is_absolute() else base_dir / path

    def framing(self) -> Framing:
        return Framing(
            sample_rate_hz=self.analysis_rate_hz,
            window_seconds=self.window_seconds,
            hop_seconds=self.hop_seconds,
        )


@dataclass(frozen=True, slots=True)
class OnsetSubharmonic:
    time_seconds: float
    frequency_hz: float
    reference_hz: float


@dataclass(frozen=True, slots=True)
class SingingDetectorMetrics:
    detector: str
    frame_count: int
    note_frames: int
    note_tracking_rate: float
    silence_frames: int
    silence_tracking_rate: float
    out_of_range_rate: float
    max_frequency_hz: float | None
    octave_jumps: int
    octave_jumps_per_second: float
    median_confidence_silence: float | None
    median_confidence_note: float | None
    note_errors_cents: tuple[float | None, ...]
    median_abs_note_error_cents: float | None
    p95_abs_note_error_cents: float | None
    onset_subharmonics: tuple[OnsetSubharmonic, ...]


@dataclass(frozen=True, slots=True)
class SingingReport:
    annotation: SingingAnnotation
    framing: Framing
    detectors: tuple[SingingDetectorMetrics, ...]
    onset_latencies_seconds: tuple[float, ...]
    tracker_lag_frames: int | None
    tracker_lag_ms: float | None
    tracker_lag_mae_cents: float | None
    unavailable: dict[str, str]

    def to_dict(self) -> dict[str, Any]:
        return {
            "annotation": {
                "name": self.annotation.name,
                "audio": self.annotation.audio,
                "source": self.annotation.source,
                "duration_seconds": self.annotation.duration_seconds,
                "range_hz": list(self.annotation.range_hz),
                "notes": len(self.annotation.notes),
                "silence_windows": [list(item) for item in self.annotation.silence_windows],
                "energy_onsets": list(self.annotation.energy_onsets),
            },
            "framing": {
                "sample_rate_hz": self.framing.sample_rate_hz,
                "window_seconds": self.framing.window_seconds,
                "hop_seconds": self.framing.hop_seconds,
                "window_samples": self.framing.window_samples,
                "hop_samples": self.framing.hop_samples,
            },
            "detectors": [
                {
                    "detector": item.detector,
                    "frame_count": item.frame_count,
                    "note_frames": item.note_frames,
                    "note_tracking_rate": item.note_tracking_rate,
                    "silence_frames": item.silence_frames,
                    "silence_tracking_rate": item.silence_tracking_rate,
                    "out_of_range_rate": item.out_of_range_rate,
                    "max_frequency_hz": item.max_frequency_hz,
                    "octave_jumps": item.octave_jumps,
                    "octave_jumps_per_second": item.octave_jumps_per_second,
                    "median_confidence_silence": item.median_confidence_silence,
                    "median_confidence_note": item.median_confidence_note,
                    "note_errors_cents": list(item.note_errors_cents),
                    "median_abs_note_error_cents": item.median_abs_note_error_cents,
                    "p95_abs_note_error_cents": item.p95_abs_note_error_cents,
                    "onset_subharmonics": [
                        {
                            "time_seconds": event.time_seconds,
                            "frequency_hz": event.frequency_hz,
                            "reference_hz": event.reference_hz,
                        }
                        for event in item.onset_subharmonics
                    ],
                }
                for item in self.detectors
            ],
            "onset_latencies_seconds": list(self.onset_latencies_seconds),
            "tracker_lag_frames": self.tracker_lag_frames,
            "tracker_lag_ms": self.tracker_lag_ms,
            "tracker_lag_mae_cents": self.tracker_lag_mae_cents,
            "unavailable": self.unavailable,
        }


def _load_mono(path: Path, target_rate_hz: int) -> np.ndarray:
    data, sample_rate_hz = sf.read(path, always_2d=True, dtype="float64")
    if data.size == 0:
        raise ValueError(f"Áudio vazio: {path}")
    mono = np.asarray(data.mean(axis=1), dtype=np.float64)
    if int(sample_rate_hz) != target_rate_hz:
        mono = resample_poly(mono, target_rate_hz, int(sample_rate_hz))
    return np.ascontiguousarray(mono, dtype=np.float64)


def _rate(count: int, total: int) -> float:
    return 100.0 * count / total if total else 0.0


def _median_or_none(values: list[float]) -> float | None:
    return float(np.median(values)) if values else None


def _in_window(time_seconds: float, windows: tuple[tuple[float, float], ...], guard: float) -> bool:
    return any(
        start + guard <= time_seconds <= end - guard
        for start, end in windows
        if end - start > 2.0 * guard
    )


def _in_notes(time_seconds: float, notes: tuple[NoteAnnotation, ...]) -> bool:
    return any(note.start_seconds <= time_seconds <= note.end_seconds for note in notes)


def _octave_jumps(frames: list[FrameEstimate], hop_seconds: float) -> int:
    jumps = 0
    previous: tuple[float, float] | None = None
    for frame in frames:
        if frame.state != "tracking" or frame.frequency_hz is None:
            previous = None
            continue
        if previous is not None and frame.time_seconds - previous[0] <= 1.5 * hop_seconds:
            delta = abs(1200.0 * math.log2(frame.frequency_hz / previous[1]))
            if abs(delta - 1200.0) <= OCTAVE_TOLERANCE_CENTS:
                jumps += 1
        previous = (frame.time_seconds, frame.frequency_hz)
    return jumps


def _note_errors(
    frames: list[FrameEstimate],
    notes: tuple[NoteAnnotation, ...],
) -> tuple[float | None, ...]:
    errors: list[float | None] = []
    for note in notes:
        values = [
            frame.frequency_hz
            for frame in frames
            if note.start_seconds <= frame.time_seconds <= note.end_seconds
            and frame.state == "tracking"
            and frame.frequency_hz is not None
        ]
        if not values:
            errors.append(None)
            continue
        median = float(np.median(values))
        errors.append(1200.0 * math.log2(median / note.reference_hz))
    return tuple(errors)


def _onset_subharmonics(
    frames: list[FrameEstimate],
    notes: tuple[NoteAnnotation, ...],
) -> tuple[OnsetSubharmonic, ...]:
    events: list[OnsetSubharmonic] = []
    for note in notes:
        for frame in frames:
            if not (
                note.start_seconds - 0.012
                <= frame.time_seconds
                <= note.start_seconds + SUBHARMONIC_ONSET_WINDOW_SECONDS
            ):
                continue
            if (
                frame.state == "tracking"
                and frame.frequency_hz is not None
                and frame.frequency_hz < SUBHARMONIC_ONSET_RATIO * note.reference_hz
            ):
                events.append(
                    OnsetSubharmonic(
                        time_seconds=round(frame.time_seconds, 4),
                        frequency_hz=round(frame.frequency_hz, 2),
                        reference_hz=note.reference_hz,
                    )
                )
    return tuple(events)


def _detector_metrics(
    detector_name: str,
    frames: list[FrameEstimate],
    annotation: SingingAnnotation,
) -> SingingDetectorMetrics:
    silence_frames = [
        frame
        for frame in frames
        if _in_window(frame.time_seconds, annotation.silence_windows, SILENCE_GUARD_SECONDS)
    ]
    note_frames = [frame for frame in frames if _in_notes(frame.time_seconds, annotation.notes)]
    tracking = [
        frame for frame in frames if frame.state == "tracking" and frame.frequency_hz is not None
    ]
    out_of_range = [
        frame
        for frame in tracking
        if not annotation.fmin_hz <= frame.frequency_hz <= annotation.fmax_hz
    ]
    errors = _note_errors(frames, annotation.notes)
    finite_errors = [abs(value) for value in errors if value is not None]
    jumps = _octave_jumps(frames, annotation.hop_seconds)
    return SingingDetectorMetrics(
        detector=detector_name,
        frame_count=len(frames),
        note_frames=len(note_frames),
        note_tracking_rate=_rate(
            sum(1 for frame in note_frames if frame.state == "tracking"), len(note_frames)
        ),
        silence_frames=len(silence_frames),
        silence_tracking_rate=_rate(
            sum(1 for frame in silence_frames if frame.state == "tracking"), len(silence_frames)
        ),
        out_of_range_rate=_rate(len(out_of_range), len(tracking)),
        max_frequency_hz=(max((frame.frequency_hz for frame in tracking), default=None)),
        octave_jumps=jumps,
        octave_jumps_per_second=(
            jumps / annotation.duration_seconds if annotation.duration_seconds else 0.0
        ),
        median_confidence_silence=_median_or_none(
            [frame.confidence for frame in silence_frames if frame.state == "tracking"]
        ),
        median_confidence_note=_median_or_none(
            [frame.confidence for frame in note_frames if frame.state == "tracking"]
        ),
        note_errors_cents=errors,
        median_abs_note_error_cents=_median_or_none(finite_errors),
        p95_abs_note_error_cents=(
            float(np.percentile(finite_errors, 95.0)) if finite_errors else None
        ),
        onset_subharmonics=_onset_subharmonics(frames, annotation.notes),
    )


def _onset_latencies(
    frames: list[FrameEstimate],
    annotation: SingingAnnotation,
) -> tuple[float, ...]:
    latencies: list[float] = []
    for onset in annotation.energy_onsets:
        first = next(
            (
                frame.time_seconds
                for frame in frames
                if frame.time_seconds >= onset - 0.02
                and frame.time_seconds <= onset + 1.0
                and frame.state == "tracking"
                and frame.frequency_hz is not None
            ),
            None,
        )
        if first is not None:
            latencies.append(round(max(0.0, first - onset), 4))
    return tuple(latencies)


def _tracker_lag(
    raw_frames: list[FrameEstimate],
    live_frames: list[FrameEstimate],
) -> tuple[int | None, float | None, float | None]:
    if len(raw_frames) != len(live_frames):
        return None, None, None
    best: tuple[float, int] | None = None
    for lag in range(-6, 7):
        differences: list[float] = []
        for index, raw in enumerate(raw_frames):
            other_index = index + lag
            if not 0 <= other_index < len(live_frames):
                continue
            live = live_frames[other_index]
            if (
                raw.state != "tracking"
                or live.state != "tracking"
                or raw.frequency_hz is None
                or live.frequency_hz is None
            ):
                continue
            difference = 1200.0 * math.log2(live.frequency_hz / raw.frequency_hz)
            if abs(difference) <= TRACKER_LAG_TOLERANCE_CENTS:
                differences.append(difference)
        if not differences:
            continue
        mae = float(np.mean(np.abs(differences)))
        if best is None or mae < best[0]:
            best = (mae, lag)
    if best is None:
        return None, None, None
    mae, lag = best
    return lag, None, mae


def run_singing(
    audio_path: Path,
    annotation: SingingAnnotation,
    *,
    detectors: tuple[str, ...] | None = None,
) -> SingingReport:
    framing = annotation.framing()
    signal = _load_mono(audio_path, framing.sample_rate_hz)
    names = detectors if detectors is not None else DEFAULT_ORDER
    unavailable: dict[str, str] = {}
    results: list[SingingDetectorMetrics] = []
    frames_by_name: dict[str, list[FrameEstimate]] = {}

    for name in names:
        try:
            detector = create_detector(name)
        except DetectorUnavailable as error:
            unavailable[name] = str(error)
            continue
        frames = detector.analyze(
            signal,
            framing.sample_rate_hz,
            framing,
            fmin_hz=annotation.fmin_hz,
            fmax_hz=annotation.fmax_hz,
        )
        frames_by_name[detector.info.name] = frames
        results.append(_detector_metrics(detector.info.name, frames, annotation))

    onset_reference = frames_by_name.get("frontend-yin")
    if onset_reference is None and frames_by_name:
        onset_reference = next(iter(frames_by_name.values()))
    latencies = _onset_latencies(onset_reference, annotation) if onset_reference is not None else ()

    raw = frames_by_name.get("frontend-yin")
    live = frames_by_name.get("frontend-live")
    lag: int | None = None
    lag_ms: float | None = None
    lag_mae: float | None = None
    if raw is not None and live is not None:
        lag, _, lag_mae = _tracker_lag(raw, live)
        if lag is not None:
            lag_ms = 1000.0 * lag * framing.hop_seconds

    return SingingReport(
        annotation=annotation,
        framing=framing,
        detectors=tuple(results),
        onset_latencies_seconds=latencies,
        tracker_lag_frames=lag,
        tracker_lag_ms=lag_ms,
        tracker_lag_mae_cents=lag_mae,
        unavailable=unavailable,
    )


def _format(value: float | None, digits: int = 1, suffix: str = "") -> str:
    return "—" if value is None else f"{value:.{digits}f}{suffix}"


def render_console(report: SingingReport) -> str:
    lines = [
        f"Gravação: {report.annotation.name} ({report.annotation.duration_seconds:.2f} s)",
        (
            f"Taxa: {report.framing.sample_rate_hz} Hz | janela "
            f"{report.framing.window_ms:.1f} ms | hop {report.framing.hop_ms:.1f} ms | "
            f"{report.annotation.fmin_hz:.0f}-{report.annotation.fmax_hz:.0f} Hz"
        ),
        "",
        "| detector | notas% | silêncio% | fora% | saltos | erro med | erro p95 |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for item in report.detectors:
        lines.append(
            f"| {item.detector} | {item.note_tracking_rate:.1f} | "
            f"{item.silence_tracking_rate:.1f} | {item.out_of_range_rate:.1f} | "
            f"{item.octave_jumps} | {_format(item.median_abs_note_error_cents)} | "
            f"{_format(item.p95_abs_note_error_cents)} |"
        )
    lines.append("")
    lines.append(
        "Atraso do tracker: "
        + (
            f"{report.tracker_lag_frames:+d} quadro(s) = {report.tracker_lag_ms:+.0f} ms "
            f"(MAE {report.tracker_lag_mae_cents:.2f} cents)"
            if report.tracker_lag_frames is not None
            and report.tracker_lag_ms is not None
            and report.tracker_lag_mae_cents is not None
            else "—"
        )
    )
    if report.onset_latencies_seconds:
        lines.append(
            "Latência de onset (frontend): "
            + ", ".join(f"{value * 1000:.0f} ms" for value in report.onset_latencies_seconds)
        )
    return "\n".join(lines)


def render_markdown(report: SingingReport) -> str:
    annotation = report.annotation
    lines = [
        f"## {annotation.name}",
        "",
        f"- Fonte: {annotation.source}",
        f"- Duração: {annotation.duration_seconds:.2f} s; faixa cantada: "
        f"{annotation.range_hz[0]:.0f}-{annotation.range_hz[1]:.0f} Hz "
        f"({len(annotation.notes)} trechos estáveis).",
        f"- Análise: {report.framing.sample_rate_hz} Hz, janela "
        f"{report.framing.window_ms:.1f} ms, hop {report.framing.hop_ms:.1f} ms, faixa "
        f"{annotation.fmin_hz:.0f}-{annotation.fmax_hz:.0f} Hz.",
        "- Silêncio: RMS < -48 dBFS por pelo menos 250 ms; guarda de "
        f"{SILENCE_GUARD_SECONDS * 1000:.0f} ms nas bordas.",
        "",
        "| Detector | Cobertura das notas % | Falso positivo no silêncio % | "
        "Fora da faixa % | Saltos de oitava | Erro mediano (cents) | Erro p95 (cents) |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for item in report.detectors:
        lines.append(
            f"| `{item.detector}` | {item.note_tracking_rate:.1f} | "
            f"{item.silence_tracking_rate:.1f} | {item.out_of_range_rate:.1f} | "
            f"{item.octave_jumps} | {_format(item.median_abs_note_error_cents)} | "
            f"{_format(item.p95_abs_note_error_cents)} |"
        )
    lines.append("")
    if report.tracker_lag_frames is not None:
        lines.append(
            f"O tracker do frontend desloca a trilha em **{report.tracker_lag_frames:+d} "
            f"quadro(s)** ({report.tracker_lag_ms:+.0f} ms), com MAE de "
            f"{report.tracker_lag_mae_cents:.2f} cents no alinhamento."
        )
        lines.append("")
    if report.onset_latencies_seconds:
        lines.append(
            "Latência de onset do `frontend-yin` (primeiro quadro em tracking após a "
            "energia subir): "
            + ", ".join(f"{value * 1000:.0f} ms" for value in report.onset_latencies_seconds)
            + "."
        )
        lines.append("")
    subharmonics = [
        event
        for item in report.detectors
        if item.detector == "frontend-yin"
        for event in item.onset_subharmonics
    ]
    if subharmonics:
        lines.append("Subharmônicos de onset no `frontend-yin`:")
        lines.append("")
        for event in subharmonics:
            lines.append(
                f"- {event.time_seconds:.2f} s: {event.frequency_hz:.0f} Hz "
                f"(nota {event.reference_hz:.1f} Hz)."
            )
        lines.append("")
    else:
        lines.append("Subharmônicos de onset no `frontend-yin`: nenhum.")
        lines.append("")
    if report.unavailable:
        lines.append("Indisponíveis: " + ", ".join(sorted(report.unavailable)) + ".")
    return "\n".join(lines).rstrip() + "\n"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m research.pitch_benchmark.real_audio",
        description="Avalia uma gravação real de canto contra uma anotação de referência.",
    )
    parser.add_argument(
        "--annotation",
        type=Path,
        default=DEFAULT_ANNOTATION,
        help=f"JSON de anotação (padrão: {DEFAULT_ANNOTATION}).",
    )
    parser.add_argument(
        "--audio", type=Path, default=None, help="WAV; padrão: caminho da anotação."
    )
    parser.add_argument(
        "--detectors",
        type=lambda value: tuple(part.strip() for part in value.split(",") if part.strip()),
        default=None,
        help=f"Lista separada por vírgulas (padrão: {', '.join(DEFAULT_ORDER)}).",
    )
    parser.add_argument("--json", type=Path, default=None, help="Arquivo JSON de saída.")
    parser.add_argument("--markdown", type=Path, default=None, help="Arquivo Markdown de saída.")
    parser.add_argument("--quiet", action="store_true", help="Não imprimir o resumo no stdout.")
    return parser


def main(argv: list[str] | None = None) -> int:
    arguments = build_parser().parse_args(argv)
    annotation = SingingAnnotation.from_json(arguments.annotation)
    audio_path = arguments.audio or annotation.resolve_audio(Path.cwd())
    if not audio_path.exists():
        print(f"Áudio não encontrado: {audio_path}")
        return 2
    report = run_singing(audio_path, annotation, detectors=arguments.detectors)
    if not arguments.quiet:
        print(render_console(report))
    if arguments.markdown is not None:
        arguments.markdown.parent.mkdir(parents=True, exist_ok=True)
        arguments.markdown.write_text(render_markdown(report), encoding="utf-8", newline="\n")
        if not arguments.quiet:
            print(f"\nMarkdown: {arguments.markdown}")
    if arguments.json is not None:
        arguments.json.parent.mkdir(parents=True, exist_ok=True)
        arguments.json.write_text(
            json.dumps(report.to_dict(), indent=2) + "\n",
            encoding="utf-8",
            newline="\n",
        )
        if not arguments.quiet:
            print(f"JSON: {arguments.json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
