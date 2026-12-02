"""Modelos da PoC: enquadramento, casos, segmentos e saídas por quadro.

Convenções:

- Tempo em segundos, relativo ao início do sinal.
- Frequência em hertz.
- ``state`` segue o contrato do monitor ao vivo: ``tracking`` (pitch
  apresentado), ``quiet`` (silêncio nativo) e ``uncertain`` (energia presente
  sem pitch confiável). Para detectores que só expõem voz/não voz, o mapeamento
  está documentado no adaptador.
"""

from __future__ import annotations

import itertools
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import ClassVar, Literal, Protocol

import numpy as np

State = Literal["tracking", "quiet", "uncertain"]
SegmentKind = Literal["pitch", "silence", "nonperiodic", "out_of_range"]
Contour = Literal["constant", "vibrato", "glissando"]

#: Tolerância de afinação usada nas métricas de acerto.
TUNING_TOLERANCE_CENTS = 50.0


@dataclass(frozen=True, slots=True)
class Framing:
    """Janela e passo de análise em segundos, resolvidos para cada taxa.

    Os valores são os do monitor ao vivo: janela de 48 ms e hop de 12 ms. A
    janela em amostras é arredondada, então a duração efetiva pode variar
    alguns microssegundos entre 22.050 Hz e 24.000 Hz.
    """

    sample_rate_hz: int
    window_seconds: float = 0.048
    hop_seconds: float = 0.012

    def __post_init__(self) -> None:
        if self.sample_rate_hz <= 0:
            raise ValueError("sample_rate_hz deve ser positivo.")
        if self.window_seconds <= 0 or self.hop_seconds <= 0:
            raise ValueError("window_seconds e hop_seconds devem ser positivos.")
        if self.hop_seconds > self.window_seconds:
            raise ValueError("hop_seconds não pode ser maior que window_seconds.")
        if self.window_samples < 2:
            raise ValueError("A janela precisa ter pelo menos 2 amostras.")

    @property
    def window_samples(self) -> int:
        return max(1, round(self.sample_rate_hz * self.window_seconds))

    @property
    def hop_samples(self) -> int:
        return max(1, round(self.sample_rate_hz * self.hop_seconds))

    @property
    def window_ms(self) -> float:
        return 1000.0 * self.window_samples / self.sample_rate_hz

    @property
    def hop_ms(self) -> float:
        return 1000.0 * self.hop_samples / self.sample_rate_hz

    def frame_starts(self, sample_count: int) -> range:
        last = sample_count - self.window_samples
        if last < 0:
            return range(0)
        return range(0, last + 1, self.hop_samples)

    def center_seconds(self, start_sample: int) -> float:
        return (start_sample + self.window_samples / 2.0) / self.sample_rate_hz


