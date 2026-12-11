"""Comparação determinística entre uma execução e as notas de referência.

Este módulo é puro: recebe notas já segmentadas (referência e execução) e
devolve alinhamento, avaliação por nota e pontuação. Não depende de HTTP,
Pydantic, Librosa, SQLite ou da biblioteca de referências, então pode ser
testado com sequências sintéticas.

Convenções:

- Tempo em segundos. As notas da execução são deslocadas para a linha do tempo
  da referência por um deslocamento global ``offset`` tal que
  ``tempo_referencia = tempo_execucao - offset``.
- ``midi`` é a nota temperada mais próxima; ``cents`` é o desvio residual da
  execução em relação a ela. A altura efetiva é ``midi + cents/100``.
- A comparação é monofônica: cada nota de referência casa com no máximo uma
  nota executada e vice-versa. Referências polifônicas são avaliadas nota a
  nota, mas a execução deve ser uma melodia.
"""

from __future__ import annotations

import math
from bisect import bisect_left, bisect_right
from collections import Counter
from dataclasses import dataclass, replace
from enum import StrEnum
from statistics import fmean
from typing import Final

from app.audio_engine.contracts import AlgorithmInfo
from app.audio_engine.notes import NOTE_NAMES, midi_to_frequency

CENTS_PER_SEMITONE: Final = 100.0
CENTS_PER_OCTAVE: Final = 1200.0
_TIME_EPSILON: Final = 1e-9
_MAX_ALIGNMENT_SAMPLE: Final = 200


class NoteVerdict(StrEnum):
    """Classificação de uma nota ou de uma ausência na comparação."""

    CORRECT = "correct"
    SHARP = "sharp"
    FLAT = "flat"
    OCTAVE = "octave"
    WRONG_NOTE = "wrong_note"
    MISSED = "missed"
    EXTRA = "extra"


@dataclass(frozen=True, slots=True)
class ComparableNote:
    """Nota neutra usada pelos dois lados da comparação.

    O início pode ser negativo depois do alinhamento (quando a execução começa
    antes do instante zero da referência); o fim precisa continuar sendo maior
    que o início.
    """

    id: str
    midi_note: int
    start_seconds: float
    end_seconds: float
    cents: float = 0.0
    confidence: float = 1.0

    def __post_init__(self) -> None:
        if not isinstance(self.id, str) or not self.id.strip():
            raise ValueError("id não pode ser vazio.")
        if isinstance(self.midi_note, bool) or not isinstance(self.midi_note, int):
            raise ValueError("midi_note deve ser inteiro.")
        if not 0 <= self.midi_note <= 127:
            raise ValueError("midi_note deve estar entre 0 e 127.")
        for field_name, value in (
            ("start_seconds", self.start_seconds),
            ("end_seconds", self.end_seconds),
            ("cents", self.cents),
            ("confidence", self.confidence),
        ):
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ValueError(f"{field_name} deve ser numérico.")
            if not math.isfinite(float(value)):
                raise ValueError(f"{field_name} deve ser finito.")
        if self.end_seconds <= self.start_seconds + _TIME_EPSILON:
            raise ValueError("end_seconds deve ser maior que start_seconds.")
        if not -50.0 <= self.cents <= 50.0:
            raise ValueError("cents deve estar entre -50 e 50.")
        if not 0.0 <= self.confidence <= 1.0:
            raise ValueError("confidence deve estar entre 0 e 1.")

    @property
    def duration_seconds(self) -> float:
        return self.end_seconds - self.start_seconds

    @property
    def name(self) -> str:
        return NOTE_NAMES[self.midi_note % 12]

    @property
    def octave(self) -> int:
        return self.midi_note // 12 - 1

    @property
    def effective_midi(self) -> float:
        return self.midi_note + self.cents / CENTS_PER_SEMITONE

    @property
    def frequency_hz(self) -> float:
        return midi_to_frequency(self.effective_midi)

    @property
    def label(self) -> str:
        return f"{self.name}{self.octave}"


