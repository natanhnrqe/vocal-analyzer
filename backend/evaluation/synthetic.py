"""Geração de gravações sintéticas de referência para avaliação.

Os sinais são empilhamentos harmônicos com decaimento ``1/n`` — "voz-like",
porém **não** são voz humana. Servem para validar o ambiente de avaliação e
quantificar o estimador com referências exatas; resultados em voz real exigem
gravações humanas (ver ``evaluation/README.md``).

Os arquivos gerados vão para ``evaluation/recordings`` e não são versionados.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import soundfile as sf

ANALYSIS_SAMPLE_RATE_HZ = 22050

# Empilhamento harmônico com decaimento 1/n, cobrindo 8 harmônicos.
_HARMONIC_COUNT = 8

_FADE_SECONDS = 0.02


def _envelope(length: int, sample_rate_hz: int) -> np.ndarray:
    fade = min(int(_FADE_SECONDS * sample_rate_hz), length // 2)
    envelope = np.ones(length)
    if fade > 0:
        ramp = np.linspace(0.0, 1.0, fade)
        envelope[:fade] = ramp
        envelope[-fade:] = ramp[::-1]
    return envelope


def _phase_from_frequencies(frequencies_hz: np.ndarray, sample_rate_hz: int) -> np.ndarray:
    return 2.0 * np.pi * np.cumsum(frequencies_hz) / sample_rate_hz


def synthesize_note(
    frequency_hz: float,
    duration_seconds: float,
    sample_rate_hz: int = ANALYSIS_SAMPLE_RATE_HZ,
    *,
    vibrato_depth_cents: float = 0.0,
    vibrato_rate_hz: float = 5.5,
    amplitude: float = 0.5,
) -> np.ndarray:
    """Gera uma nota sustentada (empilhamento harmônico) com vibrato opcional."""
    if frequency_hz <= 0:
        raise ValueError("frequency_hz deve ser positivo.")
    if duration_seconds <= 0:
        raise ValueError("duration_seconds deve ser positivo.")
    if vibrato_depth_cents < 0:
        raise ValueError("vibrato_depth_cents não pode ser negativo.")

    samples = np.arange(int(sample_rate_hz * duration_seconds)) / sample_rate_hz
    if vibrato_depth_cents > 0:
        factor = 2.0 ** (
            (vibrato_depth_cents * np.sin(2 * np.pi * vibrato_rate_hz * samples)) / 1200.0
        )
        instantaneous = frequency_hz * factor
    else:
        instantaneous = np.full_like(samples, frequency_hz)

    phase = _phase_from_frequencies(instantaneous, sample_rate_hz)
    harmonics = sum(
        (amplitude / harmonic) * np.sin(harmonic * phase)
        for harmonic in range(1, _HARMONIC_COUNT + 1)
    )
    return harmonics * _envelope(harmonics.size, sample_rate_hz)


def synthesize_glissando(
    start_hz: float,
    end_hz: float,
    duration_seconds: float,
    sample_rate_hz: int = ANALYSIS_SAMPLE_RATE_HZ,
    *,
    amplitude: float = 0.5,
) -> np.ndarray:
    """Gera uma transição contínua (glissando) entre duas frequências."""
    if start_hz <= 0 or end_hz <= 0:
        raise ValueError("frequências do glissando devem ser positivas.")
    if duration_seconds <= 0:
        raise ValueError("duration_seconds deve ser positivo.")

    samples = np.arange(int(sample_rate_hz * duration_seconds)) / sample_rate_hz
    progress = samples / duration_seconds
    instantaneous = start_hz * (end_hz / start_hz) ** progress
    phase = _phase_from_frequencies(instantaneous, sample_rate_hz)
    harmonics = sum(
        (amplitude / harmonic) * np.sin(harmonic * phase)
        for harmonic in range(1, _HARMONIC_COUNT + 1)
    )
    return harmonics * _envelope(harmonics.size, sample_rate_hz)


def write_wav(path: Path, samples: np.ndarray, sample_rate_hz: int) -> None:
    """Escreve um WAV (mono 1-D ou estéreo 2-D) em float64."""
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(path, samples, sample_rate_hz, subtype="FLOAT")


def build_sustained_range(
    sample_rate_hz: int = ANALYSIS_SAMPLE_RATE_HZ,
    *,
    stereo: bool = False,
) -> tuple[np.ndarray, list[dict[str, object]]]:
    """Notas sustentadas nas regiões grave, média e aguda, com silêncios entre elas."""
    spec = [
        ("E2", 82.41),
        ("A2", 110.0),
        ("C3", 130.81),
        ("A3", 220.0),
        ("C4", 261.63),
        ("A4", 440.0),
        ("A5", 880.0),
        ("B5", 987.77),
        ("C6", 1046.5),
    ]
    duration = 2.0
    gap = 0.5

    chunks: list[np.ndarray] = []
    notes: list[dict[str, object]] = []
    cursor = 0.0
    for index, (label, frequency) in enumerate(spec):
        if index > 0:
            silence = np.zeros(int(sample_rate_hz * gap))
            chunks.append(silence)
            cursor += gap
        note = synthesize_note(frequency, duration, sample_rate_hz)
        chunks.append(note)
        notes.append(
            {
                "start_seconds": round(cursor, 4),
                "end_seconds": round(cursor + duration, 4),
                "frequency_hz": frequency,
                "label": label,
                "kind": "sustained",
            }
        )
        cursor += duration

    signal = np.concatenate(chunks)
    if stereo:
        signal = np.column_stack([signal, 0.8 * signal])
    return signal, notes


def build_vibrato_a4(
    sample_rate_hz: int = ANALYSIS_SAMPLE_RATE_HZ,
) -> tuple[np.ndarray, list[dict[str, object]]]:
    """Nota A4 com vibrato de 50 cents a 5,5 Hz."""
    duration = 3.0
    signal = synthesize_note(
        440.0, duration, sample_rate_hz, vibrato_depth_cents=50.0, vibrato_rate_hz=5.5
    )
    notes = [
        {
            "start_seconds": 0.0,
            "end_seconds": round(duration, 4),
            "frequency_hz": 440.0,
            "label": "A4-vibrato",
            "kind": "vibrato",
            "vibrato_depth_cents": 50.0,
            "vibrato_rate_hz": 5.5,
        }
    ]
    return signal, notes


def build_transition_a3_a4(
    sample_rate_hz: int = ANALYSIS_SAMPLE_RATE_HZ,
) -> tuple[np.ndarray, list[dict[str, object]]]:
    """A3 sustentado, glissando de 0,5 s e A4 sustentado (transição legato)."""
    sustained = 1.5
    glide = 0.5

    a3 = synthesize_note(220.0, sustained, sample_rate_hz)
    transition = synthesize_glissando(220.0, 440.0, glide, sample_rate_hz)
    a4 = synthesize_note(440.0, sustained, sample_rate_hz)
    signal = np.concatenate([a3, transition, a4])

    notes = [
        {
            "start_seconds": 0.0,
            "end_seconds": round(sustained, 4),
            "frequency_hz": 220.0,
            "label": "A3",
            "kind": "sustained",
        },
        {
            "start_seconds": round(sustained + glide, 4),
            "end_seconds": round(2 * sustained + glide, 4),
            "frequency_hz": 440.0,
            "label": "A4",
            "kind": "sustained",
        },
    ]
    return signal, notes


def build_standard_dataset(
    recordings_dir: Path,
    manifest_path: Path,
    sample_rate_hz: int = ANALYSIS_SAMPLE_RATE_HZ,
) -> Path:
    """Gera as quatro gravações sintéticas e o manifesto correspondente."""
    specs: list[tuple[str, str, str, np.ndarray, list[dict[str, object]]]] = []

    mono, notes = build_sustained_range(sample_rate_hz, stereo=False)
    specs.append(
        (
            "sustained_range_mono.wav",
            "sustained-range-mono",
            "E2-C6 sustentados, mono; regiões grave, média e aguda.",
            mono,
            notes,
        )
    )

    stereo, notes = build_sustained_range(sample_rate_hz, stereo=True)
    specs.append(
        (
            "sustained_range_stereo.wav",
            "sustained-range-stereo",
            "Mesmas notas em estéreo (canal direito a 80%); valida o downmix.",
            stereo,
            notes,
        )
    )

    vibrato, notes = build_vibrato_a4(sample_rate_hz)
    specs.append(
        (
            "vibrato_a4.wav",
            "vibrato-a4",
            "A4 com vibrato de 50 cents a 5,5 Hz.",
            vibrato,
            notes,
        )
    )

    transition, notes = build_transition_a3_a4(sample_rate_hz)
    specs.append(
        (
            "transitions_a3_a4.wav",
            "transitions-a3-a4",
            "A3 -> glissando de 0,5 s -> A4; a janela do glissando fica entre as notas.",
            transition,
            notes,
        )
    )

    manifest_recordings: list[dict[str, object]] = []
    for file_name, recording_id, description, signal, notes in specs:
        write_wav(recordings_dir / file_name, signal, sample_rate_hz)
        manifest_recordings.append(
            {
                "id": recording_id,
                "path": f"../recordings/{recordings_dir.name}/{file_name}",
                "description": description,
                "notes": notes,
            }
        )

    manifest = {
        "schema_version": 1,
        "analysis_sample_rate_hz": sample_rate_hz,
        "recordings": manifest_recordings,
    }
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    return manifest_path


def main(argv: list[str] | None = None) -> int:
    """CLI: ``python -m evaluation.synthetic --recordings-dir ... --manifest ...``."""
    parser = argparse.ArgumentParser(
        description="Gera gravações sintéticas de referência para avaliação de pitch."
    )
    parser.add_argument(
        "--recordings-dir",
        type=Path,
        default=Path("evaluation/recordings/synthetic"),
        help="Diretório de saída dos WAVs (padrão: evaluation/recordings/synthetic).",
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        default=Path("evaluation/manifests/synthetic.json"),
        help="Arquivo de manifesto a escrever (padrão: evaluation/manifests/synthetic.json).",
    )
    parser.add_argument(
        "--sample-rate",
        type=int,
        default=ANALYSIS_SAMPLE_RATE_HZ,
        help="Taxa de amostragem (padrão: 22050).",
    )
    arguments = parser.parse_args(argv)

    manifest = build_standard_dataset(
        arguments.recordings_dir, arguments.manifest, arguments.sample_rate
    )
    print(f"Manifesto: {manifest}")
    print(f"Gravações: {arguments.recordings_dir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
