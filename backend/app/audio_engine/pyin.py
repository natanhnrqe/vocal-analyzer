"""pYIN com os mesmos estágios numéricos de ``librosa.pyin`` (Librosa 0.11).

O detector e os parâmetros permanecem os do pYIN. Este módulo existe apenas
para substituir dois laços Python do caminho quente por operações NumPy
equivalentes, sem mudar contas, arredondamentos, desempates ou estado:

- a probabilidade de observação usa a mesma fórmula da distribuição de
  Boltzmann do SciPy, evitando a sobrecarga de ``scipy.stats`` por frame;
- o Viterbi explora a estrutura local da matriz de transição (banda de
  ``transition_width`` bins em dois blocos de vozeamento) e calcula o mesmo
  ``max``/``argmax`` do laço original, inclusive nos empates e nas transições
  de probabilidade zero.

Não há cache mutável compartilhado: o plano de transição é imutável, marcado
como somente leitura e indexado apenas por parâmetros determinísticos.
Resultados devem ser idênticos a ``librosa.pyin`` (mesma versão fixada no
``pyproject.toml``).
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from time import perf_counter
from typing import Final

import numpy as np
import scipy.stats
from librosa import sequence as _librosa_sequence
from librosa import util as _librosa_util
from librosa.core import pitch as _librosa_pitch

# Parâmetros padrão de ``librosa.pyin`` (Librosa 0.11) preservados.
_N_THRESHOLDS: Final = 100
_BETA_PARAMETERS: Final = (2, 18)
_BOLTZMANN_PARAMETER: Final = 2
_MAX_TRANSITION_RATE: Final = 35.92
_SWITCH_PROB: Final = 0.01
_NO_TROUGH_PROB: Final = 0.01
_FILL_NA: Final = np.nan
_PAD_MODE: Final = "constant"


@dataclass(frozen=True, slots=True)
class TransitionPlan:
    """Plano de transição local preparado para o Viterbi em banda."""

    log_weights: np.ndarray
    """Logaritmos de transição, forma ``(2, 2, offsets, bins)``, somente leitura."""
    zero_log_prob: np.float64
    """Logaritmo de ``0 + epsilon`` usado nas transições fora da banda."""
    half_width: int
    """Meia largura da banda em bins de pitch."""


@lru_cache(maxsize=1)
def _threshold_prior() -> tuple[np.ndarray, np.ndarray]:
    """Limiares e massas da Beta(2, 18), imutáveis após a construção."""
    thresholds = np.linspace(0, 1, _N_THRESHOLDS + 1)
    beta_cdf = scipy.stats.beta.cdf(thresholds, _BETA_PARAMETERS[0], _BETA_PARAMETERS[1])
    beta_probs = np.diff(beta_cdf)
    thresholds.setflags(write=False)
    beta_probs.setflags(write=False)
    return thresholds, beta_probs


@lru_cache(maxsize=4)
def _transition_plan(
    n_bins: int,
    transition_width: int,
    switch_prob: float,
) -> TransitionPlan:
    """Constrói uma única vez a transição e o plano somente leitura."""
    local = _librosa_sequence.transition_local(
        n_bins, transition_width, window="triangle", wrap=False
    )
    t_switch = _librosa_sequence.transition_loop(2, 1.0 - switch_prob)
    transition = np.kron(t_switch, local)

    epsilon = np.finfo(np.float64).tiny
    log_transition = np.log(transition + epsilon)
    zero_log_prob = np.float64(np.log(epsilon))

    # Descobre a maior distância |k_bin - j_bin| com transição não nula em
    # cada bloco de vozeamento. Para a configuração padrão deve ser 25.
    half_width = 0
    for destination_voicing in range(2):
        for source_voicing in range(2):
            block = transition[
                source_voicing * n_bins : (source_voicing + 1) * n_bins,
                destination_voicing * n_bins : (destination_voicing + 1) * n_bins,
            ]
            rows, columns = np.nonzero(block)
            if rows.size:
                half_width = max(half_width, int(np.max(np.abs(rows - columns))))

    offsets = np.arange(-half_width, half_width + 1, dtype=np.int64)
    destinations = np.arange(n_bins, dtype=np.int64)
    plan = np.full(
        (2, 2, offsets.size, n_bins),
        -np.inf,
        dtype=np.float64,
    )
    for destination_voicing in range(2):
        for source_voicing in range(2):
            source_bins = destinations[None, :] + offsets[:, None]
            valid = (source_bins >= 0) & (source_bins < n_bins)
            safe_bins = np.clip(source_bins, 0, n_bins - 1)
            source_states = source_voicing * n_bins + safe_bins
            destination_states = destination_voicing * n_bins + destinations[None, :]
            values = log_transition[source_states, destination_states]
            plan[destination_voicing, source_voicing] = np.where(valid, values, -np.inf)

    plan.setflags(write=False)
    return TransitionPlan(
        log_weights=plan,
        zero_log_prob=zero_log_prob,
        half_width=half_width,
    )


def _observation_probabilities(
    yin_frames: np.ndarray,
    parabolic_shifts: np.ndarray,
    *,
    sr: float,
    thresholds: np.ndarray,
    beta_probs: np.ndarray,
    min_period: int,
    fmin: float,
    n_pitch_bins: int,
    n_bins_per_semitone: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Equivalente a ``librosa.core.pitch.__pyin_helper`` (mesmas contas)."""
    _n_periods, n_frames = yin_frames.shape
    yin_probs = np.zeros_like(yin_frames)

    # ``util.localmin`` por coluna no código original é equivalente a calcular
    # de uma vez e sobrescrever a primeira linha, como o helper já fazia.
    is_trough_all = _librosa_util.localmin(yin_frames, axis=0)
    is_trough_t = np.ascontiguousarray(is_trough_all.T)
    is_trough_t[:, 0] = yin_frames[0, :] < yin_frames[1, :]

    threshold_values = thresholds[1:]
    lam = _BOLTZMANN_PARAMETER
    exp_neg_lambda = np.exp(-lam)
    numerator = 1.0 - exp_neg_lambda

    for frame_index in range(n_frames):
        yin_frame = yin_frames[:, frame_index]
        (trough_index,) = np.nonzero(is_trough_t[frame_index])
        if trough_index.size == 0:
            continue

        trough_heights = yin_frame[trough_index]
        trough_thresholds = np.less.outer(trough_heights, threshold_values)
        trough_positions = np.cumsum(trough_thresholds, axis=0) - 1
        n_troughs = np.count_nonzero(trough_thresholds, axis=0)

        # Equivalente a scipy.stats.boltzmann.pmf(trough_positions, 2, n_troughs),
        # sem a sobrecarga de validação/despacho do scipy.stats por frame.
        with np.errstate(divide="ignore", invalid="ignore", over="ignore"):
            factor = numerator / (1.0 - np.exp(-lam * n_troughs))
            trough_prior = factor * np.exp(-lam * trough_positions)
        trough_prior[~trough_thresholds] = 0

        probs = trough_prior.dot(beta_probs)
        global_min = np.argmin(trough_heights)
        n_thresholds_below_min = np.count_nonzero(~trough_thresholds[global_min, :])
        probs[global_min] += _NO_TROUGH_PROB * np.sum(beta_probs[:n_thresholds_below_min])
        yin_probs[trough_index, frame_index] = probs

    yin_period, frame_index = np.nonzero(yin_probs)
    period_candidates = min_period + yin_period
    period_candidates = period_candidates + parabolic_shifts[yin_period, frame_index]
    f0_candidates = sr / period_candidates
    bin_index = 12 * n_bins_per_semitone * np.log2(f0_candidates / fmin)
    bin_index = np.clip(np.round(bin_index), 0, n_pitch_bins).astype(int)

    observation_probs = np.zeros((2 * n_pitch_bins, n_frames), dtype=np.float64)
    observation_probs[bin_index, frame_index] = yin_probs[yin_period, frame_index]
    voiced_prob = np.clip(np.sum(observation_probs[:n_pitch_bins, :], axis=0, keepdims=True), 0, 1)
    observation_probs[n_pitch_bins:, :] = (1 - voiced_prob) / n_pitch_bins
    return observation_probs, voiced_prob