@dataclass(frozen=True, slots=True)
class ComparisonConfig:
    """Tolerâncias e pesos da comparação.

    Os padrões são deliberadamente simples e documentados:

    - ``match_window_seconds``: distância máxima de ataque para considerar que
      duas notas podem ser a mesma.
    - ``onset_tolerance_seconds``: desvio de tempo que ainda pontua; acima
      disso a componente de timing vai a zero.
    - ``duration_tolerance_ratio``: desvio relativo de duração que ainda pontua.
    - ``pitch_tolerance_cents``: faixa considerada afinada.
    - ``wrong_note_cents``: acima disso a nota é tratada como nota errada, não
      apenas desafinação.
    - ``alignment_max_seconds``: deslocamento global máximo procurado.
    """

    match_window_seconds: float = 0.6
    onset_tolerance_seconds: float = 0.25
    duration_tolerance_ratio: float = 0.5
    pitch_tolerance_cents: float = 50.0
    wrong_note_cents: float = 250.0
    octave_tolerance_cents: float = 50.0
    alignment_max_seconds: float = 30.0
    alignment_candidates: int = 24

    def __post_init__(self) -> None:
        for name in (
            "match_window_seconds",
            "onset_tolerance_seconds",
            "duration_tolerance_ratio",
            "pitch_tolerance_cents",
            "wrong_note_cents",
            "octave_tolerance_cents",
            "alignment_max_seconds",
        ):
            value = getattr(self, name)
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ValueError(f"{name} deve ser numérico.")
            if not math.isfinite(float(value)) or value <= 0:
                raise ValueError(f"{name} deve ser finito e positivo.")
        if self.wrong_note_cents <= self.pitch_tolerance_cents:
            raise ValueError("wrong_note_cents deve ser maior que pitch_tolerance_cents.")
        if self.octave_tolerance_cents >= CENTS_PER_OCTAVE:
            raise ValueError("octave_tolerance_cents deve ser menor que uma oitava.")
        if (
            isinstance(self.alignment_candidates, bool)
            or not isinstance(self.alignment_candidates, int)
            or self.alignment_candidates < 1
        ):
            raise ValueError("alignment_candidates deve ser um inteiro positivo.")


@dataclass(frozen=True, slots=True)
class Alignment:
    """Deslocamento global estimado entre execução e referência."""

    offset_seconds: float
    confidence: float


@dataclass(frozen=True, slots=True)
class NoteAssessment:
    """Resultado da comparação de uma nota (ou de uma ausência)."""

    verdict: NoteVerdict
    reference_note_id: str | None
    user_note_id: str | None
    reference_start_seconds: float | None
    reference_end_seconds: float | None
    reference_midi: int | None
    user_start_seconds: float | None
    user_end_seconds: float | None
    user_midi: int | None
    cents_offset: float | None
    timing_offset_seconds: float | None
    duration_ratio: float | None
    pitch_score: float
    timing_score: float
    duration_score: float
    score: float


@dataclass(frozen=True, slots=True)
class ComparisonPitchSample:
    """Amostra de F0 da execução já projetada na linha do tempo da referência.

    ``frequency_hz`` nulo representa uma lacuna explícita (frame não vozeado).
    O tempo pode ser negativo quando a execução começa antes do instante zero
    da referência; a renderização só mostra o que cai na janela visível.
    """

    time_seconds: float
    frequency_hz: float | None
    confidence: float

    def __post_init__(self) -> None:
        if (
            isinstance(self.time_seconds, bool)
            or not isinstance(self.time_seconds, (int, float))
            or not math.isfinite(float(self.time_seconds))
        ):
            raise ValueError("time_seconds deve ser finito.")
        if self.frequency_hz is not None and (
            isinstance(self.frequency_hz, bool)
            or not isinstance(self.frequency_hz, (int, float))
            or not math.isfinite(float(self.frequency_hz))
            or self.frequency_hz <= 0
        ):
            raise ValueError("frequency_hz deve ser finito e positivo quando presente.")
        if (
            isinstance(self.confidence, bool)
            or not isinstance(self.confidence, (int, float))
            or not math.isfinite(float(self.confidence))
            or not 0.0 <= self.confidence <= 1.0
        ):
            raise ValueError("confidence deve estar entre 0 e 1.")


@dataclass(frozen=True, slots=True)
class ComparisonSummary:
    """Agregado determinístico para a pontuação e o relatório."""

    total_reference_notes: int
    evaluated_reference_notes: int
    correct: int
    sharp: int
    flat: int
    octave: int
    wrong_note: int
    missed: int
    extra: int
    overall_score: float
    pitch_accuracy: float
    timing_accuracy: float
    duration_accuracy: float
    mean_absolute_cents: float | None
    alignment_offset_seconds: float
    alignment_confidence: float


@dataclass(frozen=True, slots=True)
class ComparisonResult:
    """Resultado completo, pronto para ser serializado na borda HTTP."""

    alignment: Alignment
    reference_notes: tuple[ComparableNote, ...]
    user_notes: tuple[ComparableNote, ...]
    assessments: tuple[NoteAssessment, ...]
    summary: ComparisonSummary
    algorithm: AlgorithmInfo | None = None
    warnings: tuple[str, ...] = ()
    user_pitch_samples: tuple[ComparisonPitchSample, ...] = ()


