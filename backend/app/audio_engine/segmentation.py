"""Segmentação musical de contornos de F0.

O módulo é puro: recebe ``PitchFrame`` já estimados e devolve ``NoteEvent``.
Não depende de Librosa, HTTP, FastAPI ou UI, então pode ser testado com
sequências sintéticas.

Ideia central
-------------
Uma nota não é "todo frame arredondado para o MIDI mais próximo". O contorno é
suavizado por mediana e um trecho só vira nota quando permanece estável por
tempo suficiente:

- **Vibrato** oscila em torno de um centro, mas o deslocamento líquido em uma
  janela maior que o período do vibrato é pequeno.
- **Glissando** tem deslocamento líquido contínuo; sem um patamar estável, não
  gera dezenas de notas artificiais.
- **Transições** produzem uma região instável entre dois patamares.
- **Interrupções curtas** de detecção são toleradas; silêncio longo e lacunas
  de captura quebram a sequência.
"""

from __future__ import annotations

import math
from bisect import bisect_left, bisect_right
from collections.abc import Sequence
from dataclasses import dataclass
from statistics import fmean, median
from typing import Final

from app.audio_engine.contracts import NoteEvent, PitchFrame
from app.audio_engine.notes import CENTS_PER_SEMITONE, frequency_to_midi

_TIME_EPSILON: Final = 1e-9
#: Janela longa o bastante para cobrir um ciclo completo de vibrato lento
#: (1,5-3 Hz). O deslocamento de meio ciclo, isolado pela janela curta, parece
#: uma mudança real de altura; a janela longa vê a volta ao centro.
_VIBRATO_WINDOW_SECONDS: Final = 0.6


@dataclass(frozen=True, slots=True)
class SegmentationConfig:
    """Parâmetros da segmentação, independentes do estimador de pitch.

    Os padrões foram escolhidos para voz cantada:

    - ``min_note_seconds=0.12``: descarta blips de ruído sem apagar notas
      musicais curtas. Também é a largura da janela curta de estabilidade que
      detecta notas breves entre notas longas (ver ``_stable_flags``).
    - ``smoothing_seconds=0.10``: mediana curta reduz jitter de frame sem
      borrar uma transição inteira.
    - ``drift_window_seconds=0.20``: janela curta, mantém o ataque responsivo. A
      estabilidade também é aceita por uma janela longa interna (0,60 s), que cobre
      um ciclo completo de vibrato lento (1,5-3 Hz); o deslocamento de meio ciclo,
      isolado pela janela curta, pareceria uma mudança real de altura.
    - ``max_drift_cents_per_second=150``: rejeita um glissando contínuo
      (≥ 2 semitons/s) como "nota estável", mas aceita vibrato. Um glide muito
      lento pode virar uma única nota; isso é preferível a dezenas de fragmentos.
    - ``max_spread_cents=120``: limita a dispersão do contorno suavizado na
      janela; vibrato suave cabe, uma varredura ampla não.
    - ``note_change_cents=100``: um semitom é a distância mínima para separar
      duas notas e também o raio de atribuição de frames a um centro.
    - ``max_interruption_seconds=0.06``: tolera cerca de cinco frames a 11,6 ms;
      silêncio ou lacuna mais longa quebra a nota.
    """

    min_note_seconds: float = 0.12
    min_note_samples: int = 3
    smoothing_seconds: float = 0.10
    drift_window_seconds: float = 0.20
    max_drift_cents_per_second: float = 150.0
    max_spread_cents: float = 120.0
    note_change_cents: float = 100.0
    max_interruption_seconds: float = 0.06

    def __post_init__(self) -> None:
        for name in (
            "min_note_seconds",
            "smoothing_seconds",
            "drift_window_seconds",
            "max_drift_cents_per_second",
            "max_spread_cents",
            "note_change_cents",
        ):
            value = getattr(self, name)
            if not math.isfinite(value) or value <= 0:
                raise ValueError(f"{name} deve ser finito e positivo.")
        if not math.isfinite(self.max_interruption_seconds) or self.max_interruption_seconds < 0:
            raise ValueError("max_interruption_seconds deve ser finito e não negativo.")
        if not isinstance(self.min_note_samples, int) or self.min_note_samples < 1:
            raise ValueError("min_note_samples deve ser um inteiro positivo.")
        if self.note_change_cents > CENTS_PER_SEMITONE:
            raise ValueError("note_change_cents não pode ultrapassar um semitom.")


@dataclass(frozen=True, slots=True)
class _Sample:
    time_seconds: float
    frequency_hz: float | None
    midi: float | None
    confidence: float
    reliable: bool
    hard_break: bool = False


@dataclass(slots=True)
class _Core:
    start_index: int
    end_index: int
    center_midi: float