def _viterbi_states(
    prob: np.ndarray,
    plan: TransitionPlan,
    p_init: np.ndarray,
) -> np.ndarray:
    """Viterbi em banda com o mesmo resultado de ``librosa.sequence.viterbi``."""
    n_states, n_steps = prob.shape
    n_bins = plan.log_weights.shape[-1]
    half_width = plan.half_width
    n_offsets = 2 * half_width + 1

    epsilon = _librosa_util.tiny(prob)
    log_prob = np.empty_like(prob)
    np.add(prob, epsilon, out=log_prob)
    np.log(log_prob, out=log_prob)
    log_prob = log_prob.T
    log_p_init = np.log(p_init + epsilon)

    index_dtype = np.uint16 if n_states <= np.iinfo(np.uint16).max else np.uint32
    state = np.zeros(n_steps, dtype=index_dtype)
    ptr = np.zeros((n_steps, n_states), dtype=index_dtype)
    value_prev = log_prob[0] + log_p_init

    destinations = np.arange(n_bins, dtype=np.int64)
    padded = np.full((2, n_bins + 2 * half_width), -np.inf, dtype=np.float64)
    window = np.lib.stride_tricks.sliding_window_view(padded, n_offsets, axis=1).transpose(0, 2, 1)

    scores = np.empty((2, 2, n_offsets, n_bins), dtype=np.float64)
    flat = scores.reshape(2, 2 * n_offsets, n_bins)
    off_scores = np.empty(n_states, dtype=np.float64)

    for step in range(1, n_steps):
        padded[:, half_width : half_width + n_bins] = value_prev.reshape(2, n_bins)
        np.add(window[None, :, :, :], plan.log_weights, out=scores)

        best_pos = np.argmax(flat, axis=1)
        band_best = np.take_along_axis(flat, best_pos[:, None, :], axis=1)[:, 0, :]
        source_voicing = best_pos // n_offsets
        offset_position = best_pos - source_voicing * n_offsets
        band_source = source_voicing * n_bins + destinations[None, :] + offset_position - half_width
        band_source_flat = band_source.reshape(-1)
        band_best_flat = band_best.reshape(-1)

        np.add(value_prev, plan.zero_log_prob, out=off_scores)
        off_index = int(np.argmax(off_scores))
        off_value = off_scores[off_index]

        choose_off = (off_value > band_best_flat) | (
            (off_value == band_best_flat) & (off_index < band_source_flat)
        )
        best = np.where(choose_off, off_index, band_source_flat)
        best_value = np.where(choose_off, off_value, band_best_flat)
        ptr[step] = best
        value_prev = log_prob[step] + best_value

    state[-1] = np.argmax(value_prev)
    for step in range(n_steps - 2, -1, -1):
        state[step] = ptr[step + 1, state[step + 1]]
    return state


