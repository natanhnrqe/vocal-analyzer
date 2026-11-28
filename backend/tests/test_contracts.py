"""Testes dos contratos de domínio e dos schemas Pydantic."""

import pytest
from pydantic import ValidationError

from app.audio_engine.contracts import (
    AlgorithmInfo,
    AnalysisResult,
    AudioMetadata,
    NoteEvent,
    PitchFrame,
)
from app.schemas.analysis import (
    AnalysisResultModel,
    NoteEventModel,
    PitchFrameModel,
)


def make_frame(time_seconds: float, frequency_hz: float | None, confidence: float = 0.9):
    return PitchFrame(
        time_seconds=time_seconds,
        frequency_hz=frequency_hz,
        confidence=confidence,
        voiced=frequency_hz is not None,
    )


def make_analysis(frames: tuple[PitchFrame, ...], notes: tuple[NoteEvent, ...] = ()):
    return AnalysisResult(
        audio=AudioMetadata(sample_rate_hz=22050, duration_seconds=2.0, channels=1),
        pitch_frames=frames,
        notes=notes,
        algorithm=AlgorithmInfo(
            name="librosa.pyin",
            version="0.11.0",
            parameters={"fmin_hz": 65.0, "fmax_hz": 1000.0},
        ),
    )


class TestPitchFrame:
    def test_voiced_frame_keeps_frequency(self) -> None:
        frame = make_frame(0.5, 220.0, confidence=0.8)

        assert frame.voiced is True
        assert frame.frequency_hz == 220.0
        assert frame.time_seconds == 0.5

    def test_unvoiced_frame_has_no_frequency(self) -> None:
        frame = make_frame(0.0, None, confidence=0.0)

        assert frame.voiced is False
        assert frame.frequency_hz is None

    @pytest.mark.parametrize(
        ("voiced", "frequency_hz"),
        [(True, None), (False, 220.0)],
    )
    def test_voicing_and_frequency_must_agree(
        self, voiced: bool, frequency_hz: float | None
    ) -> None:
        with pytest.raises(ValueError):
            PitchFrame(
                time_seconds=0.0,
                frequency_hz=frequency_hz,
                confidence=0.5,
                voiced=voiced,
            )

    @pytest.mark.parametrize("confidence", [-0.1, 1.1, float("nan")])
    def test_confidence_must_be_in_unit_interval(self, confidence: float) -> None:
        with pytest.raises(ValueError):
            make_frame(0.0, 220.0, confidence=confidence)

    @pytest.mark.parametrize("time_seconds", [-0.1, float("nan"), float("inf")])
    def test_time_must_be_finite_and_non_negative(self, time_seconds: float) -> None:
        with pytest.raises(ValueError):
            make_frame(time_seconds, 220.0)

    @pytest.mark.parametrize("frequency_hz", [0.0, -5.0, float("inf")])
    def test_frequency_must_be_positive_and_finite(self, frequency_hz: float) -> None:
        with pytest.raises(ValueError):
            make_frame(0.0, frequency_hz)


class TestNoteEvent:
    def test_from_frequency_derives_note_fields(self) -> None:
        note = NoteEvent.from_frequency(
            start_seconds=0.5,
            end_seconds=1.25,
            frequency_hz=440.0,
            confidence=0.9,
        )

        assert note.name == "A"
        assert note.octave == 4
        assert note.midi == 69
        assert note.cents == pytest.approx(0.0)
        assert note.duration_seconds == pytest.approx(0.75)

    def test_pitch_curve_is_preserved(self) -> None:
        note = NoteEvent.from_frequency(
            start_seconds=0.0,
            end_seconds=1.0,
            frequency_hz=440.0,
            confidence=0.9,
            pitch_curve_hz=(438.0, 440.0, 442.0),
        )

        assert note.pitch_curve_hz == (438.0, 440.0, 442.0)

    def test_end_must_be_after_start(self) -> None:
        with pytest.raises(ValueError):
            NoteEvent.from_frequency(
                start_seconds=1.0,
                end_seconds=1.0,
                frequency_hz=440.0,
                confidence=0.9,
            )

    def test_midi_must_match_name_and_octave(self) -> None:
        with pytest.raises(ValueError):
            NoteEvent(
                start_seconds=0.0,
                end_seconds=1.0,
                frequency_hz=440.0,
                midi=69,
                name="B",
                octave=4,
                cents=0.0,
                confidence=0.9,
            )

    @pytest.mark.parametrize("midi", [-1, 128])
    def test_midi_must_be_in_range(self, midi: int) -> None:
        with pytest.raises(ValueError):
            NoteEvent(
                start_seconds=0.0,
                end_seconds=1.0,
                frequency_hz=440.0,
                midi=midi,
                name="A",
                octave=4,
                cents=0.0,
                confidence=0.9,
            )

    def test_cents_must_stay_near_nearest_note(self) -> None:
        with pytest.raises(ValueError):
            NoteEvent(
                start_seconds=0.0,
                end_seconds=1.0,
                frequency_hz=440.0,
                midi=69,
                name="A",
                octave=4,
                cents=60.0,
                confidence=0.9,
            )

    def test_empty_pitch_curve_is_rejected(self) -> None:
        with pytest.raises(ValueError):
            NoteEvent.from_frequency(
                start_seconds=0.0,
                end_seconds=1.0,
                frequency_hz=440.0,
                confidence=0.9,
                pitch_curve_hz=(),
            )


