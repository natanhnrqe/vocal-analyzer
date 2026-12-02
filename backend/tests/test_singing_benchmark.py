"""Testes da avaliação de canto real fornecida pelo usuário.

A gravação não é versionada (fica em ``evaluation/recordings/``). Quando ela
não está presente, os testes são pulados de forma explícita; a anotação JSON
versionada continua sendo validada.
"""

from __future__ import annotations

from pathlib import Path

import pytest
import soundfile as sf

from research.pitch_benchmark.real_audio import (
    SingingAnnotation,
    SingingDetectorMetrics,
    SingingReport,
    render_markdown,
    run_singing,
)

BACKEND = Path(__file__).resolve().parents[1]
ANNOTATION_PATH = BACKEND / "research/pitch_benchmark/data/singing_annotations.json"
ANNOTATION = SingingAnnotation.from_json(ANNOTATION_PATH)
AUDIO_PATH = ANNOTATION.resolve_audio(BACKEND)
DETECTORS = (
    "frontend-yin",
    "frontend-live",
    "aubio-yin",
    "praat-ac",
    "librosa-pyin",
)

pytestmark = pytest.mark.skipif(
    not AUDIO_PATH.exists(),
    reason=f"gravação real não encontrada em {AUDIO_PATH} (não versionada)",
)


@pytest.fixture(scope="module")
def report() -> SingingReport:
    return run_singing(AUDIO_PATH, ANNOTATION, detectors=DETECTORS)


def _metric(report: SingingReport, name: str) -> SingingDetectorMetrics:
    for item in report.detectors:
        if item.detector == name:
            return item
    pytest.skip(f"detector {name} indisponível neste ambiente")
    raise AssertionError("inalcançável")


def test_annotation_is_consistent() -> None:
    assert len(ANNOTATION.notes) >= 20
    assert ANNOTATION.notes == tuple(sorted(ANNOTATION.notes, key=lambda note: note.start_seconds))
    for note in ANNOTATION.notes:
        assert note.end_seconds > note.start_seconds
        assert note.start_seconds >= 0.0
        assert note.end_seconds <= ANNOTATION.duration_seconds + 1e-6
        assert ANNOTATION.fmin_hz <= note.reference_hz <= ANNOTATION.fmax_hz

    starts = [window[0] for window in ANNOTATION.silence_windows]
    assert starts == sorted(starts)
    assert all(end > start for start, end in ANNOTATION.silence_windows)
    assert ANNOTATION.energy_onsets == tuple(sorted(ANNOTATION.energy_onsets))
    assert ANNOTATION.range_hz[0] < ANNOTATION.range_hz[1]


def test_annotation_matches_audio() -> None:
    info = sf.info(AUDIO_PATH)
    assert info.samplerate == 44100
    assert info.channels == 1
    assert abs(info.duration - ANNOTATION.duration_seconds) < 0.05
    assert info.duration > 27.0


@pytest.mark.parametrize("name", ["frontend-yin", "frontend-live"])
def test_frontend_rejects_silence(report: SingingReport, name: str) -> None:
    metric = _metric(report, name)
    assert metric.silence_frames > 100
    assert metric.silence_tracking_rate <= 1.0


@pytest.mark.parametrize("name", ["frontend-yin", "frontend-live"])
def test_frontend_stays_in_range(report: SingingReport, name: str) -> None:
    metric = _metric(report, name)
    assert metric.out_of_range_rate <= 0.1
    assert metric.max_frequency_hz is not None
    assert metric.max_frequency_hz <= ANNOTATION.fmax_hz + 0.5


@pytest.mark.parametrize("name", ["frontend-yin", "frontend-live"])
def test_frontend_tracks_annotated_notes(report: SingingReport, name: str) -> None:
    metric = _metric(report, name)
    assert metric.note_tracking_rate >= 90.0
    assert metric.median_abs_note_error_cents is not None
    assert metric.median_abs_note_error_cents <= 10.0
    assert metric.p95_abs_note_error_cents is not None
    assert metric.p95_abs_note_error_cents <= 25.0


