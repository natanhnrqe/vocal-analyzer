"""Baixa amostras de fala humana real (LibriSpeech, via Librosa) e converte para WAV.

Uso (a partir de ``backend/``):

.. code-block:: console

    uv run python -m evaluation.fetch_librispeech

As amostras são fala (não canto sustentado) e servem apenas para checagem
qualitativa: taxa de vozeamento, saltos de oitava e confiança. Elas **não**
têm anotação de F0 e não substituem gravações de avaliação com referência.
Fonte: LibriSpeech (CC BY 4.0), distribuídas como exemplos do Librosa.
Os arquivos vão para ``evaluation/recordings`` e não são versionados.
"""

from __future__ import annotations

import argparse
from pathlib import Path

import librosa
import soundfile as sf

EXAMPLE_FILES: dict[str, str] = {
    "libri1": "libri1.wav",
    "libri2": "libri2.wav",
    "libri3": "libri3.wav",
}


def fetch(output_dir: Path, sample_rate_hz: int = 22050) -> list[Path]:
    """Baixa (uma vez) e converte as amostras para WAV mono."""
    output_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for example, file_name in EXAMPLE_FILES.items():
        target = output_dir / file_name
        if target.exists():
            written.append(target)
            continue
        source = librosa.ex(example)
        samples, sample_rate = librosa.load(source, sr=sample_rate_hz, mono=True)
        sf.write(target, samples, sample_rate, subtype="PCM_16")
        written.append(target)
    return written


def main(argv: list[str] | None = None) -> int:
    """CLI de download."""
    parser = argparse.ArgumentParser(description="Baixa amostras LibriSpeech para avaliação.")
    parser.add_argument(
        "--output",
        type=Path,
        default=Path("evaluation/recordings/librispeech"),
        help="Diretório de saída (padrão: evaluation/recordings/librispeech).",
    )
    parser.add_argument(
        "--sample-rate",
        type=int,
        default=22050,
        help="Taxa de amostragem de saída (padrão: 22050).",
    )
    arguments = parser.parse_args(argv)

    written = fetch(arguments.output, arguments.sample_rate)
    for path in written:
        print(path)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
