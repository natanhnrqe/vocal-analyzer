"""Métricas puras para avaliar estimativas de pitch.

Estas funções não dependem de Librosa, NumPy ou FastAPI: recebem frequências já
estimadas e referências conhecidas. Isso permite reutilizá-las com qualquer
estimador e em testes com sinais sintéticos.

Convenções:

- Frequências em Hz, finitas e positivas.
- Erros em cents são relativos à referência: ``1200 * log2(estimada / ref)``.
- Um erro de oitava é um desvio de ±12 semitons (múltiplo de 1200 cents) que
  não esteja dentro da tolerância de afinação.
"""

from __future__ import annotations

import math
from collections.abc import Iterable, Sequence

CENTS_PER_OCTAVE = 1200.0


def _validate_frequency(value: float, field: str) -> float:
    if not math.isfinite(value) or value <= 0:
        raise ValueError(f"{field} deve ser uma frequência finita e positiva.")
    return value


def absolute_frequency_error_hz(estimated_hz: float, reference_hz: float) -> float:
    """Retorna o erro absoluto em Hz entre estimativa e referência."""
    estimated = _validate_frequency(estimated_hz, "estimated_hz")
    reference = _validate_frequency(reference_hz, "reference_hz")
    return abs(estimated - reference)


def cents_error(estimated_hz: float, reference_hz: float) -> float:
    """Retorna o desvio em cents (com sinal) entre estimativa e referência.

    Valores positivos indicam que a estimativa está acima da referência.
    """
    estimated = _validate_frequency(estimated_hz, "estimated_hz")
    reference = _validate_frequency(reference_hz, "reference_hz")
    return CENTS_PER_OCTAVE * math.log2(estimated / reference)


def absolute_cents_error(estimated_hz: float, reference_hz: float) -> float:
    """Retorna o valor absoluto do desvio em cents."""
    return abs(cents_error(estimated_hz, reference_hz))


def voiced_frame_rate(voiced: Sequence[bool]) -> float:
    """Retorna a fração de frames com pitch detectado.

    Frames sem pitch (silêncio, ruído, consoantes) entram no denominador. Uma
    sequência vazia é rejeitada para não produzir uma taxa artificial.
    """
    if len(voiced) == 0:
        raise ValueError("voiced não pode ser vazio.")
    return sum(1 for value in voiced if value) / len(voiced)


def _paired_frequencies(
    estimated_hz: Sequence[float | None],
    reference_hz: Sequence[float | None],
) -> Iterable[tuple[float, float]]:
    if len(estimated_hz) != len(reference_hz):
        raise ValueError("As sequências devem ter o mesmo tamanho.")

    for estimated, reference in zip(estimated_hz, reference_hz, strict=True):
        if estimated is None or reference is None:
            continue
        yield (
            _validate_frequency(estimated, "estimated_hz"),
            _validate_frequency(reference, "reference_hz"),
        )


def mean_absolute_cents_error(
    estimated_hz: Sequence[float | None],
    reference_hz: Sequence[float | None],
) -> float:
    """Retorna a média dos erros absolutos em cents nos frames comparáveis.

    Frames sem estimativa ou sem referência são ignorados. Se não houver
    nenhum par comparável, levanta ``ValueError``.
    """
    errors = [
        abs(cents_error(estimated, reference))
        for estimated, reference in _paired_frequencies(estimated_hz, reference_hz)
    ]
    if not errors:
        raise ValueError("Não há frames comparáveis para calcular o erro em cents.")
    return sum(errors) / len(errors)


def octave_error_rate(
    estimated_hz: Sequence[float | None],
    reference_hz: Sequence[float | None],
    *,
    tolerance_cents: float = 50.0,
) -> float:
    """Retorna a fração de frames com erro de oitava.

    Um frame é considerado erro de oitava quando o desvio é um múltiplo não
    nulo de 1200 cents (dentro de ``tolerance_cents``) e **não** está dentro da
    tolerância de afinação. Erros de quinta, terça etc. não contam como oitava.

    O denominador inclui apenas frames em que estimativa e referência existem.
    """
    if tolerance_cents < 0:
        raise ValueError("tolerance_cents não pode ser negativo.")

    pairs = list(_paired_frequencies(estimated_hz, reference_hz))
    if not pairs:
        raise ValueError("Não há frames comparáveis para calcular erro de oitava.")

    octave_errors = 0
    for estimated, reference in pairs:
        deviation = cents_error(estimated, reference)
        if abs(deviation) <= tolerance_cents:
            continue

        octaves = round(deviation / CENTS_PER_OCTAVE)
        if octaves != 0 and abs(deviation - octaves * CENTS_PER_OCTAVE) <= tolerance_cents:
            octave_errors += 1

    return octave_errors / len(pairs)