def _to_samples(frames: Sequence[PitchFrame]) -> list[_Sample]:
    samples: list[_Sample] = []
    for frame in frames:
        reliable = frame.voiced and frame.frequency_hz is not None
        samples.append(
            _Sample(
                time_seconds=frame.time_seconds,
                frequency_hz=frame.frequency_hz if reliable else None,
                midi=frequency_to_midi(frame.frequency_hz) if reliable else None,
                confidence=frame.confidence,
                reliable=reliable,
            )
        )
    return samples


def _split_runs(samples: Sequence[_Sample], config: SegmentationConfig) -> list[list[_Sample]]:
    """Separa sequências contínuas, sem atravessar silêncio longo ou gap."""
    runs: list[list[_Sample]] = []
    current: list[_Sample] = []
    last_reliable: float | None = None

    def flush() -> None:
        nonlocal current, last_reliable
        if current:
            runs.append(current)
        current = []
        last_reliable = None

    for sample in samples:
        if sample.hard_break:
            flush()
            continue
        if sample.reliable:
            if (
                current
                and last_reliable is not None
                and sample.time_seconds - last_reliable
                > config.max_interruption_seconds + _TIME_EPSILON
            ):
                flush()
            current.append(sample)
            last_reliable = sample.time_seconds
        elif (
            current
            and last_reliable is not None
            and sample.time_seconds - last_reliable
            > config.max_interruption_seconds + _TIME_EPSILON
        ):
            flush()

    flush()
    return runs


def _window_indices(
    times: Sequence[float],
    index: int,
    width_seconds: float,
) -> tuple[int, int]:
    """Janela em torno de ``index``; nas bordas, desloca para manter contexto."""
    half = width_seconds / 2
    lo = bisect_left(times, times[index] - half)
    hi = bisect_right(times, times[index] + half)
    if times[hi - 1] - times[lo] < width_seconds * 0.6:
        if lo == 0:
            hi = bisect_right(times, times[0] + width_seconds)
        elif hi == len(times):
            lo = bisect_left(times, times[-1] - width_seconds)
    return lo, hi


def _median_smooth(times: Sequence[float], midis: Sequence[float], width: float) -> list[float]:
    smoothed: list[float] = []
    for index in range(len(times)):
        lo, hi = _window_indices(times, index, width)
        smoothed.append(median(midis[lo:hi]))
    return smoothed


def _stable_flags(
    times: Sequence[float],
    smoothed: Sequence[float],
    config: SegmentationConfig,
) -> list[bool]:
    def stable_at(index: int, width_seconds: float) -> bool:
        lo, hi = _window_indices(times, index, width_seconds)
        if hi - lo < 2:
            return False
        span = times[hi - 1] - times[lo]
        drift = (smoothed[hi - 1] - smoothed[lo]) * CENTS_PER_SEMITONE / span if span > 0 else 0.0
        spread = (max(smoothed[lo:hi]) - min(smoothed[lo:hi])) * CENTS_PER_SEMITONE
        return abs(drift) <= config.max_drift_cents_per_second and spread <= config.max_spread_cents

    flags: list[bool] = []
    for index in range(len(times)):
        # A janela curta mantém o ataque responsivo; a longa cobre o ciclo do
        # vibrato lento. Uma rampa real falha nas duas porque não volta ao centro.
        #
        # A terceira janela tem a duração da menor nota aceita. Uma nota breve
        # entre duas notas longas não tem extensão suficiente para satisfazer
        # nenhuma das janelas sem incluir os vizinhos, então era engolida. Um
        # patamar que dura ao menos ``min_note_seconds`` já é evidência de nota;
        # essa janela apenas amplia a aceitação, sem relaxar as anteriores.
        flags.append(
            stable_at(index, config.drift_window_seconds)
            or stable_at(index, _VIBRATO_WINDOW_SECONDS)
            or stable_at(index, config.min_note_seconds)
        )
    return flags


def _find_cores(
    times: Sequence[float],
    midis: Sequence[float],
    stable: Sequence[bool],
    config: SegmentationConfig,
) -> list[_Core]:
    cores: list[_Core] = []
    index = 0
    while index < len(times):
        if not stable[index]:
            index += 1
            continue
        end = index
        while end + 1 < len(times) and stable[end + 1]:
            end += 1
        cores.append(
            _Core(
                start_index=index,
                end_index=end,
                center_midi=median(midis[index : end + 1]),
            )
        )
        index = end + 1

    merged: list[_Core] = []
    merge_gap = max(config.max_interruption_seconds, config.smoothing_seconds)
    for core in cores:
        if merged:
            previous = merged[-1]
            gap = times[core.start_index] - times[previous.end_index]
            distance = abs(core.center_midi - previous.center_midi) * CENTS_PER_SEMITONE
            if gap <= merge_gap + _TIME_EPSILON and distance < config.note_change_cents:
                merged[-1] = _Core(
                    start_index=previous.start_index,
                    end_index=core.end_index,
                    center_midi=median(midis[previous.start_index : core.end_index + 1]),
                )
                continue
        merged.append(core)
    return merged


