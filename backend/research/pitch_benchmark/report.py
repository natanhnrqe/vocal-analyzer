"""Serialização e apresentação do benchmark (console, Markdown e JSON)."""

from __future__ import annotations

import json
from typing import Any

from research.pitch_benchmark.benchmark import BenchmarkReport
from research.pitch_benchmark.fixtures import FixtureReport
from research.pitch_benchmark.metrics import CaseMetrics, SegmentMetrics


def _num(value: float | None, digits: int = 1) -> str:
    return "—" if value is None else f"{value:.{digits}f}"


def _pct(value: float | None, digits: int = 1) -> str:
    return "—" if value is None else f"{value:.{digits}f}"


def _case_tracking(case: CaseMetrics) -> float:
    frames = sum(segment.frame_count for segment in case.segments)
    tracking = sum(segment.tracking for segment in case.segments)
    return 100.0 * tracking / frames if frames else 0.0


def _case_correct(case: CaseMetrics) -> float:
    frames = sum(segment.frame_count for segment in case.segments)
    correct = sum(segment.correct for segment in case.segments)
    return 100.0 * correct / frames if frames else 0.0


def _find_segment(case: CaseMetrics, *, contour: str) -> SegmentMetrics | None:
    for segment in case.segments:
        if segment.contour == contour:
            return segment
    return None


def _table(headers: list[str], rows: list[list[str]]) -> str:
    lines = ["| " + " | ".join(headers) + " |"]
    lines.append("| " + " | ".join("---" for _ in headers) + " |")
    for row in rows:
        lines.append("| " + " | ".join(row) + " |")
    return "\n".join(lines)


def render_console(report: BenchmarkReport) -> str:
    headers = [
        "detector",
        "track%",
        "ok%",
        "med c",
        "p95 c",
        "oct%",
        "noise%",
        "cpu50",
        "cpu95",
    ]
    rows: list[list[str]] = []
    for run in report.detectors:
        aggregate = run.metrics.aggregate
        rows.append(
            [
                run.info.name,
                _num(aggregate.pitch_tracking_rate),
                _num(aggregate.pitch_correct_rate),
                _num(aggregate.pitch_median_abs_cents),
                _num(aggregate.pitch_p95_abs_cents),
                _num(aggregate.pitch_octave_error_rate),
                _num(aggregate.nonperiodic_false_note_rate),
                _num(aggregate.compute_p50_ms, 2),
                _num(aggregate.compute_p95_ms, 2),
            ]
        )
    lines = [
        "Benchmark de pitch — resumo agregado",
        f"Taxa: {report.framing.sample_rate_hz} Hz | janela {report.framing.window_ms:.2f} ms "
        f"| hop {report.framing.hop_ms:.2f} ms | fmin {report.config.fmin_hz:.0f} Hz "
        f"| fmax {report.config.fmax_hz:.0f} Hz",
        "",
        _table(headers, rows),
        "",
        "track% = quadros com nota apresentada em trechos de pitch; ok% = acerto <=50 cents "
        "sobre todos os quadros; oct% = erro de oitava sobre tracking; noise% = ruído "
        "classificado como nota; cpu50/95 em ms por quadro.",
    ]
    if report.unavailable:
        lines.append("")
        lines.append("Indisponíveis: " + ", ".join(sorted(report.unavailable)))
    return "\n".join(lines)


