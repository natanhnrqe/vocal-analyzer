"""Serialização do relatório de avaliação em JSON e Markdown."""

from __future__ import annotations

import json
from dataclasses import asdict
from typing import Any

from evaluation.runner import EvaluationReport, NoteEvaluation, RecordingEvaluation


def report_to_dict(report: EvaluationReport) -> dict[str, Any]:
    """Converte o relatório em dicionário serializável."""
    return asdict(report)


def report_to_json(report: EvaluationReport, *, indent: int = 2) -> str:
    """Serializa o relatório como JSON legível."""
    return json.dumps(report_to_dict(report), indent=indent, ensure_ascii=False)


def _fmt(value: float | int | None, digits: int = 1) -> str:
    if value is None:
        return "—"
    if isinstance(value, int):
        return str(value)
    return f"{value:.{digits}f}"


def _note_row(recording: RecordingEvaluation, note: NoteEvaluation) -> str:
    return (
        f"| {recording.id} | {note.label} | {note.kind} | {_fmt(note.reference_hz, 2)} "
        f"| {note.frame_count} | {note.voiced_count} | {note.unvoiced_count} "
        f"| {_fmt(note.mean_abs_cents_error)} | {_fmt(note.p95_abs_cents_error)} "
        f"| {_fmt(_rate(note.octave_error_rate))} | {_fmt(note.onset_settle_seconds, 3)} |"
    )


def _rate(value: float | None) -> float | None:
    return None if value is None else value * 100.0


def report_to_markdown(report: EvaluationReport) -> str:
    """Renderiza o relatório como Markdown com tabelas por nota e transições."""
    lines: list[str] = []
    config = report.config
    aggregate = report.aggregate

    lines.append(f"# Avaliação de pitch — {report.manifest_path}")
    lines.append("")
    lines.append(f"- Analisador: `{report.analyzer}` (librosa {report.analyzer_version})")
    lines.append(f"- Taxa de análise: {report.analysis_sample_rate_hz} Hz")
    lines.append(
        f"- Configuração: fmin={_fmt(config['fmin_hz'], 1)} Hz, "
        f"fmax={_fmt(config['fmax_hz'], 1)} Hz, "
        f"frame={config['frame_length']}, hop={config['hop_length']}, "
        f"resolução={_fmt(config['resolution_semitones'], 2)} semitom"
    )
    lines.append(
        f"- Gravações: {aggregate.recordings_evaluated} "
        f"| Notas avaliadas: {aggregate.notes_evaluated}"
    )
    lines.append(
        f"- Frames em notas: {aggregate.note_frames} "
        f"(vozeados {aggregate.voiced_frames}, sem pitch {aggregate.unvoiced_frames})"
    )
    lines.append(
        f"- Erro médio absoluto: {_fmt(aggregate.mean_abs_cents_error)} cents "
        f"| Pior nota: {aggregate.worst_note_label or '—'}"
    )
    lines.append(
        f"- Erro de oitava: {_fmt(_rate(aggregate.octave_error_rate))}% "
        f"({aggregate.octave_error_frames} frames)"
    )
    lines.append("")

    notes = [(recording, note) for recording in report.recordings for note in recording.notes]
    if notes:
        lines.append("## Resultados por nota")
        lines.append("")
        lines.append(
            "| Gravação | Nota | Tipo | Ref (Hz) | Frames | Vozeados | Sem pitch "
            "| Erro médio (cents) | p95 (cents) | Erro de oitava (%) | Ajuste (s) |"
        )
        lines.append("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
        for recording, note in notes:
            lines.append(_note_row(recording, note))
        lines.append("")

    vibrato_rows = [item for item in notes if item[1].kind == "vibrato"]
    if vibrato_rows:
        lines.append("## Vibrato")
        lines.append("")
        lines.append(
            "| Gravação | Nota | Ref (Hz) | Centro (cents) | Extensão (cents) "
            "| Profundidade (cents) | Vozeados |"
        )
        lines.append("| --- | --- | --- | --- | --- | --- | --- |")
        for recording, note in vibrato_rows:
            lines.append(
                f"| {recording.id} | {note.label} | {_fmt(note.reference_hz, 2)} "
                f"| {_fmt(note.vibrato_center_error_cents)} | {_fmt(note.vibrato_extent_cents)} "
                f"| {_fmt(note.vibrato_depth_cents)} | {note.voiced_count}/{note.frame_count} |"
            )
        lines.append("")

    gaps = [(recording, gap) for recording in report.recordings for gap in recording.gaps]
    if gaps:
        lines.append("## Transições (trechos entre notas)")
        lines.append("")
        lines.append("| Gravação | Início (s) | Fim (s) | Frames | Vozeados | Saltos de oitava |")
        lines.append("| --- | --- | --- | --- | --- | --- |")
        for recording, gap in gaps:
            lines.append(
                f"| {recording.id} | {_fmt(gap.start_seconds, 3)} | {_fmt(gap.end_seconds, 3)} "
                f"| {gap.frame_count} | {gap.voiced_count} | {gap.octave_jumps} |"
            )
        lines.append("")

    qualitative = [recording for recording in report.recordings if not recording.notes]
    if qualitative:
        lines.append("## Voz real sem referência (qualitativo)")
        lines.append("")
        lines.append(
            "| Gravação | Duração (s) | Frames | Vozeados (%) | Vozeados conf≥0,5 (%) "
            "| F0 mediana (Hz) | p5 | p95 | Saltos de oitava | Conf. média |"
        )
        lines.append("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |")
        for recording in qualitative:
            lines.append(
                f"| {recording.id} | {_fmt(recording.duration_seconds, 2)} "
                f"| {recording.total_frames} "
                f"| {_fmt(_rate(recording.voiced_rate))} "
                f"| {_fmt(_rate(recording.high_confidence_voiced_rate))} "
                f"| {_fmt(recording.median_f0_hz)} | {_fmt(recording.p5_f0_hz)} "
                f"| {_fmt(recording.p95_f0_hz)} | {recording.octave_jumps} "
                f"| {_fmt(recording.mean_confidence, 3)} |"
            )
        lines.append("")

    lines.append("## Notas de leitura")
    lines.append("")
    lines.append(
        "- Erros em cents consideram apenas frames vozeados; frames sem pitch entram nas taxas."
    )
    lines.append(
        "- `Ajuste (s)` é o tempo desde o início da nota até o primeiro frame dentro de ±50 cents;"
    )
    lines.append("  inclui o espalhamento da janela de análise (~93 ms).")
    lines.append(
        "- Confiança de vozeamento não é probabilidade de acerto; "
        "use-a para triagem, não como prova."
    )
    return "\n".join(lines) + "\n"
