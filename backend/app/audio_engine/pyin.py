"""pYIN com os mesmos estágios numéricos de ``librosa.pyin`` (Librosa 0.11).

O detector e os parâmetros permanecem os do pYIN. Este módulo existe apenas
para substituir os laços Python mais custosos do caminho quente por operações
NumPy equivalentes, sem mudar contas, arredondamentos, desempates ou estado:

- a probabilidade de observação usa a mesma fórmula da distribuição de
  Boltzmann do SciPy, evitando a sobrecarga de ``scipy.stats`` por frame;
- o Viterbi explora a estrutura local da matriz de transição (banda de
  ``transition_width`` bins em dois blocos de vozeamento) e calcula o mesmo
  ``max``/``argmax`` do laço original, inclusive nos empates e nas transições
  de probabilidade zero;
- YIN/observações e o Viterbi são processados em blocos de frames. Cada frame
  é independente nesses estágios, e o estado do Viterbi é consumido na mesma
  ordem; os blocos limitam o pico de memória sem alterar nenhum valor.

Não há cache mutável compartilhado: o plano de transição é imutável, marcado
como somente leitura e indexado apenas por parâmetros determinísticos.
Resultados devem ser idênticos a ``librosa.pyin`` (mesma versão fixada no
``pyproject.toml``).
"""

from __future__ import annotations

from collections.abc import Callable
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
# Frames processados por bloco no YIN/observações. Cada frame é independente,
# então o bloco só limita o pico de memória; não altera contas nem resultados.
_FRAME_BLOCK_SIZE: Final = 256

#: Verificador cooperativo de cancelamento. Deve levantar uma exceção para
#: interromper; o pYIN não captura nem altera a exceção.
CancelCheck = Callable[[], None]
#: Relato de progresso real: (etapa, frames concluídos, total de frames).
ProgressCallback = Callable[[str, int | None, int | None], None]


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
    # Soma sequencial por frame na ordem dos bins. ``np.sum(..., axis=0)``
    # muda para soma pairwise quando o bloco tem um único frame, alterando
    # o último bit; ``np.add.accumulate`` mantém a mesma ordem do caso
    # integral (que soma coluna a coluna) em qualquer tamanho de bloco.
    voiced_prob = np.clip(
        np.add.accumulate(observation_probs[:n_pitch_bins, :], axis=0)[-1:, :],
        0,
        1,
    )
    observation_probs[n_pitch_bins:, :] = (1 - voiced_prob) / n_pitch_bins
    return observation_probs, voiced_prob