def render_markdown(report: BenchmarkReport, fixtures: FixtureReport | None = None) -> str:
    framing = report.framing
    environment = report.environment
    lines = [
        "# Benchmark Python de detectores de F0",
        "",
        "Gerado por `uv run python -m research.pitch_benchmark`. ",
        "",
        "## Configuração",
        "",
        _table(
            ["Parâmetro", "Valor"],
            [
                ["Taxa de análise", f"{framing.sample_rate_hz} Hz"],
                [
                    "Janela",
                    f"{framing.window_seconds * 1000:.0f} ms ({framing.window_samples} amostras)",
                ],
                [
                    "Hop",
                    f"{framing.hop_seconds * 1000:.0f} ms ({framing.hop_samples} amostras)",
                ],
                [
                    "Faixa de F0",
                    f"{report.config.fmin_hz:.0f}-{report.config.fmax_hz:.0f} Hz",
                ],
                ["Casos", str(len(report.cases))],
            ],
        ),
        "",
        "## Ambiente",
        "",
        _table(
            ["Componente", "Versão"],
            [[key, value] for key, value in environment.items()],
        ),
        "",
        "## Pitch: acerto e erro",
        "",
        _table(
            [
                "Detector",
                "Tracking %",
                "Acerto ≤50c %",
                "Precisão ≤50c %",
                "Mediana |cents|",
                "p95 |cents|",
                "Erro oitava %",
                "Media conf.",
            ],
            [
                [
                    run.info.name,
                    _pct(run.metrics.aggregate.pitch_tracking_rate),
                    _pct(run.metrics.aggregate.pitch_correct_rate),
                    _pct(run.metrics.aggregate.pitch_precision_50c),
                    _num(run.metrics.aggregate.pitch_median_abs_cents),
                    _num(run.metrics.aggregate.pitch_p95_abs_cents),
                    _pct(run.metrics.aggregate.pitch_octave_error_rate),
                    _num(run.metrics.aggregate.pitch_median_confidence, 3),
                ]
                for run in report.detectors
            ],
        ),
        "",
        "`Acerto ≤50c %` é sobre **todos** os quadros de pitch (não sobre os quadros "
        "tracked); `Precisão` é sobre os quadros em que o detector apresentou nota. "
        "Reduzir `uncertain` sem acertar não aumenta nenhuma das duas.",
        "",
        "## Rejeição e custo",
        "",
        _table(
            [
                "Detector",
                "Silêncio → nota %",
                "Ruído → nota %",
                "Fora da faixa → nota %",
                "Não-nota → nota %",
                "CPU p50 (ms)",
                "CPU p95 (ms)",
                "Atraso p50 (ms)",
                "Saltos oitava/s",
            ],
            [
                [
                    run.info.name,
                    _pct(run.metrics.aggregate.silence_false_note_rate),
                    _pct(run.metrics.aggregate.nonperiodic_false_note_rate),
                    _pct(run.metrics.aggregate.out_of_range_false_note_rate),
                    _pct(run.metrics.aggregate.nonnote_false_note_rate),
                    _num(run.metrics.aggregate.compute_p50_ms, 2),
                    _num(run.metrics.aggregate.compute_p95_ms, 2),
                    _num(run.metrics.aggregate.output_delay_p50_ms, 2),
                    _num(run.metrics.aggregate.octave_jumps_per_second, 2),
                ]
                for run in report.detectors
            ],
        ),
        "",
        "Atraso = metade da janela (24 ms) + CPU p50, apenas para detectores causais. "
        "pYIN é não causal: o custo é amortizado (total / frames), não uma latência de "
        "streaming.",
        "",
        "## Tracking por caso (%)",
        "",
        "Nos casos sem pitch (silêncio, ruído, fora da faixa), este número é a taxa de "
        "**falso positivo**.",
        "",
        _table(
            ["Caso", *[run.info.name for run in report.detectors]],
            [
                [
                    case.name,
                    *[
                        _pct(
                            _case_tracking(
                                next(item for item in run.metrics.cases if item.name == case.name)
                            )
                        )
                        for run in report.detectors
                    ],
                ]
                for case in report.cases
            ],
        ),
        "",
        "## Acerto ≤50 cents por caso de pitch (%)",
        "",
        _table(
            ["Caso", *[run.info.name for run in report.detectors]],
            [
                [
                    case.name,
                    *[
                        _pct(
                            _case_correct(
                                next(item for item in run.metrics.cases if item.name == case.name)
                            )
                        )
                        for run in report.detectors
                    ],
                ]
                for case in report.cases
                if case.category in ("tone", "voice", "transition")
            ],
        ),
        "",
        "## Vibrato, glissando e transições",
        "",
        _table(
            [
                "Detector",
                "Vibrato centro (cents)",
                "Vibrato residual p5-p95 (cents)",
                "Glissando MAE (cents)",
                "Step 220->440: settle 1 (s)",
                "Step 220->440: settle 2 (s)",
            ],
            [
                [
                    run.info.name,
                    _num(_vibrato(run.metrics.cases, "center")),
                    _num(_vibrato(run.metrics.cases, "depth")),
                    _num(_glissando(run.metrics.cases)),
                    _num(_settle(run.metrics.cases, 0), 3),
                    _num(_settle(run.metrics.cases, 1), 3),
                ]
                for run in report.detectors
            ],
        ),
        "",
        "`Vibrato residual` é o desvio p5-p95 em relação ao contorno ideal de 100 "
        "cents pico a pico: perto de zero indica seguimento imediato; valores "
        "intermediários indicam atraso (cerca de 1,2 cent por ms em um glissando "
        "de 1200 cents/s) ou suavização; perto de 100 indica vibrato achatado. `settle` "
        "é o tempo do evento musical até o primeiro quadro correto e inclui o "
        "espalhamento da janela de 48 ms.",
        "",
    ]

    if report.unavailable:
        lines.extend(
            [
                "## Detectores indisponíveis",
                "",
                _table(
                    ["Detector", "Motivo"],
                    [[name, reason] for name, reason in sorted(report.unavailable.items())],
                ),
                "",
            ]
        )

    lines.extend(["## Notas dos adaptadores", ""])
    for run in report.detectors:
        info = run.info
        lines.extend(
            [
                f"### {info.name}",
                "",
                f"- Motor: {info.engine}",
                f"- Método: {info.method}",
                f"- Licença: {info.license}",
                f"- Causal: {'sim' if info.causal else 'não'}",
                f"- Requisitos: {info.requires}",
                f"- Fonte: {info.source}",
                f"- Observações: {info.notes}",
                "",
            ]
        )

    if fixtures is not None and fixtures.fixtures:
        lines.extend(["## Gravações reais (qualitativo)", ""])
        for fixture in fixtures.fixtures:
            lines.extend(
                [
                    f"### `{fixture.name}` — {fixture.sample_rate_hz} Hz, "
                    f"{fixture.duration_seconds:.2f} s",
                    "",
                    _table(
                        [
                            "Detector",
                            "Tracking %",
                            "Quiet %",
                            "Uncertain %",
                            "F0 mediana",
                            "p5-p95",
                            "Saltos oitava",
                            "Conf. mediana",
                        ],
                        [
                            [
                                result.detector,
                                _pct(result.tracking_rate),
                                _pct(result.quiet_rate),
                                _pct(result.uncertain_rate),
                                _num(result.median_f0_hz),
                                f"{_num(result.p5_f0_hz)}-{_num(result.p95_f0_hz)}",
                                str(result.octave_jumps),
                                _num(result.median_confidence, 3),
                            ]
                            for result in fixture.results
                        ],
                    ),
                    "",
                ]
            )

    return "\n".join(lines)


def _vibrato(cases: tuple[CaseMetrics, ...], field: str) -> float | None:
    for case in cases:
        segment = _find_segment(case, contour="vibrato")
        if segment is not None:
            if field == "center":
                return segment.vibrato_center_error_cents
            return segment.vibrato_residual_p5_p95_cents
    return None


def _glissando(cases: tuple[CaseMetrics, ...]) -> float | None:
    for case in cases:
        segment = _find_segment(case, contour="glissando")
        if segment is not None:
            return segment.contour_mae_cents
    return None


def _settle(cases: tuple[CaseMetrics, ...], index: int) -> float | None:
    for case in cases:
        if case.name != "step_octave_220_440":
            continue
        if index < len(case.segments):
            return case.segments[index].settle_seconds
    return None


def render_json(
    report: BenchmarkReport,
    fixtures: FixtureReport | None = None,
    *,
    include_frames: bool = True,
) -> str:
    payload: dict[str, Any] = report.to_dict(include_frames=include_frames)
    payload["fixtures"] = fixtures.to_dict() if fixtures is not None else None
    return json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
