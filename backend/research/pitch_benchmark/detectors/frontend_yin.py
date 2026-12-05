"""Porte fiel do YIN e do tracker do monitor ao vivo (``frontend/src/audio/live``).

O objetivo é comparar os algoritmos Python com o detector atual, não propor
uma reimplementação de produção. As constantes e a ordem das decisões seguem
``yin.ts``; a magnitude espectral usa a DFT no bin (equivalente à magnitude do
Goertzel do TypeScript) para evitar laços Python.
"""

from __future__ import annotations

import math
import time
from dataclasses import dataclass

import numpy as np

from research.pitch_benchmark.detectors.base import (
    finite_frequency,
    frame,
    rms_dbfs,
)
from research.pitch_benchmark.models import (
    DetectorInfo,
    FrameEstimate,
    Framing,
    State,
)

ENTER_PERIODICITY = 0.84
EXIT_PERIODICITY = 0.78
CONFIRM_PERIODICITY = EXIT_PERIODICITY
CONFIRM_FRAMES = 3
HYSTERESIS_MAX_CENTS = 100.0

SUBHARMONIC_ENERGY_RATIO = 0.05
SUBHARMONIC_PEAK_RATIO = 2.0
SUBHARMONIC_PERIODICITY_TOLERANCE = 0.1
SUBHARMONIC_MAX_STEPS = 3
SUBHARMONIC_LAG_TOLERANCE = 0.04
# Um candidato em T/2 que é period doubling não tem série harmônica própria:
# o terceiro harmônico do candidato (3f) é praticamente vazio, enquanto o dobro
# da frequência (2f) concentra a energia. Já uma nota grave legítima, mesmo com
# fundamental fraca, mantém 3f audível. O limiar separa os ataques reais
# (0,05-0,12) de notas graves sintéticas (0,25-0,30).
PERIOD_DOUBLING_ODD_RATIO = 0.18
PRIMARY_TIE_TOLERANCE = 0.06
FREQUENCY_BOUNDARY_TOLERANCE_HZ = 0.5

INITIAL_NOISE_FLOOR_DBFS = -70.0
MIN_NOISE_FLOOR_DBFS = -90.0
MAX_NOISE_FLOOR_DBFS = -48.0
ACTIVITY_MARGIN_DB = 8.0
QUIET_MARGIN_DB = 4.0
FLOOR_TRACK_RANGE_DB = 40.0
FLOOR_RISE_DB_PER_FRAME = 0.5
FLOOR_AMBIGUOUS_RISE_DB_PER_FRAME = 0.05
FLOOR_QUIET_RISE_DB_PER_FRAME = 0.1
FLOOR_FALL_DB_PER_FRAME = 2.0
NOISE_PERIODICITY = 0.5
STABLE_LEVEL_DB = 3.0
LEVEL_EMA_WEIGHT = 0.05

# Semear o piso com o ruído ambiente nos primeiros quadros. O piso inicial
# conservador (-70 dBFS) protege uma nota que comece junto com a captura, mas
# num microfone com ruído de sala em ~-56 dBFS ele mantém o monitor em
# `uncertain` por ~0,5 s antes de adaptar. Como a adaptação é lenta de
# propósito, os primeiros quadros com periodicidade claramente de ruído podem
# fixar o piso no nível observado. O limite de nível evita engolir um ataque
# audível, e a janela curta garante que isso nunca acontece durante o canto.
BOOTSTRAP_FRAMES = 8
BOOTSTRAP_SEED_MAX_DBFS = -45.0

TRACKER_OCTAVE_TOLERANCE_CENTS = 80.0
TRACKER_AGREEMENT_CENTS = 60.0
TRACKER_RESET_MEDIAN_CENTS = 200.0

LIVE_MIN_HZ = 65.0


@dataclass(frozen=True, slots=True)
class Trough:
    lag: float
    hz: float
    periodicity: float