def _pitch_weight(reference_midi: int, user_midi: int) -> float:
    """Peso de altura usado só para escolher o melhor alinhamento global."""
    interval = abs(user_midi - reference_midi)
    if interval <= 1:
        return 1.0
    if interval in (12, 24, 36, 48):
        return 0.45
    return 0.05


def _alignment_sample(notes: tuple[ComparableNote, ...]) -> tuple[ComparableNote, ...]:
    if len(notes) <= _MAX_ALIGNMENT_SAMPLE:
        return notes
    step = max(1, math.ceil(len(notes) / _MAX_ALIGNMENT_SAMPLE))
    return notes[::step]


def _alignment_score(
    reference: tuple[ComparableNote, ...],
    user: tuple[ComparableNote, ...],
    shift: float,
    config: ComparisonConfig,
) -> float:
    if not reference or not user:
        return 0.0

    aligned = sorted((note.start_seconds - shift, note.midi_note) for note in user)
    starts = [item[0] for item in aligned]
    total = 0.0
    for note in reference:
        index = bisect_left(starts, note.start_seconds)
        best = 0.0
        for candidate in (index - 1, index, index + 1):
            if not 0 <= candidate < len(aligned):
                continue
            candidate_start, candidate_midi = aligned[candidate]
            difference = abs(candidate_start - note.start_seconds)
            if difference > config.match_window_seconds:
                continue
            timing = 1.0 - difference / config.match_window_seconds
            best = max(best, timing * _pitch_weight(note.midi_note, candidate_midi))
        total += best
    return total / len(reference)


def estimate_alignment(
    reference: tuple[ComparableNote, ...],
    user: tuple[ComparableNote, ...],
    config: ComparisonConfig | None = None,
) -> Alignment:
    """Estima o deslocamento global mais consistente entre as duas sequências.

    Os candidatos vêm dos pares de inícios (primeiras notas de cada lado). A
    pontuação favorece notas próximas no tempo e com altura igual ou múltipla
    de oitava. Empates preferem o deslocamento de menor magnitude.
    """
    effective = config or ComparisonConfig()
    if not reference or not user:
        return Alignment(offset_seconds=0.0, confidence=0.0)

    reference_sample = _alignment_sample(reference)
    user_sample = _alignment_sample(user)
    limit = effective.alignment_candidates
    candidates: set[float] = {0.0}
    for reference_note in reference_sample[:limit]:
        for user_note in user_sample[:limit]:
            shift = user_note.start_seconds - reference_note.start_seconds
            if abs(shift) <= effective.alignment_max_seconds + _TIME_EPSILON:
                candidates.add(round(shift, 6))

    best_shift = 0.0
    best_score = -1.0
    for shift in candidates:
        score = _alignment_score(reference_sample, user_sample, shift, effective)
        if score > best_score + _TIME_EPSILON or (
            abs(score - best_score) <= _TIME_EPSILON and abs(shift) < abs(best_shift)
        ):
            best_shift = shift
            best_score = score

    return Alignment(offset_seconds=best_shift, confidence=max(0.0, min(1.0, best_score)))


def _classify(cents: float, config: ComparisonConfig) -> NoteVerdict:
    if abs(cents) <= config.pitch_tolerance_cents:
        return NoteVerdict.CORRECT

    octaves = round(cents / CENTS_PER_OCTAVE)
    if octaves != 0 and abs(cents - octaves * CENTS_PER_OCTAVE) <= config.octave_tolerance_cents:
        return NoteVerdict.OCTAVE
    if abs(cents) > config.wrong_note_cents:
        return NoteVerdict.WRONG_NOTE
    return NoteVerdict.SHARP if cents > 0 else NoteVerdict.FLAT


def _pitch_score(verdict: NoteVerdict, cents: float, config: ComparisonConfig) -> float:
    if verdict is NoteVerdict.CORRECT:
        return max(0.0, 1.0 - 0.5 * abs(cents) / config.pitch_tolerance_cents)
    if verdict in {NoteVerdict.SHARP, NoteVerdict.FLAT}:
        span = config.wrong_note_cents - config.pitch_tolerance_cents
        return max(0.0, 0.5 * (1.0 - (abs(cents) - config.pitch_tolerance_cents) / span))
    return 0.0


def _timing_score(offset_seconds: float, config: ComparisonConfig) -> float:
    return max(0.0, 1.0 - abs(offset_seconds) / config.onset_tolerance_seconds)


def _duration_score(ratio: float, config: ComparisonConfig) -> float:
    return max(0.0, 1.0 - abs(ratio - 1.0) / config.duration_tolerance_ratio)


