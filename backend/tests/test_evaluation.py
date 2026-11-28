"""Testes do ambiente de avaliação de pitch.

Os testes usam gravações sintéticas geradas em memória/disco temporário; não
dependem de rede nem de arquivos versionados.
"""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from evaluation import cli
from evaluation.audio import AudioLoadError, load_audio
from evaluation.manifest import ManifestError, load_manifest
from evaluation.report import report_to_json, report_to_markdown
from evaluation.runner import evaluate_manifest
from evaluation.synthetic import synthesize_glissando, synthesize_note

SAMPLE_RATE = 22050


def write_samples(path: Path, samples: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(path, samples, SAMPLE_RATE, subtype="FLOAT")


def write_sine(path: Path, frequency_hz: float, duration: float, *, stereo: bool = False) -> None:
    samples = synthesize_note(frequency_hz, duration, SAMPLE_RATE)
    if stereo:
        samples = np.column_stack([samples, 0.8 * samples])
    write_samples(path, samples)


def write_manifest(path: Path, recordings: list[dict[str, object]]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "analysis_sample_rate_hz": SAMPLE_RATE,
                "recordings": recordings,
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    return path


def sustained_note(
    start: float, end: float, frequency_hz: float, label: str = "A4"
) -> dict[str, object]:
    return {
        "start_seconds": start,
        "end_seconds": end,
        "frequency_hz": frequency_hz,
        "label": label,
        "kind": "sustained",
    }


def small_manifest(tmp_path: Path, *, stereo: bool = False) -> Path:
    """Duas notas sustentadas com 0,3 s de silêncio entre elas."""
    write_sine(tmp_path / "recordings" / "small.wav", 220.0, 1.0, stereo=stereo)
    # A3 (0-1 s), silêncio (1-1,3 s) e A4 (1,3-2,3 s) em um único arquivo.
    a3 = synthesize_note(220.0, 1.0, SAMPLE_RATE)
    a4 = synthesize_note(440.0, 1.0, SAMPLE_RATE)
    signal = np.concatenate([a3, np.zeros(int(SAMPLE_RATE * 0.3)), a4])
    if stereo:
        signal = np.column_stack([signal, 0.8 * signal])
    path = tmp_path / "recordings" / "small.wav"
    write_samples(path, signal)
    return write_manifest(
        tmp_path / "manifests" / "small.json",
        [
            {
                "id": "small",
                "path": "../recordings/small.wav",
                "description": "A3 e A4 com pausa curta.",
                "notes": [
                    sustained_note(0.0, 1.0, 220.0, "A3"),
                    sustained_note(1.3, 2.3, 440.0, "A4"),
                ],
            }
        ],
    )


class TestManifest:
    def test_loads_recording_with_notes(self, tmp_path: Path) -> None:
        manifest_path = write_manifest(
            tmp_path / "manifest.json",
            [
                {
                    "id": "voz",
                    "path": "../recordings/a4.wav",
                    "description": "A4 sustentado.",
                    "notes": [
                        {
                            "start_seconds": 0.5,
                            "end_seconds": 2.5,
                            "frequency_hz": 440.0,
                            "label": "A4",
                            "kind": "vibrato",
                            "vibrato_depth_cents": 50.0,
                            "vibrato_rate_hz": 5.5,
                        }
                    ],
                }
            ],
        )

        manifest = load_manifest(manifest_path)

        assert manifest.analysis_sample_rate_hz == SAMPLE_RATE
        recording = manifest.recordings[0]
        assert recording.id == "voz"
        assert recording.notes[0].kind == "vibrato"
        assert recording.notes[0].vibrato_depth_cents == 50.0

    def test_rejects_overlapping_notes(self, tmp_path: Path) -> None:
        manifest_path = write_manifest(
            tmp_path / "manifest.json",
            [
                {
                    "id": "voz",
                    "path": "a.wav",
                    "notes": [
                        sustained_note(0.0, 2.0, 440.0, "A4"),
                        sustained_note(1.5, 3.0, 880.0, "A5"),
                    ],
                }
            ],
        )

        with pytest.raises(ManifestError, match="sobrepõe"):
            load_manifest(manifest_path)

    def test_rejects_vibrato_without_depth(self, tmp_path: Path) -> None:
        manifest_path = write_manifest(
            tmp_path / "manifest.json",
            [
                {
                    "id": "voz",
                    "path": "a.wav",
                    "notes": [
                        {
                            "start_seconds": 0.0,
                            "end_seconds": 1.0,
                            "frequency_hz": 440.0,
                            "label": "A4",
                            "kind": "vibrato",
                        }
                    ],
                }
            ],
        )

        with pytest.raises(ManifestError, match="vibrato exige"):
            load_manifest(manifest_path)

    def test_rejects_absolute_path(self, tmp_path: Path) -> None:
        manifest_path = write_manifest(
            tmp_path / "manifest.json",
            [{"id": "voz", "path": "C:/voz/a.wav", "notes": []}],
        )

        with pytest.raises(ManifestError, match="relativo"):
            load_manifest(manifest_path)

    def test_rejects_duplicate_labels(self, tmp_path: Path) -> None:
        manifest_path = write_manifest(
            tmp_path / "manifest.json",
            [
                {
                    "id": "voz",
                    "path": "a.wav",
                    "notes": [
                        sustained_note(0.0, 1.0, 440.0, "A4"),
                        sustained_note(2.0, 3.0, 440.0, "A4"),
                    ],
                }
            ],
        )

        with pytest.raises(ManifestError, match="duplicado"):
            load_manifest(manifest_path)

    def test_rejects_unknown_schema_version(self, tmp_path: Path) -> None:
        manifest_path = write_manifest(tmp_path / "manifest.json", [{"id": "voz", "path": "a.wav"}])
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
        payload["schema_version"] = 99
        manifest_path.write_text(json.dumps(payload), encoding="utf-8")

        with pytest.raises(ManifestError, match="schema_version"):
            load_manifest(manifest_path)

    def test_allows_recording_without_notes(self, tmp_path: Path) -> None:
        manifest_path = write_manifest(
            tmp_path / "manifest.json",
            [{"id": "fala", "path": "fala.wav", "description": "qualitativo"}],
        )

        manifest = load_manifest(manifest_path)

        assert manifest.recordings[0].notes == ()


class TestAudioLoading:
    def test_loads_mono_and_stereo(self, tmp_path: Path) -> None:
        mono_path = tmp_path / "mono.wav"
        stereo_path = tmp_path / "stereo.wav"
        write_sine(mono_path, 220.0, 0.5)
        write_sine(stereo_path, 220.0, 0.5, stereo=True)

        mono = load_audio(mono_path, SAMPLE_RATE)
        stereo = load_audio(stereo_path, SAMPLE_RATE)

        assert mono.channels == 1 and mono.samples.ndim == 1
        assert stereo.channels == 2 and stereo.samples.shape == (int(0.5 * SAMPLE_RATE), 2)
        assert stereo.original_sample_rate_hz == SAMPLE_RATE

    def test_resamples_to_target_rate(self, tmp_path: Path) -> None:
        path = tmp_path / "a44100.wav"
        samples = synthesize_note(220.0, 0.5, 44100)
        path.parent.mkdir(parents=True, exist_ok=True)
        sf.write(path, samples, 44100, subtype="FLOAT")

        audio = load_audio(path, SAMPLE_RATE)

        assert audio.original_sample_rate_hz == 44100
        assert audio.sample_rate_hz == SAMPLE_RATE
        assert audio.duration_seconds == pytest.approx(0.5, abs=1e-2)

    def test_missing_file_raises(self, tmp_path: Path) -> None:
        with pytest.raises(AudioLoadError, match="não encontrado"):
            load_audio(tmp_path / "inexistente.wav", SAMPLE_RATE)


class TestRunner:
    def test_sustained_notes_are_accurate(self, tmp_path: Path) -> None:
        manifest_path = small_manifest(tmp_path)

        report = evaluate_manifest(load_manifest(manifest_path), manifest_path)

        assert report.aggregate.notes_evaluated == 2
        assert report.aggregate.mean_abs_cents_error is not None
        assert report.aggregate.mean_abs_cents_error <= 15.0
        assert report.aggregate.octave_error_rate == 0.0
        assert report.aggregate.voiced_rate >= 0.95
        for note in report.recordings[0].notes:
            assert note.octave_error_rate == 0.0
            assert note.unvoiced_count == 0

    def test_gap_records_transition_frames(self, tmp_path: Path) -> None:
        manifest_path = small_manifest(tmp_path)

        report = evaluate_manifest(load_manifest(manifest_path), manifest_path)

        gap = report.recordings[0].gaps[0]
        assert gap.frame_count > 0
        assert gap.octave_jumps == 0

    def test_detects_octave_error(self, tmp_path: Path) -> None:
        # Referência A4, mas o sinal é A5: o avaliador deve acusar erro de oitava.
        write_sine(tmp_path / "recordings" / "wrong.wav", 880.0, 1.0)
        manifest_path = write_manifest(
            tmp_path / "manifests" / "wrong.json",
            [
                {
                    "id": "wrong",
                    "path": "../recordings/wrong.wav",
                    "notes": [sustained_note(0.1, 0.9, 440.0, "A4")],
                }
            ],
        )

        report = evaluate_manifest(load_manifest(manifest_path), manifest_path)

        note = report.recordings[0].notes[0]
        assert note.octave_error_rate == 1.0
        assert note.mean_abs_cents_error == pytest.approx(1200.0, abs=25.0)
        assert report.aggregate.octave_error_rate == 1.0

    def test_stereo_downmix_keeps_pitch(self, tmp_path: Path) -> None:
        manifest_path = small_manifest(tmp_path, stereo=True)

        report = evaluate_manifest(load_manifest(manifest_path), manifest_path)

        assert report.recordings[0].channels == 2
        assert report.aggregate.octave_error_rate == 0.0
        assert report.aggregate.mean_abs_cents_error is not None
        assert report.aggregate.mean_abs_cents_error <= 15.0

    def test_vibrato_extent_and_center(self, tmp_path: Path) -> None:
        vibrato = synthesize_note(
            440.0, 2.0, SAMPLE_RATE, vibrato_depth_cents=50.0, vibrato_rate_hz=5.5
        )
        write_samples(tmp_path / "recordings" / "vibrato.wav", vibrato)
        manifest_path = write_manifest(
            tmp_path / "manifests" / "vibrato.json",
            [
                {
                    "id": "vibrato",
                    "path": "../recordings/vibrato.wav",
                    "notes": [
                        {
                            "start_seconds": 0.1,
                            "end_seconds": 1.9,
                            "frequency_hz": 440.0,
                            "label": "A4-vibrato",
                            "kind": "vibrato",
                            "vibrato_depth_cents": 50.0,
                            "vibrato_rate_hz": 5.5,
                        }
                    ],
                }
            ],
        )

        report = evaluate_manifest(load_manifest(manifest_path), manifest_path)

        note = report.recordings[0].notes[0]
        assert note.voiced_rate >= 0.9
        assert note.vibrato_center_error_cents is not None
        assert abs(note.vibrato_center_error_cents) <= 20.0
        assert note.vibrato_extent_cents is not None
        # A janela de análise (~93 ms) amortece o vibrato: 50 cents aparecem ~30.
        assert 20.0 <= note.vibrato_extent_cents <= 45.0
        assert note.onset_settle_seconds is None

    def test_glissando_between_notes_has_no_octave_jump(self, tmp_path: Path) -> None:
        a3 = synthesize_note(220.0, 1.2, SAMPLE_RATE)
        glide = synthesize_glissando(220.0, 440.0, 0.4, SAMPLE_RATE)
        a4 = synthesize_note(440.0, 1.2, SAMPLE_RATE)
        write_samples(
            tmp_path / "recordings" / "legato.wav",
            np.concatenate([a3, glide, a4]),
        )
        manifest_path = write_manifest(
            tmp_path / "manifests" / "legato.json",
            [
                {
                    "id": "legato",
                    "path": "../recordings/legato.wav",
                    "notes": [
                        sustained_note(0.0, 1.2, 220.0, "A3"),
                        sustained_note(1.6, 2.8, 440.0, "A4"),
                    ],
                }
            ],
        )

        report = evaluate_manifest(load_manifest(manifest_path), manifest_path)

        gap = report.recordings[0].gaps[0]
        assert gap.frame_count > 0
        assert gap.octave_jumps == 0
        assert report.aggregate.octave_error_rate == 0.0

    def test_note_window_without_frames_raises(self, tmp_path: Path) -> None:
        write_sine(tmp_path / "recordings" / "short.wav", 440.0, 0.01)
        manifest_path = write_manifest(
            tmp_path / "manifests" / "short.json",
            [
                {
                    "id": "short",
                    "path": "../recordings/short.wav",
                    "notes": [sustained_note(0.0, 0.005, 440.0, "A4")],
                }
            ],
        )

        with pytest.raises(ValueError, match="janela sem frames"):
            evaluate_manifest(load_manifest(manifest_path), manifest_path)

    def test_qualitative_recording_has_no_note_metrics(self, tmp_path: Path) -> None:
        write_sine(tmp_path / "recordings" / "tone.wav", 220.0, 1.0)
        manifest_path = write_manifest(
            tmp_path / "manifests" / "tone.json",
            [{"id": "tone", "path": "../recordings/tone.wav", "notes": []}],
        )

        report = evaluate_manifest(load_manifest(manifest_path), manifest_path)

        recording = report.recordings[0]
        assert recording.notes == ()
        assert recording.total_frames > 0
        assert recording.voiced_rate >= 0.9
        assert recording.median_f0_hz == pytest.approx(220.0, rel=0.05)
        assert report.aggregate.notes_evaluated == 0


class TestReportAndCli:
    def test_markdown_contains_summary_tables(self, tmp_path: Path) -> None:
        manifest_path = small_manifest(tmp_path)
        report = evaluate_manifest(load_manifest(manifest_path), manifest_path)

        markdown = report_to_markdown(report)

        assert "Erro médio absoluto" in markdown
        assert "## Resultados por nota" in markdown
        assert "## Transições" in markdown
        assert "Confiança de vozeamento não é probabilidade de acerto" in markdown

    def test_json_roundtrip(self, tmp_path: Path) -> None:
        manifest_path = small_manifest(tmp_path)
        report = evaluate_manifest(load_manifest(manifest_path), manifest_path)

        payload = json.loads(report_to_json(report))

        assert payload["aggregate"]["notes_evaluated"] == 2
        assert payload["config"]["fmax_hz"] == 1000.0
        assert payload["recordings"][0]["notes"][0]["label"] == "A3"

    def test_cli_writes_outputs(self, tmp_path: Path) -> None:
        manifest_path = small_manifest(tmp_path)
        json_out = tmp_path / "results" / "small.json"
        markdown_out = tmp_path / "results" / "small.md"

        exit_code = cli.main(
            [
                "--manifest",
                str(manifest_path),
                "--json",
                str(json_out),
                "--markdown",
                str(markdown_out),
                "--quiet",
            ]
        )

        assert exit_code == 0
        assert json_out.exists()
        assert markdown_out.exists()
        payload = json.loads(json_out.read_text(encoding="utf-8"))
        assert payload["aggregate"]["notes_evaluated"] == 2

    def test_cli_overrides_fmax(self, tmp_path: Path) -> None:
        manifest_path = small_manifest(tmp_path)
        json_out = tmp_path / "results" / "extended.json"

        exit_code = cli.main(
            [
                "--manifest",
                str(manifest_path),
                "--json",
                str(json_out),
                "--fmax",
                "1200",
                "--quiet",
            ]
        )

        assert exit_code == 0
        payload = json.loads(json_out.read_text(encoding="utf-8"))
        assert payload["config"]["fmax_hz"] == 1200.0