@dataclass(frozen=True, slots=True)
class Segment:
    """Trecho com expectativa conhecida.

    ``event_seconds`` é o instante musical do evento (início da nota, mudança
    de nota) e pode ser anterior ao início da janela avaliada, que exclui as
    bordas afetadas pelo fade e pela própria janela de análise. Para contornos,
    ``contour_seconds`` é a duração total do gesto a partir de
    ``event_seconds``; a referência é calculada no tempo absoluto do sinal para
    não deslocar a fase do vibrato nem a inclinação do glissando.
    """

    start_seconds: float
    end_seconds: float
    kind: SegmentKind
    reference_hz: float | None = None
    contour: Contour = "constant"
    vibrato_depth_cents: float = 0.0
    vibrato_rate_hz: float = 0.0
    end_reference_hz: float | None = None
    event_seconds: float | None = None
    contour_seconds: float | None = None

    def __post_init__(self) -> None:
        if not self.end_seconds > self.start_seconds:
            raise ValueError("Segmento precisa ter duração positiva.")
        if self.start_seconds < 0:
            raise ValueError("Segmento não pode começar antes de zero.")
        if self.kind == "pitch":
            if self.reference_hz is None or self.reference_hz <= 0:
                raise ValueError("Segmento de pitch exige reference_hz positivo.")
            if self.contour == "vibrato" and (
                self.vibrato_depth_cents < 0 or self.vibrato_rate_hz <= 0
            ):
                raise ValueError("Vibrato exige profundidade >= 0 e taxa positiva.")
            if self.contour == "glissando" and (
                self.end_reference_hz is None or self.end_reference_hz <= 0
            ):
                raise ValueError("Glissando exige end_reference_hz positivo.")

    @property
    def duration_seconds(self) -> float:
        return self.end_seconds - self.start_seconds

    @property
    def event_time(self) -> float:
        return self.start_seconds if self.event_seconds is None else self.event_seconds

    def reference_at(self, time_seconds: float) -> float | None:
        """F0 de referência no instante, ou ``None`` para trechos sem pitch."""
        if self.kind != "pitch" or self.reference_hz is None:
            return None
        if self.contour == "vibrato":
            phase = 2.0 * np.pi * self.vibrato_rate_hz * (time_seconds - self.event_time)
            factor = 2.0 ** (self.vibrato_depth_cents * np.sin(phase) / 1200.0)
            return float(self.reference_hz * factor)
        if (
            self.contour == "glissando"
            and self.end_reference_hz is not None
            and self.contour_seconds
        ):
            progress = (time_seconds - self.event_time) / self.contour_seconds
            progress = min(1.0, max(0.0, progress))
            ratio = self.end_reference_hz / self.reference_hz
            return float(self.reference_hz * ratio**progress)
        return self.reference_hz


@dataclass(frozen=True, slots=True)
class TestCase:
    """Sinal e referências de um cenário de teste."""

    #: Evita que o pytest tente coletar a classe como um teste.
    __test__: ClassVar[bool] = False

    name: str
    description: str
    category: str
    samples: np.ndarray
    sample_rate_hz: int
    segments: tuple[Segment, ...]

    def __post_init__(self) -> None:
        samples = np.asarray(self.samples)
        if samples.ndim != 1:
            raise ValueError("samples deve ser 1-D (mono).")
        if samples.size == 0:
            raise ValueError("samples não pode ser vazio.")
        if not np.all(np.isfinite(samples)):
            raise ValueError("samples não pode conter NaN ou infinito.")
        if self.sample_rate_hz <= 0:
            raise ValueError("sample_rate_hz deve ser positivo.")
        if not self.segments:
            raise ValueError("TestCase precisa de pelo menos um segmento.")
        duration = self.duration_seconds
        for segment in self.segments:
            if segment.end_seconds > duration + 1e-9:
                raise ValueError(f"Segmento {segment} ultrapassa a duração {duration:.3f}s.")
        ordered = sorted(self.segments, key=lambda item: item.start_seconds)
        for previous, current in itertools.pairwise(ordered):
            if current.start_seconds < previous.end_seconds - 1e-9:
                raise ValueError(f"Segmentos sobrepostos em {self.name}.")

    @property
    def duration_seconds(self) -> float:
        return float(self.samples.size) / self.sample_rate_hz


@dataclass(frozen=True, slots=True)
class FrameEstimate:
    """Saída de um detector para uma janela de análise."""

    index: int
    time_seconds: float
    frequency_hz: float | None
    confidence: float
    state: State
    compute_ms: float
    extra: Mapping[str, float] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class DetectorInfo:
    """Metadados do adaptador, exibidos no relatório."""

    name: str
    engine: str
    method: str
    license: str
    causal: bool
    requires: str
    notes: str
    source: str


class Detector(Protocol):
    """Interface comum: o mesmo sinal e o mesmo enquadramento para todos."""

    @property
    def info(self) -> DetectorInfo: ...

    def analyze(
        self,
        signal: np.ndarray,
        sample_rate_hz: int,
        framing: Framing,
        *,
        fmin_hz: float,
        fmax_hz: float,
    ) -> list[FrameEstimate]: ...


class DetectorUnavailable(RuntimeError):
    """Dependência opcional ausente ou incompatível com o ambiente."""