class _ViterbiBlockDecoder:
    """Viterbi em banda que consome as observações em blocos de frames.

    Os ponteiros, o estado e os buffers de trabalho são alocados uma vez por
    análise; cada bloco apenas executa os passos na mesma ordem do Viterbi
    integral. O resultado é idêntico, inclusive nos empates.
    """

    def __init__(
        self,
        n_states: int,
        n_steps: int,
        plan: TransitionPlan,
        p_init: np.ndarray,
        epsilon: float,
    ) -> None:
        self.plan = plan
        self.n_states = n_states
        self.n_steps = n_steps
        self.n_bins = plan.log_weights.shape[-1]
        self.half_width = plan.half_width
        self.n_offsets = 2 * self.half_width + 1
        self.log_p_init = np.log(p_init + epsilon)

        index_dtype = np.uint16 if n_states <= np.iinfo(np.uint16).max else np.uint32
        self.state = np.zeros(n_steps, dtype=index_dtype)
        self.ptr = np.zeros((n_steps, n_states), dtype=index_dtype)
        self.value_prev: np.ndarray | None = None
        self.step = 0

        self.destinations = np.arange(self.n_bins, dtype=np.int64)
        self.padded = np.full((2, self.n_bins + 2 * self.half_width), -np.inf, dtype=np.float64)
        self.window = np.lib.stride_tricks.sliding_window_view(
            self.padded, self.n_offsets, axis=1
        ).transpose(0, 2, 1)
        self.scores = np.empty((2, 2, self.n_offsets, self.n_bins), dtype=np.float64)
        self.flat = self.scores.reshape(2, 2 * self.n_offsets, self.n_bins)
        self.off_scores = np.empty(n_states, dtype=np.float64)

    def consume(self, log_block: np.ndarray) -> None:
        """Processa ``log_block`` com forma ``(frames_do_bloco, n_states)``."""
        n_bins = self.n_bins
        half_width = self.half_width
        n_offsets = self.n_offsets
        destinations = self.destinations
        padded = self.padded
        window = self.window
        plan = self.plan
        log_weights = plan.log_weights
        zero_log_prob = plan.zero_log_prob
        scores = self.scores
        flat = self.flat
        off_scores = self.off_scores
        ptr = self.ptr
        log_p_init = self.log_p_init
        value_prev = self.value_prev
        step = self.step

        for log_col in log_block:
            if step == 0:
                value_prev = log_col + log_p_init
                step += 1
                continue

            padded[:, half_width : half_width + n_bins] = value_prev.reshape(2, n_bins)
            np.add(window[None, :, :, :], log_weights, out=scores)

            best_pos = np.argmax(flat, axis=1)
            band_best = np.take_along_axis(flat, best_pos[:, None, :], axis=1)[:, 0, :]
            source_voicing = best_pos // n_offsets
            offset_position = best_pos - source_voicing * n_offsets
            band_source = (
                source_voicing * n_bins + destinations[None, :] + offset_position - half_width
            )
            band_source_flat = band_source.reshape(-1)
            band_best_flat = band_best.reshape(-1)

            np.add(value_prev, zero_log_prob, out=off_scores)
            off_index = int(np.argmax(off_scores))
            off_value = off_scores[off_index]

            choose_off = (off_value > band_best_flat) | (
                (off_value == band_best_flat) & (off_index < band_source_flat)
            )
            best = np.where(choose_off, off_index, band_source_flat)
            best_value = np.where(choose_off, off_value, band_best_flat)
            ptr[step] = best
            value_prev = log_col + best_value
            step += 1

        self.value_prev = value_prev
        self.step = step

    def finish(self, cancel_check: CancelCheck | None = None) -> np.ndarray:
        """Finaliza o backtracking e devolve os estados por frame."""
        if self.step != self.n_steps:
            raise RuntimeError("Viterbi incompleto: blocos não cobriram todos os frames.")
        if self.value_prev is None:
            raise RuntimeError("Viterbi sem observações.")
        if cancel_check is not None:
            cancel_check()
        state = self.state
        state[-1] = np.argmax(self.value_prev)
        ptr = self.ptr
        for step in range(self.n_steps - 2, -1, -1):
            state[step] = ptr[step + 1, state[step + 1]]
            # O backtracking é linear no número de frames; verificar de tempos
            # em tempos mantém a interrupção cooperativa sem alterar o estado.
            if cancel_check is not None and (step & 0x3FF) == 0:
                cancel_check()
        return state