def pyin(
    y: np.ndarray,
    *,
    fmin: float,
    fmax: float,
    sr: float = 22050,
    frame_length: int = 2048,
    hop_length: int | None = None,
    resolution: float = 0.1,
    center: bool = True,
    fill_na: float | None = _FILL_NA,
    stage_timings: dict[str, float] | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Executa o mesmo pYIN de ``librosa.pyin`` com estágios vetorizados.

    Espera sinal mono, finito e já validado pelo chamador. Os demais
    parâmetros seguem os padrões do ``librosa.pyin`` 0.11. ``stage_timings``,
    quando fornecido, acumula o tempo de cada etapa (diagnóstico/benchmark);
    não participa de nenhuma conta nem de cache.
    """
    stage_start = perf_counter() if stage_timings is not None else 0.0

    def _stage(name: str) -> None:
        nonlocal stage_start
        if stage_timings is not None:
            now = perf_counter()
            stage_timings[name] = stage_timings.get(name, 0.0) + now - stage_start
            stage_start = now

    if hop_length is None:
        hop_length = frame_length // 4

    if center:
        padding = [(0, 0) for _ in y.shape]
        padding[-1] = (frame_length // 2, frame_length // 2)
        y = np.pad(y, padding, mode=_PAD_MODE)

    y_frames = _librosa_util.frame(y, frame_length=frame_length, hop_length=hop_length)
    _stage("framing")

    min_period = int(np.floor(sr / fmax))
    max_period = min(int(np.ceil(sr / fmin)), frame_length - 1)

    yin_frames = _librosa_pitch._cumulative_mean_normalized_difference(
        y_frames, min_period, max_period
    )
    parabolic_shifts = _librosa_pitch._parabolic_interpolation(yin_frames)
    _stage("yin")

    thresholds, beta_probs = _threshold_prior()

    n_bins_per_semitone = int(np.ceil(1.0 / resolution))
    n_pitch_bins = int(np.floor(12 * n_bins_per_semitone * np.log2(fmax / fmin))) + 1

    observation_probs, voiced_prob = _observation_probabilities(
        yin_frames,
        parabolic_shifts,
        sr=sr,
        thresholds=thresholds,
        beta_probs=beta_probs,
        min_period=min_period,
        fmin=fmin,
        n_pitch_bins=n_pitch_bins,
        n_bins_per_semitone=n_bins_per_semitone,
    )
    _stage("observations")

    max_semitones_per_frame = round(_MAX_TRANSITION_RATE * 12 * hop_length / sr)
    transition_width = max_semitones_per_frame * n_bins_per_semitone + 1
    plan = _transition_plan(n_pitch_bins, transition_width, _SWITCH_PROB)
    p_init = np.ones(2 * n_pitch_bins) / (2 * n_pitch_bins)
    _stage("transition_plan")
    states = _viterbi_states(observation_probs, plan, p_init)
    _stage("viterbi")

    freqs = fmin * 2 ** (np.arange(n_pitch_bins) / (12 * n_bins_per_semitone))
    f0 = freqs[states % n_pitch_bins]
    voiced_flag = states < n_pitch_bins
    if fill_na is not None:
        f0[~voiced_flag] = fill_na
    _stage("output")
    return f0, voiced_flag, voiced_prob[0]


__all__ = ["TransitionPlan", "pyin"]