def _assign_samples(
    midis: Sequence[float],
    cores: Sequence[_Core],
    config: SegmentationConfig,
) -> list[list[int]]:
    assigned: list[list[int]] = [[] for _ in cores]
    radius = config.note_change_cents / CENTS_PER_SEMITONE
    previous = -1
    next_core = 0

    for index, midi in enumerate(midis):
        # Os núcleos são disjuntos no tempo. Um frame dentro de um núcleo
        # pertence àquela nota mesmo que outro núcleo com a mesma altura exista
        # segundos depois; sem essa localidade, notas repetidas compartilhavam
        # um centro e geravam blocos sobrepostos pela frase inteira. Frames de
        # transição vão para o núcleo vizinho mais próximo da altura.
        while next_core < len(cores) and cores[next_core].end_index < index:
            next_core += 1
        if next_core < len(cores) and cores[next_core].start_index <= index:
            previous = next_core
            next_core += 1
        if previous >= 0 and index <= cores[previous].end_index:
            if abs(midi - cores[previous].center_midi) <= radius:
                assigned[previous].append(index)
            continue

        candidates = []
        if previous >= 0:
            candidates.append(previous)
        if next_core < len(cores):
            candidates.append(next_core)
        if not candidates:
            continue

        chosen = min(candidates, key=lambda core: abs(midi - cores[core].center_midi))
        if abs(midi - cores[chosen].center_midi) <= radius:
            assigned[chosen].append(index)
    return assigned


def _split_assigned_runs(
    indices: Sequence[int],
    times: Sequence[float],
    config: SegmentationConfig,
) -> list[list[int]]:
    groups: list[list[int]] = []
    current: list[int] = []
    for index in indices:
        if current:
            previous = current[-1]
            if times[index] - times[previous] > config.max_interruption_seconds + _TIME_EPSILON:
                groups.append(current)
                current = []
        current.append(index)
    if current:
        groups.append(current)
    return groups


def _segment_run(run: Sequence[_Sample], config: SegmentationConfig) -> list[NoteEvent]:
    if len(run) < config.min_note_samples:
        return []

    times = [sample.time_seconds for sample in run]
    midis = [sample.midi for sample in run]
    # _split_runs só inclui amostras confiáveis; o cast documenta a invariante.
    reliable_midis = [midi for midi in midis if midi is not None]
    smoothed = _median_smooth(times, reliable_midis, config.smoothing_seconds)
    stable = _stable_flags(times, smoothed, config)
    cores = _find_cores(times, reliable_midis, stable, config)
    if not cores:
        return []

    assigned = _assign_samples(reliable_midis, cores, config)
    notes: list[NoteEvent] = []
    for indices in assigned:
        # A atribuição pode pular uma excursão profunda e voltar ao mesmo
        # centro. A nota cobre apenas seus frames contíguos; caso contrário um
        # bloco engoliria uma frase intermediária ou outra nota.
        for group in _split_assigned_runs(indices, times, config):
            if len(group) < config.min_note_samples:
                continue
            first = group[0]
            last = group[-1]
            duration = times[last] - times[first]
            if duration < config.min_note_seconds:
                continue
            frequencies = [
                run[index].frequency_hz for index in group if run[index].frequency_hz is not None
            ]
            if len(frequencies) < config.min_note_samples:
                continue
            confidences = [run[index].confidence for index in group]
            notes.append(
                NoteEvent.from_frequency(
                    start_seconds=times[first],
                    end_seconds=times[last],
                    frequency_hz=median(frequencies),
                    confidence=fmean(confidences),
                    pitch_curve_hz=tuple(frequencies),
                )
            )
    return notes


def segment_notes(
    frames: Sequence[PitchFrame],
    config: SegmentationConfig | None = None,
) -> tuple[NoteEvent, ...]:
    """Converte frames de F0 em eventos musicais estáveis.

    Frames não vozeados não geram notas. Silêncio ou lacuna maior que
    ``max_interruption_seconds`` encerra a sequência; interrupções curtas são
    toleradas. O contorno original não é alterado.
    """
    effective = config or SegmentationConfig()
    samples = _to_samples(frames)
    notes: list[NoteEvent] = []
    for run in _split_runs(samples, effective):
        notes.extend(_segment_run(run, effective))
    notes.sort(key=lambda note: note.start_seconds)
    return tuple(notes)


__all__ = ["SegmentationConfig", "segment_notes"]