def test_frontend_onset_latency(report: SingingReport) -> None:
    latencies = report.onset_latencies_seconds
    assert len(latencies) == len(ANNOTATION.energy_onsets)
    assert min(latencies) >= 0.0
    assert max(latencies) <= 0.40


def test_tracker_adds_one_hop_of_delay(report: SingingReport) -> None:
    assert report.tracker_lag_frames is not None
    assert abs(report.tracker_lag_frames) <= 1
    assert report.tracker_lag_ms is not None
    assert abs(report.tracker_lag_ms) <= 12.0
    assert report.tracker_lag_mae_cents is not None
    assert report.tracker_lag_mae_cents <= 2.0


def test_tracker_does_not_degrade_note_accuracy(report: SingingReport) -> None:
    raw = _metric(report, "frontend-yin")
    live = _metric(report, "frontend-live")
    assert raw.p95_abs_note_error_cents is not None
    assert live.p95_abs_note_error_cents is not None
    assert live.p95_abs_note_error_cents <= raw.p95_abs_note_error_cents + 5.0


def test_frontend_yin_octave_jumps_are_rare(report: SingingReport) -> None:
    raw = _metric(report, "frontend-yin")
    live = _metric(report, "frontend-live")
    assert raw.octave_jumps <= 2
    assert live.octave_jumps <= 1


@pytest.mark.xfail(
    strict=True,
    reason="period doubling no ataque: 4,93 s e 11,34 s emitem meio da nota",
)
@pytest.mark.parametrize("name", ["frontend-yin", "frontend-live"])
def test_frontend_has_no_onset_subharmonics(report: SingingReport, name: str) -> None:
    assert not _metric(report, name).onset_subharmonics


@pytest.mark.xfail(
    strict=True,
    reason="aubio não tem gate de silêncio/periodicidade no binding Python",
)
def test_aubio_rejects_silence(report: SingingReport) -> None:
    assert _metric(report, "aubio-yin").silence_tracking_rate <= 5.0


@pytest.mark.xfail(
    strict=True,
    reason="aubio não expõe fmin/fmax; a faixa só pode ser aplicada por fora",
)
def test_aubio_stays_in_range(report: SingingReport) -> None:
    assert _metric(report, "aubio-yin").out_of_range_rate <= 1.0


@pytest.mark.xfail(
    strict=True,
    reason="aubio escolhe subharmônicos e salta oitavas em voz real",
)
def test_aubio_has_no_octave_jumps(report: SingingReport) -> None:
    assert _metric(report, "aubio-yin").octave_jumps <= 5


@pytest.mark.xfail(
    strict=True,
    reason="Praat em janelas isoladas perde continuidade e aceita ruído periódico",
)
def test_praat_rejects_silence(report: SingingReport) -> None:
    assert _metric(report, "praat-ac").silence_tracking_rate <= 10.0


@pytest.mark.xfail(
    strict=True,
    reason="Praat em janelas isoladas produz muitos saltos de oitava",
)
def test_praat_has_no_octave_jumps(report: SingingReport) -> None:
    assert _metric(report, "praat-ac").octave_jumps <= 5


@pytest.mark.xfail(
    strict=True,
    reason="pYIN aceita o hum de 65-78 Hz do silêncio como voz",
)
def test_pyin_rejects_low_frequency_hum(report: SingingReport) -> None:
    assert _metric(report, "librosa-pyin").silence_tracking_rate <= 2.0


def test_pyin_has_no_octave_jumps(report: SingingReport) -> None:
    assert _metric(report, "librosa-pyin").octave_jumps <= 2


def test_report_is_serializable(report: SingingReport) -> None:
    payload = report.to_dict()
    assert payload["annotation"]["name"] == ANNOTATION.name
    assert payload["annotation"]["notes"] == len(ANNOTATION.notes)
    assert payload["tracker_lag_frames"] == 1
    detector_names = {item["detector"] for item in payload["detectors"]}
    assert {"frontend-yin", "frontend-live", "librosa-pyin"} <= detector_names
    markdown = render_markdown(report)
    assert "Cobertura das notas" in markdown
    assert "Subharmônicos de onset" in markdown
    assert "frontend-yin" in markdown
