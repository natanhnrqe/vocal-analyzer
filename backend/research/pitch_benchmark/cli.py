"""CLI da PoC de benchmark de pitch."""

from __future__ import annotations

import argparse
from pathlib import Path

from research.pitch_benchmark.benchmark import BenchmarkConfig, run_benchmark
from research.pitch_benchmark.detectors import DEFAULT_ORDER, detector_status
from research.pitch_benchmark.fixtures import run_fixtures
from research.pitch_benchmark.report import render_console, render_json, render_markdown


def _parse_detectors(value: str) -> tuple[str, ...]:
    names = tuple(part.strip() for part in value.split(",") if part.strip())
    if not names:
        raise argparse.ArgumentTypeError("Informe ao menos um detector.")
    return names


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m research.pitch_benchmark",
        description=(
            "Compara detectores de F0 sobre os mesmos sinais sintéticos, com "
            "referência conhecida, e opcionalmente sobre gravações reais."
        ),
    )
    parser.add_argument("--rate", type=int, default=24000, help="Taxa de análise (Hz).")
    parser.add_argument("--window-ms", type=float, default=48.0, help="Janela de análise em ms.")
    parser.add_argument("--hop-ms", type=float, default=12.0, help="Hop de análise em ms.")
    parser.add_argument("--fmin", type=float, default=65.0, help="F0 mínima (Hz).")
    parser.add_argument("--fmax", type=float, default=1000.0, help="F0 máxima (Hz).")
    parser.add_argument(
        "--detectors",
        type=_parse_detectors,
        default=None,
        help=f"Lista separada por vírgulas (padrão: {', '.join(DEFAULT_ORDER)}).",
    )
    parser.add_argument(
        "--list-detectors", action="store_true", help="Mostra disponibilidade e sai."
    )
    parser.add_argument("--json", type=Path, default=None, help="Arquivo JSON de saída.")
    parser.add_argument("--markdown", type=Path, default=None, help="Arquivo Markdown de saída.")
    parser.add_argument(
        "--no-frames",
        action="store_true",
        help="Omitir os registros por quadro no JSON (arquivo menor).",
    )
    parser.add_argument(
        "--fixtures-dir",
        type=Path,
        default=None,
        help="Diretório com WAVs reais para análise qualitativa (sem referência).",
    )
    parser.add_argument("--quiet", action="store_true", help="Não imprimir o resumo no stdout.")
    return parser


def main(argv: list[str] | None = None) -> int:
    arguments = build_parser().parse_args(argv)

    if arguments.list_detectors:
        rows = detector_status()
        for name, available, error in rows:
            status = "ok" if available else f"indisponível ({error})"
            print(f"{name:16s} {status}")
        return 0

    config = BenchmarkConfig(
        sample_rate_hz=arguments.rate,
        window_seconds=arguments.window_ms / 1000.0,
        hop_seconds=arguments.hop_ms / 1000.0,
        fmin_hz=arguments.fmin,
        fmax_hz=arguments.fmax,
        detectors=arguments.detectors,
    )
    report = run_benchmark(config)
    if not report.detectors:
        print("Nenhum detector disponível. Instale o extra: uv sync --extra benchmark")
        return 2

    fixtures_report = None
    if arguments.fixtures_dir is not None:
        fixtures_report = run_fixtures(
            arguments.fixtures_dir,
            detectors=arguments.detectors,
            window_seconds=config.window_seconds,
            hop_seconds=config.hop_seconds,
            fmin_hz=config.fmin_hz,
            fmax_hz=config.fmax_hz,
        )

    if not arguments.quiet:
        print(render_console(report))

    if arguments.markdown is not None:
        arguments.markdown.parent.mkdir(parents=True, exist_ok=True)
        arguments.markdown.write_text(
            render_markdown(report, fixtures_report), encoding="utf-8", newline="\n"
        )
        if not arguments.quiet:
            print(f"\nMarkdown: {arguments.markdown}")

    if arguments.json is not None:
        arguments.json.parent.mkdir(parents=True, exist_ok=True)
        arguments.json.write_text(
            render_json(
                report,
                fixtures_report,
                include_frames=not arguments.no_frames,
            ),
            encoding="utf-8",
            newline="\n",
        )
        if not arguments.quiet:
            print(f"JSON: {arguments.json}")

    if report.unavailable and not arguments.quiet:
        print("\nIndisponíveis:")
        for name, reason in sorted(report.unavailable.items()):
            print(f"  {name}: {reason}")

    return 0