@dataclass(frozen=True, slots=True)
class YinResult:
    state: State
    frequency_hz: float | None
    periodicity: float
    reason: str | None
    rms_dbfs: float
    central_rms_dbfs: float
    full_rms_dbfs: float
    candidate_hz: float | None
    noise_floor_dbfs: float


class YinEstimator:
    """Equivalente a ``createYin(rate, windowSize, maxHz)``."""

    def __init__(self, rate: int, window_size: int, max_hz: float) -> None:
        self.rate = rate
        self.window_size = window_size
        self.max_hz = max_hz
        self.first_lag = max(2, math.floor(rate / (1.15 * max_hz)))
        self.last_lag = math.ceil(rate / LIVE_MIN_HZ) + 1
        if self.last_lag >= window_size:
            raise ValueError("Janela curta demais para a faixa de F0 solicitada.")
        self.pairs = window_size - self.last_lag
        self.differences = np.zeros(self.last_lag + 1, dtype=np.float64)
        self.differences[0] = 1.0
        self.energy_length = round(rate * 0.012)
        self.energy_start = (window_size - self.energy_length) // 2
        self.index = np.arange(window_size, dtype=np.float64)
        self.hann = (
            0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(window_size) / (window_size - 1))
        ).astype(np.float32)
        self.reset()

    def reset(self) -> None:
        self.noise_floor_dbfs = INITIAL_NOISE_FLOOR_DBFS
        self.active = False
        self.level_ema: float | None = None
        self.tracking = False
        self.hysteresis_hz: float | None = None
        self.confirm_count = 0
        self.confirm_hz: float | None = None
        self.frames_observed = 0

    def _magnitude(self, window: np.ndarray, hz: float) -> float:
        if hz <= 0 or hz >= self.rate / 2:
            return 0.0
        omega = 2.0 * np.pi * hz / self.rate
        weighted = window * self.hann
        return float(abs(np.dot(weighted, np.exp(-1j * omega * self.index))))

    def _peak_ratio(self, window: np.ndarray, hz: float) -> float:
        center = self._magnitude(window, hz)
        lower = self._magnitude(window, hz * 0.8)
        upper = self._magnitude(window, hz * 1.2)
        return center / max(lower, upper, 1e-12)

    def _adapt_floor(self, level_dbfs: float, max_rise: float) -> None:
        delta = level_dbfs - self.noise_floor_dbfs
        if delta > 0:
            self.noise_floor_dbfs += min(max_rise, delta * 0.1)
        else:
            self.noise_floor_dbfs += max(-FLOOR_FALL_DB_PER_FRAME, delta * 0.25)
        self.noise_floor_dbfs = min(
            MAX_NOISE_FLOOR_DBFS, max(MIN_NOISE_FLOOR_DBFS, self.noise_floor_dbfs)
        )

    def _adapt_uncertain_floor(self, periodicity: float, level_dbfs: float, stable: bool) -> None:
        delta = level_dbfs - self.noise_floor_dbfs
        if delta <= 0:
            self._adapt_floor(level_dbfs, 0.0)
            return
        if (
            self.frames_observed <= BOOTSTRAP_FRAMES
            and periodicity < NOISE_PERIODICITY
            and level_dbfs <= BOOTSTRAP_SEED_MAX_DBFS
            and delta <= FLOOR_TRACK_RANGE_DB
        ):
            # Ruído de sala no início: fixa o piso no nível observado em vez de
            # esperar dezenas de quadros de adaptação lenta. Só acontece antes de
            # qualquer nota e apenas para níveis baixos. Não exige `stable`: a
            # EMA ainda está convergindo nos primeiros quadros.
            self.noise_floor_dbfs = min(MAX_NOISE_FLOOR_DBFS, max(MIN_NOISE_FLOOR_DBFS, level_dbfs))
            return
        if not stable or delta > FLOOR_TRACK_RANGE_DB:
            return
        if periodicity < NOISE_PERIODICITY:
            self._adapt_floor(level_dbfs, FLOOR_RISE_DB_PER_FRAME)
        elif periodicity < ENTER_PERIODICITY:
            self._adapt_floor(level_dbfs, FLOOR_AMBIGUOUS_RISE_DB_PER_FRAME)

    def _result(
        self,
        state: State,
        frequency_hz: float | None,
        periodicity: float,
        reason: str | None,
        level_dbfs: float,
        central_dbfs: float,
        full_dbfs: float,
        candidate_hz: float | None,
    ) -> YinResult:
        return YinResult(
            state=state,
            frequency_hz=frequency_hz,
            periodicity=periodicity,
            reason=reason,
            rms_dbfs=level_dbfs,
            central_rms_dbfs=central_dbfs,
            full_rms_dbfs=full_dbfs,
            candidate_hz=candidate_hz,
            noise_floor_dbfs=self.noise_floor_dbfs,
        )

    @staticmethod
    def _primary_trough(troughs: list[Trough]) -> Trough | None:
        if not troughs:
            return None
        best = max(troughs, key=lambda item: item.periodicity)
        chosen = best
        for trough in troughs:
            if trough.periodicity < best.periodicity - PRIMARY_TIE_TOLERANCE:
                continue
            if trough.lag < chosen.lag:
                chosen = trough
        return chosen

    def _in_range(self, hz: float) -> bool:
        return (
            hz >= LIVE_MIN_HZ - FREQUENCY_BOUNDARY_TOLERANCE_HZ
            and hz <= self.max_hz + FREQUENCY_BOUNDARY_TOLERANCE_HZ
        )

    def _find_period_doubling(
        self, window: np.ndarray, troughs: list[Trough], chosen: Trough
    ) -> Trough | None:
        """Candidato em 2x a frequência quando o escolhido é o dobro do período.

        No ataque, a forma de onda pode repetir a cada 2T e o vale em 2T fica
        mais periódico que o vale em T. Diferente de uma nota grave real, o
        candidato em T/2 não tem pico espectral próprio, a energia está em 2x e
        o terceiro harmônico (3f) é vazio. Uma nota grave legítima mantém a
        série harmônica mesmo com fundamental fraca.
        """
        if chosen.hz * 2 > self.max_hz:
            return None
        target_lag = chosen.lag / 2.0
        tolerance = max(2.0, target_lag * SUBHARMONIC_LAG_TOLERANCE)
        best: Trough | None = None
        for trough in troughs:
            if not self._in_range(trough.hz):
                continue
            if abs(trough.lag - target_lag) > tolerance:
                continue
            if trough.periodicity < EXIT_PERIODICITY:
                continue
            if trough.periodicity < chosen.periodicity - SUBHARMONIC_PERIODICITY_TOLERANCE:
                continue
            if best is None or trough.periodicity > best.periodicity:
                best = trough
        if best is None:
            return None
        low_magnitude = self._magnitude(window, chosen.hz)
        high_magnitude = self._magnitude(window, best.hz)
        if high_magnitude < low_magnitude * SUBHARMONIC_ENERGY_RATIO:
            return None
        if self._peak_ratio(window, chosen.hz) >= SUBHARMONIC_PEAK_RATIO:
            return None
        if self._peak_ratio(window, best.hz) < SUBHARMONIC_PEAK_RATIO:
            return None
        third = chosen.hz * 3.0
        if third >= self.rate / 2:
            return None
        odd_ratio = self._magnitude(window, third) / max(
            1e-12, self._magnitude(window, chosen.hz * 2.0)
        )
        if odd_ratio >= PERIOD_DOUBLING_ODD_RATIO:
            return None
        return best

    def _find_subharmonic(self, troughs: list[Trough], chosen: Trough) -> Trough | None:
        target_lag = chosen.lag * 2.0
        tolerance = max(2.0, target_lag * SUBHARMONIC_LAG_TOLERANCE)
        best: Trough | None = None
        for trough in troughs:
            if not self._in_range(trough.hz):
                continue
            if abs(trough.lag - target_lag) > tolerance:
                continue
            if trough.periodicity < EXIT_PERIODICITY:
                continue
            if trough.periodicity < chosen.periodicity - SUBHARMONIC_PERIODICITY_TOLERANCE:
                continue
            if best is None or trough.periodicity > best.periodicity:
                best = trough
        return best

    def _reset_tracking(self) -> None:
        self.tracking = False
        self.hysteresis_hz = None
        self.confirm_count = 0
        self.confirm_hz = None

    def _differences(self, window: np.ndarray) -> np.ndarray:
        values = np.asarray(window, dtype=np.float64)
        base = values[: self.pairs]
        view = np.lib.stride_tricks.sliding_window_view(values, self.pairs)
        lagged = view[1 : self.last_lag + 1]
        energy = float(np.dot(base, base))
        diff = np.einsum("ij,ij->i", lagged, lagged) + energy - 2.0 * (lagged @ base)
        np.maximum(diff, 0.0, out=diff)
        cumulative = np.cumsum(diff)
        lags = np.arange(1, self.last_lag + 1, dtype=np.float64)
        self.differences[1:] = np.divide(
            diff * lags, cumulative, out=np.ones_like(diff), where=cumulative > 0
        )
        return self.differences

    def _troughs(self, differences: np.ndarray) -> tuple[list[Trough], float]:
        left = differences[self.first_lag - 1 : self.last_lag - 1]
        center = differences[self.first_lag : self.last_lag]
        right = differences[self.first_lag + 1 : self.last_lag + 1]
        best_difference = min(1.0, float(center.min()))
        denominator = left - 2.0 * center + right
        mask = (center < left) & (center <= right) & (denominator != 0)
        indices = np.nonzero(mask)[0]
        shift = np.divide(
            left - right,
            2.0 * denominator,
            out=np.zeros_like(denominator),
            where=denominator != 0,
        )
        lags = self.first_lag + indices.astype(np.float64)
        hz = self.rate / (lags + shift[indices])
        troughs = [
            Trough(lag=float(lag), hz=float(freq), periodicity=float(1.0 - diff))
            for lag, freq, diff in zip(lags, hz, center[indices], strict=True)
        ]
        return troughs, 1.0 - best_difference

    def estimate(self, window: np.ndarray) -> YinResult:
        window = np.asarray(window, dtype=np.float32)
        central_dbfs = rms_dbfs(window, self.energy_start, self.energy_length)
        full_dbfs = rms_dbfs(window, 0, self.window_size)
        level_dbfs = max(central_dbfs, full_dbfs)
        if self.level_ema is None:
            self.level_ema = level_dbfs
        else:
            self.level_ema += (level_dbfs - self.level_ema) * LEVEL_EMA_WEIGHT
        stable = abs(level_dbfs - self.level_ema) <= STABLE_LEVEL_DB
        self.frames_observed += 1

        enter_dbfs = self.noise_floor_dbfs + ACTIVITY_MARGIN_DB
        exit_dbfs = self.noise_floor_dbfs + QUIET_MARGIN_DB
        if not self.active:
            if level_dbfs >= enter_dbfs:
                self.active = True
        elif level_dbfs <= exit_dbfs:
            self.active = False

        if not self.active:
            self._adapt_floor(level_dbfs, FLOOR_QUIET_RISE_DB_PER_FRAME)
            self._reset_tracking()
            return self._result(
                "quiet",
                None,
                0.0,
                "quiet-energy",
                level_dbfs,
                central_dbfs,
                full_dbfs,
                None,
            )

        differences = self._differences(window)
        troughs, periodicity = self._troughs(differences)

        in_range_troughs = [trough for trough in troughs if self._in_range(trough.hz)]
        best_overall = self._primary_trough(troughs)
        best_in_range = self._primary_trough(in_range_troughs)

        if best_overall is None:
            self._adapt_uncertain_floor(periodicity, level_dbfs, stable)
            self._reset_tracking()
            return self._result(
                "uncertain",
                None,
                periodicity,
                "no-trough",
                level_dbfs,
                central_dbfs,
                full_dbfs,
                None,
            )

        if best_in_range is None:
            self._adapt_uncertain_floor(periodicity, level_dbfs, stable)
            self._reset_tracking()
            return self._result(
                "uncertain",
                None,
                periodicity,
                "out-of-range",
                level_dbfs,
                central_dbfs,
                full_dbfs,
                best_overall.hz,
            )

        if not self._in_range(best_overall.hz):
            ratio = self._magnitude(window, best_in_range.hz) / max(
                1e-12, self._magnitude(window, best_overall.hz)
            )
            if (
                ratio < SUBHARMONIC_ENERGY_RATIO
                or self._peak_ratio(window, best_in_range.hz) < SUBHARMONIC_PEAK_RATIO
            ):
                self._adapt_uncertain_floor(periodicity, level_dbfs, stable)
                self._reset_tracking()
                return self._result(
                    "uncertain",
                    None,
                    periodicity,
                    "out-of-range",
                    level_dbfs,
                    central_dbfs,
                    full_dbfs,
                    best_overall.hz,
                )

        chosen = best_in_range
        doubling = self._find_period_doubling(window, troughs, chosen)
        if doubling is not None:
            chosen = doubling
        for _ in range(SUBHARMONIC_MAX_STEPS):
            subharmonic = self._find_subharmonic(troughs, chosen)
            if subharmonic is None:
                break
            ratio = self._magnitude(window, subharmonic.hz) / max(
                1e-12, self._magnitude(window, chosen.hz)
            )
            if (
                ratio < SUBHARMONIC_ENERGY_RATIO
                or self._peak_ratio(window, subharmonic.hz) < SUBHARMONIC_PEAK_RATIO
            ):
                break
            chosen = subharmonic

        near_previous = (
            self.hysteresis_hz is not None
            and abs(1200.0 * math.log2(chosen.hz / self.hysteresis_hz)) <= HYSTERESIS_MAX_CENTS
        )
        strong = best_in_range.periodicity >= ENTER_PERIODICITY
        confirmed = self.tracking and chosen.periodicity >= EXIT_PERIODICITY and near_previous
        confirming = (
            not self.tracking
            and chosen.periodicity >= CONFIRM_PERIODICITY
            and (
                self.confirm_hz is None
                or abs(1200.0 * math.log2(chosen.hz / self.confirm_hz)) <= HYSTERESIS_MAX_CENTS
            )
        )
        if confirming:
            self.confirm_count += 1
            self.confirm_hz = chosen.hz
        else:
            self.confirm_count = 0
            self.confirm_hz = None
        accepted = strong or confirmed or self.confirm_count >= CONFIRM_FRAMES

        if not accepted:
            self._adapt_uncertain_floor(periodicity, level_dbfs, stable)
            self.tracking = False
            self.hysteresis_hz = None
            return self._result(
                "uncertain",
                None,
                periodicity,
                "no-trough",
                level_dbfs,
                central_dbfs,
                full_dbfs,
                best_in_range.hz,
            )

        self.tracking = True
        self.hysteresis_hz = chosen.hz
        self.confirm_count = 0
        self.confirm_hz = None
        if level_dbfs < self.noise_floor_dbfs:
            self._adapt_floor(level_dbfs, 0.0)
        return self._result(
            "tracking",
            chosen.hz,
            chosen.periodicity,
            None,
            level_dbfs,
            central_dbfs,
            full_dbfs,
            chosen.hz,
        )