class TestAnalysisResult:
    def test_accepts_ordered_frames_and_notes(self) -> None:
        note = NoteEvent.from_frequency(
            start_seconds=0.5,
            end_seconds=1.5,
            frequency_hz=220.0,
            confidence=0.8,
        )
        result = make_analysis(
            frames=(make_frame(0.0, None), make_frame(0.1, 220.0)),
            notes=(note,),
        )

        assert len(result.pitch_frames) == 2
        assert result.notes == (note,)

    def test_rejects_unsorted_frames(self) -> None:
        with pytest.raises(ValueError):
            make_analysis(frames=(make_frame(0.2, 220.0), make_frame(0.1, 220.0)))

    def test_rejects_frame_after_audio_duration(self) -> None:
        with pytest.raises(ValueError):
            make_analysis(frames=(make_frame(2.5, 220.0),))

    def test_rejects_note_after_audio_duration(self) -> None:
        note = NoteEvent.from_frequency(
            start_seconds=1.5,
            end_seconds=2.5,
            frequency_hz=220.0,
            confidence=0.8,
        )
        with pytest.raises(ValueError):
            make_analysis(frames=(make_frame(0.0, 220.0),), notes=(note,))

    def test_rejects_empty_analysis_id(self) -> None:
        with pytest.raises(ValueError):
            AnalysisResult(
                audio=AudioMetadata(sample_rate_hz=22050, duration_seconds=1.0, channels=1),
                pitch_frames=(),
                notes=(),
                algorithm=AlgorithmInfo(name="pyin", version="1", parameters={}),
                analysis_id="",
            )

    def test_rejects_empty_warning(self) -> None:
        with pytest.raises(ValueError):
            AnalysisResult(
                audio=AudioMetadata(sample_rate_hz=22050, duration_seconds=1.0, channels=1),
                pitch_frames=(),
                notes=(),
                algorithm=AlgorithmInfo(name="pyin", version="1", parameters={}),
                warnings=("",),
            )


class TestMetadataAndAlgorithm:
    @pytest.mark.parametrize("sample_rate", [0, -1])
    def test_sample_rate_must_be_positive(self, sample_rate: int) -> None:
        with pytest.raises(ValueError):
            AudioMetadata(sample_rate_hz=sample_rate, duration_seconds=1.0, channels=1)

    def test_duration_and_channels_must_be_positive(self) -> None:
        with pytest.raises(ValueError):
            AudioMetadata(sample_rate_hz=22050, duration_seconds=0.0, channels=1)
        with pytest.raises(ValueError):
            AudioMetadata(sample_rate_hz=22050, duration_seconds=1.0, channels=0)

    def test_parameters_are_read_only(self) -> None:
        info = AlgorithmInfo(name="pyin", version="1", parameters={"fmin_hz": 65.0})

        with pytest.raises(TypeError):
            info.parameters["fmin_hz"] = 100.0  # type: ignore[index]

    def test_parameters_must_be_json_scalars(self) -> None:
        with pytest.raises(ValueError):
            AlgorithmInfo(name="pyin", version="1", parameters={"bad": [1, 2]})


class TestPydanticSchemas:
    def test_pitch_frame_roundtrip(self) -> None:
        frame = make_frame(0.25, None, confidence=0.1)
        model = PitchFrameModel.from_domain(frame)

        assert model.model_dump() == {
            "time_seconds": 0.25,
            "frequency_hz": None,
            "confidence": 0.1,
            "voiced": False,
        }

    def test_pitch_frame_rejects_inconsistent_voicing(self) -> None:
        with pytest.raises(ValidationError):
            PitchFrameModel(
                time_seconds=0.0,
                frequency_hz=None,
                confidence=0.5,
                voiced=True,
            )

    def test_note_event_includes_computed_duration(self) -> None:
        note = NoteEvent.from_frequency(
            start_seconds=0.5,
            end_seconds=1.25,
            frequency_hz=440.0,
            confidence=0.9,
        )
        dumped = NoteEventModel.from_domain(note).model_dump()

        assert dumped["duration_seconds"] == pytest.approx(0.75)
        assert dumped["name"] == "A"
        assert dumped["octave"] == 4

    def test_note_event_rejects_end_before_start(self) -> None:
        with pytest.raises(ValidationError):
            NoteEventModel(
                start_seconds=1.0,
                end_seconds=0.5,
                frequency_hz=440.0,
                midi=69,
                name="A",
                octave=4,
                cents=0.0,
                confidence=0.9,
            )

    def test_analysis_result_roundtrip(self) -> None:
        result = make_analysis(
            frames=(make_frame(0.0, None), make_frame(0.1, 220.0)),
        )
        dumped = AnalysisResultModel.from_domain(result).model_dump()

        assert dumped["audio"] == {
            "sample_rate_hz": 22050,
            "duration_seconds": 2.0,
            "channels": 1,
        }
        assert dumped["algorithm"]["name"] == "librosa.pyin"
        assert dumped["pitch_frames"][1]["frequency_hz"] == 220.0
        assert dumped["notes"] == []

    def test_analysis_result_rejects_unsorted_frames(self) -> None:
        with pytest.raises(ValidationError):
            AnalysisResultModel(
                audio={
                    "sample_rate_hz": 22050,
                    "duration_seconds": 2.0,
                    "channels": 1,
                },
                pitch_frames=[
                    {
                        "time_seconds": 0.2,
                        "frequency_hz": 220.0,
                        "confidence": 0.9,
                        "voiced": True,
                    },
                    {
                        "time_seconds": 0.1,
                        "frequency_hz": 220.0,
                        "confidence": 0.9,
                        "voiced": True,
                    },
                ],
                notes=[],
                algorithm={"name": "pyin", "version": "1", "parameters": {}},
            )
