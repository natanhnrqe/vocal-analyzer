"""CLI de avaliação de pitch.

Uso (a partir de ``backend/``):

.. code-block:: console

    uv run python -m evaluation.cli \
        --manifest evaluation/manifests/synthetic.json \
        --json evaluation/results/synthetic-fmax1000.json \
        --markdown evaluation/results/synthetic-fmax1000.md

Opções de configuração sobrescrevem o padrão de ``PitchConfig``; a taxa de
análise pode ser trocada com ``--sample-rate``.
"""

from __future__ import annotations

import argparse
from pathlib import Path

from app.audio_engine.pitch import PitchConfig
from evaluation.manifest import load_manifest
from evaluation.report import report_to_json, report_to_markdown
from evaluation.runner import DEFAULT_BOUNDARY_MARGIN_SECONDS, evaluate_manifest


def build_parser() -> argparse.ArgumentParser:
    """Argumentos da linha de comando."""
    parser = argparse.ArgumentParser(description="Avalia o estimador pYIN contra referências.")
    parser.add_argument("--manifest", type=Path, required=True, help="Manifesto JSON de avaliação.")
    parser.add_argument("--fmin", type=float, help="Sobrescreve fmin_hz.")
    parser.add_argument("--fmax", type=float, help="Sobrescreve fmax_hz.")
    parser.add_argument("--frame-length", type=int, help="Sobrescreve frame_length.")
    parser.add_argument("--hop-length", type=int, help="Sobrescreve hop_length.")
    parser.add_argument("--resolution", type=float, help="Sobrescreve resolution_semitones.")
    parser.add_argument("--sample-rate", type=int, help="Sobrescreve a taxa do manifesto.")
    parser.add_argument(
        "--margin",
        type=float,
        default=DEFAULT_BOUNDARY_MARGIN_SECONDS,
        help=f"Apareamento das bordas das notas (padrão: {DEFAULT_BOUNDARY_MARGIN_SECONDS}).",
    )
    parser.add_argument("--json", type=Path, help="Arquivo de saída em JSON.")
    parser.add_argument("--markdown", type=Path, help="Arquivo de saída em Markdown.")
    parser.add_argument("--quiet", action="store_true", help="Suprime o resumo no stdout.")
    return parser


def _write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def main(argv: list[str] | None = None) -> int:
    """Executa a avaliação e imprime/grava o relatório."""
    arguments = build_parser().parse_args(argv)

    config_kwargs: dict[str, float | int] = {}
    if arguments.fmin is not None:
        config_kwargs["fmin_hz"] = arguments.fmin
    if arguments.fmax is not None:
        config_kwargs["fmax_hz"] = arguments.fmax
    if arguments.frame_length is not None:
        config_kwargs["frame_length"] = arguments.frame_length
    if arguments.hop_length is not None:
        config_kwargs["hop_length"] = arguments.hop_length
    if arguments.resolution is not None:
        config_kwargs["resolution_semitones"] = arguments.resolution

    config = PitchConfig(**config_kwargs)
    manifest = load_manifest(arguments.manifest)
    report = evaluate_manifest(
        manifest,
        arguments.manifest,
        config=config,
        sample_rate_hz=arguments.sample_rate,
        margin_seconds=arguments.margin,
    )

    if arguments.json:
        _write(arguments.json, report_to_json(report) + "\n")
    if arguments.markdown:
        _write(arguments.markdown, report_to_markdown(report))

    if not arguments.quiet:
        aggregate = report.aggregate
        print(f"Analisador: {report.analyzer} (librosa {report.analyzer_version})")
        print(
            f"Taxa: {report.analysis_sample_rate_hz} Hz | fmin={config.fmin_hz} "
            f"fmax={config.fmax_hz} frame={config.frame_length} hop={config.hop_length}"
        )
        print(
            f"Notas: {aggregate.notes_evaluated} | frames {aggregate.note_frames} "
            f"(vozeados {aggregate.voiced_frames}, sem pitch {aggregate.unvoiced_frames})"
        )
        mean_error = aggregate.mean_abs_cents_error
        worst = aggregate.worst_note_label or "—"
        print(
            f"Erro médio absoluto: {mean_error:.1f} cents"
            if mean_error is not None
            else "Erro médio absoluto: —"
        )
        octave = aggregate.octave_error_rate
        print(
            f"Erro de oitava: {octave:.2%} ({aggregate.octave_error_frames} frames)"
            if octave is not None
            else "Erro de oitava: —"
        )
        print(f"Pior nota: {worst}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