class Tracker:
    """Equivalente a ``createPitchTracker()`` do frontend."""

    def __init__(self) -> None:
        self.previous: float | None = None
        self.pending_octave: float | None = None
        self.recent: list[float] = []

    def reset(self) -> None:
        self.previous = None
        self.pending_octave = None
        self.recent.clear()

    def observe(
        self,
        state: State,
        raw_hz: float | None,
        confidence: float,
    ) -> tuple[State, float | None]:
        if raw_hz is None:
            self.reset()
            return ("quiet" if state == "quiet" else "uncertain"), None

        cents = 1200.0 * math.log2(raw_hz)
        change = 0.0 if self.previous is None else abs(cents - self.previous)
        if abs(change - 1200.0) <= TRACKER_OCTAVE_TOLERANCE_CENTS and (
            self.pending_octave is None
            or abs(cents - self.pending_octave) > TRACKER_AGREEMENT_CENTS
        ):
            self.pending_octave = cents
            self.recent.clear()
            return "uncertain", None

        self.pending_octave = None
        self.previous = cents
        if change > TRACKER_RESET_MEDIAN_CENTS:
            self.recent.clear()
        self.recent.append(cents)
        if len(self.recent) > 3:
            self.recent.pop(0)
        ordered = sorted(self.recent)
        middle = len(ordered) // 2
        median = (ordered[middle] + ordered[(len(ordered) - 1) // 2]) / 2.0
        return "tracking", float(2.0 ** (median / 1200.0))


class FrontendYinDetector:
    """YIN do frontend, opcionalmente com o tracker de apresentação."""

    def __init__(self, *, tracker: bool = False) -> None:
        self._tracker_enabled = tracker

    @property
    def info(self) -> DetectorInfo:
        suffix = " + tracker" if self._tracker_enabled else ""
        return DetectorInfo(
            name="frontend-live" if self._tracker_enabled else "frontend-yin",
            engine="TypeScript (port Python)",
            method=(
                "YIN+CMNDF, piso adaptativo, histerese, correção de "
                f"subharmônico/period doubling{suffix}"
            ),
            license="Não definida (repositório sem LICENSE)",
            causal=True,
            requires="Nenhuma dependência extra",
            notes=(
                "Porte de yin.ts. "
                + (
                    "Com o tracker, reproduz a mediana de 4 frames e a confirmação "
                    "de mudança de oitava do monitor ao vivo."
                    if self._tracker_enabled
                    else "Sem o tracker, isola o efeito da camada de apresentação."
                )
            ),
            source="frontend/src/audio/live/yin.ts, pitchTracker.ts",
        )

    def analyze(
        self,
        signal: np.ndarray,
        sample_rate_hz: int,
        framing: Framing,
        *,
        fmin_hz: float,
        fmax_hz: float,
    ) -> list[FrameEstimate]:
        del fmin_hz  # o porte usa o piso fixo LIVE_MIN_HZ=65, como o TypeScript
        estimator = YinEstimator(sample_rate_hz, framing.window_samples, fmax_hz)
        tracker = Tracker() if self._tracker_enabled else None
        window_size = framing.window_samples
        values = np.asarray(signal, dtype=np.float64)
        frames: list[FrameEstimate] = []

        for index, start in enumerate(framing.frame_starts(values.size)):
            window = np.ascontiguousarray(values[start : start + window_size], dtype=np.float32)
            began = time.perf_counter()
            result = estimator.estimate(window)
            elapsed_ms = (time.perf_counter() - began) * 1000.0

            state = result.state
            frequency_hz = finite_frequency(result.frequency_hz)
            if tracker is not None:
                state, frequency_hz = tracker.observe(
                    result.state, result.frequency_hz, result.periodicity
                )
            frames.append(
                frame(
                    index,
                    framing.center_seconds(start),
                    frequency_hz,
                    result.periodicity,
                    state,
                    elapsed_ms,
                    extra={
                        "raw_hz": 0.0 if result.frequency_hz is None else result.frequency_hz,
                        "periodicity": result.periodicity,
                        "rms_dbfs": result.rms_dbfs,
                        "noise_floor_dbfs": result.noise_floor_dbfs,
                    },
                )
            )
        return frames