def _note_score(pitch: float, timing: float, duration: float) -> float:
    return max(0.0, min(1.0, 0.6 * pitch + 0.2 * timing + 0.2 * duration))


def _build_assessment(
    reference: ComparableNote,
    user: ComparableNote | None,
    config: ComparisonConfig,
) -> NoteAssessment:
    if user is None:
        return NoteAssessment(
            verdict=NoteVerdict.MISSED,
            reference_note_id=reference.id,
            user_note_id=None,
            reference_start_seconds=reference.start_seconds,
            reference_end_seconds=reference.end_seconds,
            reference_midi=reference.midi_note,
            user_start_seconds=None,
            user_end_seconds=None,
            user_midi=None,
            cents_offset=None,
            timing_offset_seconds=None,
            duration_ratio=None,
            pitch_score=0.0,
            timing_score=0.0,
            duration_score=0.0,
            score=0.0,
        )

    cents = (user.effective_midi - reference.midi_note) * CENTS_PER_SEMITONE
    verdict = _classify(cents, config)
    timing_offset = user.start_seconds - reference.start_seconds
    ratio = user.duration_seconds / reference.duration_seconds
    pitch_score = _pitch_score(verdict, cents, config)
    timing_score = _timing_score(timing_offset, config)
    duration_score = _duration_score(ratio, config)
    return NoteAssessment(
        verdict=verdict,
        reference_note_id=reference.id,
        user_note_id=user.id,
        reference_start_seconds=reference.start_seconds,
        reference_end_seconds=reference.end_seconds,
        reference_midi=reference.midi_note,
        user_start_seconds=user.start_seconds,
        user_end_seconds=user.end_seconds,
        user_midi=user.midi_note,
        cents_offset=cents,
        timing_offset_seconds=timing_offset,
        duration_ratio=ratio,
        pitch_score=pitch_score,
        timing_score=timing_score,
        duration_score=duration_score,
        score=_note_score(pitch_score, timing_score, duration_score),
    )


def _extra_assessment(user: ComparableNote) -> NoteAssessment:
    return NoteAssessment(
        verdict=NoteVerdict.EXTRA,
        reference_note_id=None,
        user_note_id=user.id,
        reference_start_seconds=None,
        reference_end_seconds=None,
        reference_midi=None,
        user_start_seconds=user.start_seconds,
        user_end_seconds=user.end_seconds,
        user_midi=user.midi_note,
        cents_offset=None,
        timing_offset_seconds=None,
        duration_ratio=None,
        pitch_score=0.0,
        timing_score=0.0,
        duration_score=0.0,
        score=0.0,
    )