def _viterbi_states(
    prob: np.ndarray,
    plan: TransitionPlan,
    p_init: np.ndarray,
    *,
    inplace: bool = False,
) -> np.ndarray:
    """Viterbi em banda com o mesmo resultado de ``librosa.sequence.viterbi``."""
    n_states, n_steps = prob.shape
    epsilon = _librosa_util.tiny(prob)
    # ``inplace`` evita uma cópia do tamanho da matriz de estados quando o
    # chamador não reutiliza ``prob`` depois do Viterbi.
    log_prob = prob if inplace else np.empty_like(prob)
    np.add(prob, epsilon, out=log_prob)
    np.log(log_prob, out=log_prob)
    decoder = _ViterbiBlockDecoder(n_states, n_steps, plan, p_init, epsilon)
    decoder.consume(log_prob.T)
    return decoder.finish()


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
    stage_memory: dict[str, dict[str, int]] | None = None,
    block_frames: int = _FRAME_BLOCK_SIZE,
    cancel_check: CancelCheck | None = None,
    progress: ProgressCallback | None = None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Executa o mesmo pYIN de ``librosa.pyin`` com estágios vetorizados.

    Espera sinal mono, finito e já validado pelo chamador. Os demais
    parâmetros seguem os padrões do ``librosa.pyin`` 0.11. ``stage_timings``,
    quando fornecido, acumula o tempo de cada etapa (diagnóstico/benchmark);
    não participa de nenhuma conta nem de cache.

    ``stage_memory``, quando fornecido e com ``tracemalloc`` ativo, registra
    por etapa o pico alocado pelo processo Python/NumPy (``before_bytes``,
    ``after_bytes``, ``peak_bytes`` e ``increment_peak_bytes``) sem alterar o
    resultado. Também é apenas diagnóstico.

    ``block_frames`` limita quantos frames o YIN e as observações processam
    por vez. Como cada frame é independente nesses estágios, o tamanho do bloco
    só muda o pico de memória e o tempo de execução; não altera nenhum valor.

    ``cancel_check`` e ``progress`` são opcionais e apenas observam o andamento:
    o verificador é chamado entre blocos/etapas e pode levantar uma exceção
    para interromper cooperativamente; o relato recebe a etapa atual e os
    frames já consumidos/totais. Nenhum dos dois altera contas ou resultados.
    """
    if block_frames < 1:
        raise ValueError("block_frames deve ser positivo.")

    def _check_cancelled() -> None:
        if cancel_check is not None:
            cancel_check()

    def _report(stage: str, completed: int | None, total: int | None) -> None:
        if progress is not None:
            progress(stage, completed, total)

    _check_cancelled()

    memory_enabled = stage_memory is not None
    if memory_enabled:
        import tracemalloc

        if not tracemalloc.is_tracing():
            raise RuntimeError("stage_memory requer tracemalloc.start() no chamador.")
        memory_samples: dict[str, list[tuple[int, int, int, int]]] = {}

        def _memory_begin() -> int:
            before, _peak = tracemalloc.get_traced_memory()
            tracemalloc.reset_peak()
            return before

        def _memory_end(name: str, before: int) -> None:
            current, peak = tracemalloc.get_traced_memory()
            memory_samples.setdefault(name, []).append(
                (before, current, peak, max(0, peak - before))
            )

        def _memory_store() -> None:
            if stage_memory is None:
                return
            for name, samples in memory_samples.items():
                stage_memory[name] = {
                    "calls": len(samples),
                    "before_bytes": min(sample[0] for sample in samples),
                    "after_bytes": max(sample[1] for sample in samples),
                    "peak_bytes": max(sample[2] for sample in samples),
                    "increment_peak_bytes": max(sample[3] for sample in samples),
                }

    stage_start = perf_counter() if stage_timings is not None else 0.0

    def _stage(name: str) -> None:
        nonlocal stage_start
        if stage_timings is not None:
            now = perf_counter()
            stage_timings[name] = stage_timings.get(name, 0.0) + now - stage_start
            stage_start = now

    if memory_enabled:
        memory_mark = _memory_begin()

    if hop_length is None:
        hop_length = frame_length // 4

    if center:
        padding = [(0, 0) for _ in y.shape]
        padding[-1] = (frame_length // 2, frame_length // 2)
        y = np.pad(y, padding, mode=_PAD_MODE)

    y_frames = _librosa_util.frame(y, frame_length=frame_length, hop_length=hop_length)
    _stage("framing")
    if memory_enabled:
        _memory_end("framing", memory_mark)
    _check_cancelled()

    min_period = int(np.floor(sr / fmax))
    max_period = min(int(np.ceil(sr / fmin)), frame_length - 1)

    thresholds, beta_probs = _threshold_prior()

    n_bins_per_semitone = int(np.ceil(1.0 / resolution))
    n_pitch_bins = int(np.floor(12 * n_bins_per_semitone * np.log2(fmax / fmin))) + 1

    max_semitones_per_frame = round(_MAX_TRANSITION_RATE * 12 * hop_length / sr)
    transition_width = max_semitones_per_frame * n_bins_per_semitone + 1
    if memory_enabled:
        memory_mark = _memory_begin()
    if stage_timings is not None:
        stage_start = perf_counter()
    plan = _transition_plan(n_pitch_bins, transition_width, _SWITCH_PROB)
    p_init = np.ones(2 * n_pitch_bins) / (2 * n_pitch_bins)
    _stage("transition_plan")
    if memory_enabled:
        _memory_end("transition_plan", memory_mark)

    n_states = 2 * n_pitch_bins
    n_frames = y_frames.shape[1]
    voiced_prob = np.empty((1, n_frames), dtype=np.float64)
    epsilon = _librosa_util.tiny(0.0)
    if memory_enabled:
        memory_mark = _memory_begin()
    if stage_timings is not None:
        setup_start = perf_counter()
    decoder = _ViterbiBlockDecoder(n_states, n_frames, plan, p_init, epsilon)
    if memory_enabled:
        _memory_end("viterbi", memory_mark)
    if stage_timings is not None:
        stage_timings["viterbi"] = stage_timings.get("viterbi", 0.0) + perf_counter() - setup_start
    _check_cancelled()

    for start in range(0, n_frames, block_frames):
        _check_cancelled()
        stop = min(start + block_frames, n_frames)
        if memory_enabled:
            memory_mark = _memory_begin()
        if stage_timings is not None:
            yin_start = perf_counter()
        _report("yin", start, n_frames)
        block_yin = _librosa_pitch._cumulative_mean_normalized_difference(
            y_frames[:, start:stop], min_period, max_period
        )
        block_shifts = _librosa_pitch._parabolic_interpolation(block_yin)
        if memory_enabled:
            _memory_end("yin", memory_mark)
        if stage_timings is not None:
            now = perf_counter()
            stage_timings["yin"] = stage_timings.get("yin", 0.0) + now - yin_start
            observations_start = now

        _check_cancelled()
        _report("observations", start, n_frames)
        if memory_enabled:
            memory_mark = _memory_begin()
        block_observation_probs, block_voiced_prob = _observation_probabilities(
            block_yin,
            block_shifts,
            sr=sr,
            thresholds=thresholds,
            beta_probs=beta_probs,
            min_period=min_period,
            fmin=fmin,
            n_pitch_bins=n_pitch_bins,
            n_bins_per_semitone=n_bins_per_semitone,
        )
        del block_yin, block_shifts
        voiced_prob[:, start:stop] = block_voiced_prob
        del block_voiced_prob
        if memory_enabled:
            _memory_end("observations", memory_mark)
        if stage_timings is not None:
            now = perf_counter()
            stage_timings["observations"] = (
                stage_timings.get("observations", 0.0) + now - observations_start
            )
            viterbi_start = now

        _check_cancelled()
        _report("viterbi", start, n_frames)
        if memory_enabled:
            memory_mark = _memory_begin()
        np.add(block_observation_probs, epsilon, out=block_observation_probs)
        np.log(block_observation_probs, out=block_observation_probs)
        decoder.consume(block_observation_probs.T)
        del block_observation_probs
        if memory_enabled:
            _memory_end("viterbi", memory_mark)
        if stage_timings is not None:
            stage_timings["viterbi"] = (
                stage_timings.get("viterbi", 0.0) + perf_counter() - viterbi_start
            )
        _report("viterbi", stop, n_frames)

    if memory_enabled:
        memory_mark = _memory_begin()
    if stage_timings is not None:
        finish_start = perf_counter()
    _check_cancelled()
    states = decoder.finish(cancel_check)
    if memory_enabled:
        _memory_end("viterbi", memory_mark)
    if stage_timings is not None:
        stage_timings["viterbi"] = stage_timings.get("viterbi", 0.0) + perf_counter() - finish_start
        stage_start = perf_counter()
    _check_cancelled()

    if memory_enabled:
        memory_mark = _memory_begin()
    freqs = fmin * 2 ** (np.arange(n_pitch_bins) / (12 * n_bins_per_semitone))
    f0 = freqs[states % n_pitch_bins]
    voiced_flag = states < n_pitch_bins
    if fill_na is not None:
        f0[~voiced_flag] = fill_na
    _stage("output")
    if memory_enabled:
        _memory_end("output", memory_mark)
        _memory_store()
    return f0, voiced_flag, voiced_prob[0]


__all__ = ["TransitionPlan", "pyin"]
