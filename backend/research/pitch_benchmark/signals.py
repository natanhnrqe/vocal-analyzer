"""Geração determinística dos sinais sintéticos do benchmark.

Todos os detectores recebem o **mesmo array** para cada caso: os sinais são
gerados uma única vez em :func:`build_cases` e reutilizados. Nada aqui depende
do frontend, de arquivos de áudio ou de rede.

Os sinais "voz-like" são pilhas harmônicas com decaimento ``1/n`` (até 8
harmônicos) e fade de 20 ms. Eles exercitam a ambiguidade de oitava, mas **não**
substituem voz cantada real.
"""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np

from research.pitch_benchmark.models import Segment, SegmentKind, TestCase

DEFAULT_SAMPLE_RATE_HZ = 24000
FADE_SECONDS = 0.02
GUARD_SECONDS = 0.05
HARMONIC_COUNT = 8


def _fade(length: int, sample_rate_hz: int) -> np.ndarray:
    fade = min(round(FADE_SECONDS * sample_rate_hz), length // 2)
    envelope = np.ones(length, dtype=np.float64)
    if fade > 0:
        ramp = np.linspace(0.0, 1.0, fade)
        envelope[:fade] = ramp
        envelope[-fade:] = ramp[::-1]
    return envelope


def _integrated_phase(frequencies_hz: np.ndarray, sample_rate_hz: int) -> np.ndarray:
    return 2.0 * np.pi * np.cumsum(frequencies_hz) / sample_rate_hz


def harmonic_tone(
    frequency_hz: float,
    duration_seconds: float,
    sample_rate_hz: int = DEFAULT_SAMPLE_RATE_HZ,
    *,
    weights: Sequence[float] | None = None,
    amplitude: float = 0.5,
    vibrato_depth_cents: float = 0.0,
    vibrato_rate_hz: float = 5.5,
) -> np.ndarray:
    """Nota com harmônicos, opcionalmente com vibrato senoidal.

    ``weights[n]`` é o peso relativo do harmônico ``n + 1``. O padrão reproduce
    o decaimento ``1/n`` usado em ``evaluation/synthetic.py``.
    """
    if frequency_hz <= 0 or duration_seconds <= 0:
        raise ValueError("frequency_hz e duration_seconds devem ser positivos.")
    if amplitude <= 0:
        raise ValueError("amplitude deve ser positiva.")

    length = max(1, round(duration_seconds * sample_rate_hz))
    time = np.arange(length) / sample_rate_hz
    if vibrato_depth_cents > 0:
        factor = 2.0 ** (
            vibrato_depth_cents * np.sin(2.0 * np.pi * vibrato_rate_hz * time) / 1200.0
        )
        instantaneous = np.full(length, frequency_hz) * factor
    else:
        instantaneous = np.full(length, frequency_hz)

    phase = _integrated_phase(instantaneous, sample_rate_hz)
    if weights is None:
        coefficients = [1.0 / (index + 1) for index in range(HARMONIC_COUNT)]
    else:
        coefficients = [float(value) for value in weights]
    signal = np.zeros(length, dtype=np.float64)
    for index, coefficient in enumerate(coefficients):
        harmonic = index + 1
        signal += coefficient * np.sin(harmonic * phase)
    return amplitude * signal * _fade(length, sample_rate_hz)


def glissando(
    start_hz: float,
    end_hz: float,
    duration_seconds: float,
    sample_rate_hz: int = DEFAULT_SAMPLE_RATE_HZ,
    *,
    amplitude: float = 0.5,
) -> np.ndarray:
    """Transição exponencial (cents lineares) entre duas frequências."""
    if start_hz <= 0 or end_hz <= 0 or duration_seconds <= 0:
        raise ValueError("Frequências e duração do glissando devem ser positivas.")

    length = max(1, round(duration_seconds * sample_rate_hz))
    progress = np.arange(length) / max(1, length - 1)
    instantaneous = start_hz * (end_hz / start_hz) ** progress
    phase = _integrated_phase(instantaneous, sample_rate_hz)
    signal = np.zeros(length, dtype=np.float64)
    for index in range(HARMONIC_COUNT):
        harmonic = index + 1
        signal += (1.0 / harmonic) * np.sin(harmonic * phase)
    return amplitude * signal * _fade(length, sample_rate_hz)


def white_noise(
    duration_seconds: float,
    sample_rate_hz: int = DEFAULT_SAMPLE_RATE_HZ,
    *,
    dbfs: float = -40.0,
    seed: int = 1,
) -> np.ndarray:
    """Ruído uniforme com RMS exato em dBFS."""
    if duration_seconds <= 0:
        raise ValueError("duration_seconds deve ser positivo.")
    length = max(1, round(duration_seconds * sample_rate_hz))
    random = np.random.default_rng(seed)
    noise = random.uniform(-1.0, 1.0, length)
    rms = float(np.sqrt(np.mean(noise * noise)))
    return noise * (10.0 ** (dbfs / 20.0) / rms)


def modulated_noise(
    duration_seconds: float,
    sample_rate_hz: int = DEFAULT_SAMPLE_RATE_HZ,
    *,
    mean_dbfs: float = -50.0,
    depth_db: float = 10.0,
    modulation_hz: float = 0.8,
    seed: int = 2,
) -> np.ndarray:
    """Ruído com envelope senoidal de amplitude, sem periodicidade de F0."""
    noise = white_noise(duration_seconds, sample_rate_hz, dbfs=0.0, seed=seed)
    time = np.arange(noise.size) / sample_rate_hz
    envelope_db = depth_db * np.sin(2.0 * np.pi * modulation_hz * time)
    return noise * (10.0 ** ((mean_dbfs + envelope_db) / 20.0))


def concat(*parts: np.ndarray) -> np.ndarray:
    return np.concatenate([np.asarray(part, dtype=np.float64) for part in parts])


def _tone_case(
    name: str,
    description: str,
    frequency_hz: float,
    duration_seconds: float,
    sample_rate_hz: int,
    *,
    category: str = "tone",
    weights: Sequence[float] | None = None,
    amplitude: float = 0.5,
    kind: SegmentKind = "pitch",
) -> TestCase:
    margin = GUARD_SECONDS
    return TestCase(
        name=name,
        description=description,
        category=category,
        samples=harmonic_tone(
            frequency_hz,
            duration_seconds,
            sample_rate_hz,
            weights=weights,
            amplitude=amplitude,
        ),
        sample_rate_hz=sample_rate_hz,
        segments=(
            Segment(
                start_seconds=margin,
                end_seconds=duration_seconds - margin,
                kind=kind,
                reference_hz=frequency_hz,
                event_seconds=0.0,
            ),
        ),
    )


def _noise_case(
    name: str,
    description: str,
    duration_seconds: float,
    sample_rate_hz: int,
    *,
    dbfs: float,
    seed: int,
    start_seconds: float,
) -> TestCase:
    return TestCase(
        name=name,
        description=description,
        category="noise",
        samples=white_noise(duration_seconds, sample_rate_hz, dbfs=dbfs, seed=seed),
        sample_rate_hz=sample_rate_hz,
        segments=(
            Segment(
                start_seconds=start_seconds,
                end_seconds=duration_seconds - GUARD_SECONDS,
                kind="nonperiodic",
                event_seconds=0.0,
            ),
        ),
    )


def build_cases(sample_rate_hz: int = DEFAULT_SAMPLE_RATE_HZ) -> list[TestCase]:
    """Constrói a matriz de casos na ordem em que aparece no relatório."""
    rate = sample_rate_hz
    cases: list[TestCase] = []

    cases.append(
        TestCase(
            name="silence_digital",
            description="Zeros exatos por 1,5 s; deve ser silêncio, nunca nota.",
            category="silence",
            samples=np.zeros(round(1.5 * rate), dtype=np.float64),
            sample_rate_hz=rate,
            segments=(Segment(0.0, 1.5, "silence"),),
        )
    )

    cases.append(
        _noise_case(
            "noise_white_40",
            "Ruído branco constante a -40 dBFS; avaliação após 1 s de adaptação.",
            2.0,
            rate,
            dbfs=-40.0,
            seed=10,
            start_seconds=1.0,
        )
    )
    cases.append(
        _noise_case(
            "noise_white_60",
            "Ruído branco constante a -60 dBFS; avaliação após 1 s de adaptação.",
            2.0,
            rate,
            dbfs=-60.0,
            seed=11,
            start_seconds=1.0,
        )
    )

    variable = modulated_noise(3.0, rate, mean_dbfs=-50.0, depth_db=10.0, seed=12)
    cases.append(
        TestCase(
            name="noise_variable",
            description="Ruído com envelope de ±10 dB a 0,8 Hz; não tem F0.",
            category="noise",
            samples=variable,
            sample_rate_hz=rate,
            segments=(Segment(1.0, 2.95, "nonperiodic", event_seconds=0.0),),
        )
    )

    burst = white_noise(0.5, rate, dbfs=-30.0, seed=13)
    cases.append(
        TestCase(
            name="nonperiodic_burst",
            description="Ruído audível de 0,5 s a -30 dBFS; não é nota.",
            category="noise",
            samples=burst,
            sample_rate_hz=rate,
            segments=(Segment(0.05, 0.45, "nonperiodic", event_seconds=0.0),),
        )
    )

    for label, frequency in (
        ("tone_pure_65", 65.0),
        ("tone_pure_220", 220.0),
        ("tone_pure_440", 440.0),
        ("tone_pure_880", 880.0),
        ("tone_pure_988", 987.77),
    ):
        cases.append(
            _tone_case(
                label,
                f"Tom puro de {frequency:.2f} Hz por 1,5 s.",
                frequency,
                1.5,
                rate,
                weights=(1.0,),
            )
        )

    cases.append(
        _tone_case(
            "tone_above_fmax_1046",
            "Tom puro de 1046,50 Hz com fmax de 1000 Hz: deve ser rejeitado.",
            1046.5,
            1.5,
            rate,
            category="range",
            weights=(1.0,),
            kind="out_of_range",
        )
    )

    for label, frequency in (("harmonic_110", 110.0), ("harmonic_220", 220.0)):
        cases.append(
            _tone_case(
                label,
                f"Nota 'voz-like' de {frequency:.2f} Hz com 8 harmônicos (1/n).",
                frequency,
                1.5,
                rate,
                category="voice",
            )
        )

    cases.append(
        _tone_case(
            "weak_fundamental_220",
            "F0 de 220 Hz com fundamental fraca (0,2) e 2º harmônico forte (0,8).",
            220.0,
            1.5,
            rate,
            category="voice",
            weights=(0.2, 0.8, 0.1),
        )
    )
    cases.append(
        _tone_case(
            "very_weak_fundamental_220",
            "F0 de 220 Hz com fundamental muito fraca (0,1) e 2º harmônico (0,9).",
            220.0,
            1.5,
            rate,
            category="voice",
            weights=(0.1, 0.9),
        )
    )

    voice = harmonic_tone(220.0, 2.0, rate, weights=(0.22, 0.31, 0.09), amplitude=0.05)
    noise = white_noise(2.0, rate, dbfs=-60.0, seed=20)
    cases.append(
        TestCase(
            name="voice_over_noise_220",
            description="Nota de 220 Hz a -30 dBFS com ruído branco a -60 dBFS.",
            category="voice",
            samples=voice + noise,
            sample_rate_hz=rate,
            segments=(Segment(0.2, 1.95, "pitch", reference_hz=220.0, event_seconds=0.0),),
        )
    )

    quiet_voice = harmonic_tone(220.0, 2.0, rate, weights=(0.22, 0.31, 0.09), amplitude=0.005)
    quiet_noise = white_noise(2.0, rate, dbfs=-70.0, seed=21)
    cases.append(
        TestCase(
            name="low_intensity_220",
            description="Nota de 220 Hz a ~-46 dBFS com ruído a -70 dBFS.",
            category="voice",
            samples=quiet_voice + quiet_noise,
            sample_rate_hz=rate,
            segments=(Segment(0.2, 1.95, "pitch", reference_hz=220.0, event_seconds=0.0),),
        )
    )

    vibrato = harmonic_tone(
        440.0,
        3.0,
        rate,
        vibrato_depth_cents=50.0,
        vibrato_rate_hz=5.5,
    )
    cases.append(
        TestCase(
            name="vibrato_a4",
            description="A4 (440 Hz) com vibrato de 50 cents a 5,5 Hz por 3 s.",
            category="voice",
            samples=vibrato,
            sample_rate_hz=rate,
            segments=(
                Segment(
                    0.2,
                    2.8,
                    "pitch",
                    reference_hz=440.0,
                    contour="vibrato",
                    vibrato_depth_cents=50.0,
                    vibrato_rate_hz=5.5,
                    event_seconds=0.0,
                    contour_seconds=3.0,
                ),
            ),
        )
    )

    glide = glissando(220.0, 440.0, 1.0, rate)
    cases.append(
        TestCase(
            name="glissando_a3_a4",
            description="Glissando de 220 Hz a 440 Hz em 1 s (1200 cents/s).",
            category="transition",
            samples=glide,
            sample_rate_hz=rate,
            segments=(
                Segment(
                    0.05,
                    0.95,
                    "pitch",
                    reference_hz=220.0,
                    contour="glissando",
                    end_reference_hz=440.0,
                    event_seconds=0.0,
                    contour_seconds=1.0,
                ),
            ),
        )
    )

    first = harmonic_tone(220.0, 0.8, rate)
    second = harmonic_tone(440.0, 0.8, rate)
    cases.append(
        TestCase(
            name="step_octave_220_440",
            description="Mudança real de oitava: 220 Hz por 0,8 s e 440 Hz por 0,8 s.",
            category="transition",
            samples=concat(first, second),
            sample_rate_hz=rate,
            segments=(
                Segment(0.05, 0.75, "pitch", reference_hz=220.0, event_seconds=0.0),
                Segment(0.85, 1.55, "pitch", reference_hz=440.0, event_seconds=0.8),
            ),
        )
    )

    return cases