def compare_notes(
    reference: tuple[ComparableNote, ...],
    user: tuple[ComparableNote, ...],
    *,
    offset_seconds: float | None = None,
    config: ComparisonConfig | None = None,
) -> ComparisonResult:
    """Compara a execução com a referência e calcula a pontuação.

    ``offset_seconds`` fixa o deslocamento ``execução - referência``; quando
    omitido, ele é estimado. Apenas as notas de referência no trecho executado
    entram na avaliação, para que um trecho curto não seja penalizado pelas
    notas restantes da música.
    """
    effective = config or ComparisonConfig()
    reference = tuple(sorted(reference, key=lambda note: (note.start_seconds, note.midi_note)))
    user = tuple(sorted(user, key=lambda note: (note.start_seconds, note.midi_note)))
    if not reference:
        raise ValueError("A referência não possui notas para comparar.")
    if not user:
        raise ValueError("A execução não possui notas estáveis para comparar.")

    if offset_seconds is None:
        alignment = estimate_alignment(reference, user, effective)
    else:
        if isinstance(offset_seconds, bool) or not isinstance(offset_seconds, (int, float)):
            raise ValueError("offset_seconds deve ser numérico.")
        if not math.isfinite(float(offset_seconds)):
            raise ValueError("offset_seconds deve ser finito.")
        alignment = Alignment(offset_seconds=float(offset_seconds), confidence=1.0)

    offset = alignment.offset_seconds
    aligned_user = tuple(
        replace(
            note,
            start_seconds=note.start_seconds - offset,
            end_seconds=note.end_seconds - offset,
        )
        for note in user
    )
    aligned_user = tuple(
        sorted(aligned_user, key=lambda note: (note.start_seconds, note.midi_note))
    )

    window_start = min(note.start_seconds for note in aligned_user)
    window_end = max(note.end_seconds for note in aligned_user)
    evaluated = tuple(
        note
        for note in reference
        if note.end_seconds >= window_start - effective.match_window_seconds - _TIME_EPSILON
        and note.start_seconds <= window_end + effective.match_window_seconds + _TIME_EPSILON
    )
    if not evaluated:
        raise ValueError("Nenhuma nota de referência cai no trecho executado.")

    starts = [note.start_seconds for note in aligned_user]
    candidates: list[tuple[float, int, int]] = []
    for reference_index, reference_note in enumerate(evaluated):
        low = bisect_left(starts, reference_note.start_seconds - effective.match_window_seconds)
        high = bisect_right(starts, reference_note.start_seconds + effective.match_window_seconds)
        for user_index in range(low, high):
            difference = abs(aligned_user[user_index].start_seconds - reference_note.start_seconds)
            timing_cost = difference / effective.match_window_seconds
            pitch_cost = (
                min(abs(aligned_user[user_index].midi_note - reference_note.midi_note), 12) / 12
            )
            candidates.append((timing_cost + 0.35 * pitch_cost, reference_index, user_index))

    candidates.sort()
    matched_reference: dict[int, int] = {}
    matched_user: set[int] = set()
    for _cost, reference_index, user_index in candidates:
        if reference_index in matched_reference or user_index in matched_user:
            continue
        matched_reference[reference_index] = user_index
        matched_user.add(user_index)

    assessments: list[NoteAssessment] = []
    for reference_index, reference_note in enumerate(evaluated):
        user_index = matched_reference.get(reference_index)
        user_note = aligned_user[user_index] if user_index is not None else None
        assessments.append(_build_assessment(reference_note, user_note, effective))

    extras = [
        _extra_assessment(aligned_user[index])
        for index in range(len(aligned_user))
        if index not in matched_user
    ]
    assessments.extend(extras)
    assessments.sort(
        key=lambda item: (
            item.reference_start_seconds
            if item.reference_start_seconds is not None
            else item.user_start_seconds or 0.0,
            item.verdict,
        )
    )

    counts = Counter(item.verdict for item in assessments)
    matched_assessments = [
        item for item in assessments if item.verdict not in {NoteVerdict.MISSED, NoteVerdict.EXTRA}
    ]
    evaluated_count = len(evaluated)
    denominator = evaluated_count + len(extras)
    total_score = sum(item.score for item in matched_assessments)
    overall_score = 100.0 * total_score / denominator if denominator else 0.0

    cents_values = [
        abs(item.cents_offset) for item in matched_assessments if item.cents_offset is not None
    ]
    mean_cents = fmean(cents_values) if cents_values else None
    timing_accuracy = (
        fmean(item.timing_score for item in matched_assessments) if matched_assessments else 0.0
    )
    duration_accuracy = (
        fmean(item.duration_score for item in matched_assessments) if matched_assessments else 0.0
    )
    correct = counts[NoteVerdict.CORRECT]
    pitch_accuracy = correct / evaluated_count if evaluated_count else 0.0

    summary = ComparisonSummary(
        total_reference_notes=len(reference),
        evaluated_reference_notes=evaluated_count,
        correct=correct,
        sharp=counts[NoteVerdict.SHARP],
        flat=counts[NoteVerdict.FLAT],
        octave=counts[NoteVerdict.OCTAVE],
        wrong_note=counts[NoteVerdict.WRONG_NOTE],
        missed=counts[NoteVerdict.MISSED],
        extra=counts[NoteVerdict.EXTRA],
        overall_score=overall_score,
        pitch_accuracy=pitch_accuracy,
        timing_accuracy=timing_accuracy,
        duration_accuracy=duration_accuracy,
        mean_absolute_cents=mean_cents,
        alignment_offset_seconds=alignment.offset_seconds,
        alignment_confidence=alignment.confidence,
    )

    warnings: list[str] = []
    if extras:
        warnings.append(f"{len(extras)} nota(s) executada(s) sem correspondência na referência.")
    if counts[NoteVerdict.OCTAVE]:
        warnings.append(
            f"{counts[NoteVerdict.OCTAVE]} nota(s) com erro de oitava; verifique se a "
            "referência usa a mesma oitava da sua voz."
        )

    return ComparisonResult(
        alignment=alignment,
        reference_notes=tuple(evaluated),
        user_notes=aligned_user,
        assessments=tuple(assessments),
        summary=summary,
        warnings=tuple(warnings),
    )


__all__ = [
    "Alignment",
    "ComparableNote",
    "ComparisonConfig",
    "ComparisonResult",
    "ComparisonSummary",
    "NoteAssessment",
    "NoteVerdict",
    "compare_notes",
    "estimate_alignment",
]
