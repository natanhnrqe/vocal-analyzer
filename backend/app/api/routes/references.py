"""Endpoints da biblioteca de músicas de referência."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, Query, Response, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool

from app.api.dependencies import get_reference_service
from app.audio_engine.midi_import import MAX_MIDI_BYTES
from app.core.errors import AppError
from app.reference.errors import (
    ReferenceAudioError,
    ReferenceComparisonError,
    ReferenceError,
    ReferenceExtractionError,
    ReferenceMidiError,
    ReferenceNoteNotFound,
    ReferenceNotesNotFound,
    ReferenceNotFound,
    ReferenceStorageError,
    ReferenceValidationError,
)
from app.schemas.comparison import ComparisonResultModel
from app.schemas.reference import (
    ReferenceExtractionConfig,
    ReferenceMetadataUpdate,
    ReferenceNoteSequenceModel,
    ReferenceNoteUpdate,
    ReferencePitchTrajectoryModel,
    ReferenceStatusModel,
    ReferenceStatusUpdate,
    ReferenceTrackDetailModel,
    ReferenceTrackListModel,
    ReferenceTrackSummaryModel,
)
from app.services.reference_library import ReferenceLibraryService, VocalSource

router = APIRouter(prefix="/references", tags=["referências"])
Service = Annotated[ReferenceLibraryService, Depends(get_reference_service)]

_MEDIA_TYPES = {
    "WAV": "audio/wav",
    "MP3": "audio/mpeg",
    "FLAC": "audio/flac",
    "OGG": "audio/ogg",
    "M4A": "audio/mp4",
    "AAC": "audio/aac",
}


def _to_app_error(error: ReferenceError) -> AppError:
    if isinstance(error, ReferenceNotesNotFound):
        return AppError(str(error), code="reference_notes_not_found", status_code=404)
    if isinstance(error, ReferenceNoteNotFound):
        return AppError(str(error), code="reference_note_not_found", status_code=404)
    if isinstance(error, ReferenceNotFound):
        return AppError(str(error), code="reference_not_found", status_code=404)
    if isinstance(error, ReferenceMidiError):
        status_code = 413 if error.code == "midi_too_large" else 400
        return AppError(error.message, code=error.code, status_code=status_code)
    if isinstance(error, ReferenceExtractionError):
        status_code = 404 if error.code == "reference_audio_not_found" else 422
        if error.code == "reference_extraction_failed":
            status_code = 500
        if error.code in {"reference_extraction_busy", "reference_extraction_cancelled"}:
            status_code = 409
        return AppError(error.message, code=error.code, status_code=status_code)
    if isinstance(error, ReferenceComparisonError):
        status_code = 422 if error.code.startswith("comparison_") else 500
        return AppError(error.message, code=error.code, status_code=status_code)
    if isinstance(error, ReferenceAudioError):
        status_code = 413 if error.code in {"audio_too_large", "audio_too_long"} else 400
        return AppError(error.message, code=error.code, status_code=status_code)
    if isinstance(error, ReferenceStorageError):
        return AppError(
            "Não foi possível armazenar o áudio da referência.",
            code="reference_storage_error",
            status_code=500,
        )
    if isinstance(error, ReferenceValidationError):
        return AppError(str(error), code="invalid_reference", status_code=400)
    return AppError(str(error), code="reference_error", status_code=400)


@router.get(
    "",
    response_model=ReferenceTrackListModel,
    summary="Lista as músicas de referência",
)
async def list_references(service: Service) -> ReferenceTrackListModel:
    tracks = await run_in_threadpool(service.list_tracks)
    return ReferenceTrackListModel(
        items=[ReferenceTrackSummaryModel.from_domain(track) for track in tracks],
        total=len(tracks),
    )


@router.get("/extraction-config", response_model=ReferenceExtractionConfig)
async def get_extraction_config(service: Service) -> ReferenceExtractionConfig:
    return ReferenceExtractionConfig(separation_available=service.vocal_separation_available)


@router.post(
    "",
    response_model=ReferenceTrackDetailModel,
    status_code=201,
    summary="Importa um áudio e cria uma música de referência",
)
async def create_reference(
    title: Annotated[str, Form(min_length=1, max_length=200)],
    audio: Annotated[UploadFile, File(description="Arquivo de áudio da música.")],
    service: Service,
    artist: Annotated[str | None, Form(max_length=200)] = None,
    bpm: Annotated[float | None, Form(gt=0, le=400)] = None,
    key_signature: Annotated[str | None, Form(max_length=32)] = None,
    time_signature: Annotated[str | None, Form(max_length=16)] = None,
) -> ReferenceTrackDetailModel:
    data = await audio.read(service.max_audio_bytes + 1)
    try:
        track = await run_in_threadpool(
            service.create_track,
            title=title,
            data=data,
            original_name=audio.filename or "audio",
            artist=artist,
            bpm=bpm,
            key_signature=key_signature,
            time_signature=time_signature,
        )
    except ReferenceError as error:
        raise _to_app_error(error) from error
    finally:
        await audio.close()

    return ReferenceTrackDetailModel.from_domain(track)


@router.get(
    "/{track_id}",
    response_model=ReferenceTrackDetailModel,
    summary="Consulta uma música de referência",
)
async def get_reference(track_id: str, service: Service) -> ReferenceTrackDetailModel:
    try:
        track = await run_in_threadpool(service.get_track, track_id)
    except ReferenceError as error:
        raise _to_app_error(error) from error
    return ReferenceTrackDetailModel.from_domain(track)


@router.get(
    "/{track_id}/audio",
    summary="Reproduz o áudio original da referência",
    response_class=FileResponse,
)
async def get_reference_audio(track_id: str, service: Service) -> FileResponse:
    try:
        path, track = await run_in_threadpool(service.get_audio_path, track_id)
    except ReferenceError as error:
        raise _to_app_error(error) from error

    return FileResponse(
        path,
        media_type=_MEDIA_TYPES.get(track.audio.format, "application/octet-stream"),
        filename=track.audio.original_name,
        content_disposition_type="inline",
    )


@router.get(
    "/{track_id}/pitch-trajectory",
    response_model=ReferencePitchTrajectoryModel | None,
    summary="Consulta a trajetória vocal contínua da referência",
)
async def get_reference_pitch_trajectory(
    track_id: str, service: Service
) -> ReferencePitchTrajectoryModel | None:
    try:
        trajectory = await run_in_threadpool(service.get_pitch_trajectory, track_id)
    except ReferenceError as error:
        raise _to_app_error(error) from error
    if trajectory is None:
        return None
    return ReferencePitchTrajectoryModel.from_domain(trajectory)


@router.post(
    "/{track_id}/pitch-trajectory",
    response_model=ReferencePitchTrajectoryModel,
    summary="Extrai o contorno vocal preservando a sequência de notas",
)
async def extract_reference_pitch_trajectory(
    track_id: str,
    service: Service,
    source: Annotated[VocalSource, Query(description="Origem do vocal analisado.")] = "track",
    vocal: Annotated[UploadFile | None, File(description="Faixa vocal alinhada à música.")] = None,
) -> ReferencePitchTrajectoryModel:
    try:
        data = await vocal.read(service.max_audio_bytes + 1) if vocal is not None else None
        trajectory = await run_in_threadpool(
            service.extract_pitch_trajectory, track_id, source=source, vocal=data
        )
    except ReferenceError as error:
        raise _to_app_error(error) from error
    finally:
        if vocal is not None:
            await vocal.close()
    return ReferencePitchTrajectoryModel.from_domain(trajectory)


@router.patch(
    "/{track_id}",
    response_model=ReferenceTrackDetailModel,
    summary="Atualiza os metadados editáveis",
)
async def update_reference(
    track_id: str,
    payload: ReferenceMetadataUpdate,
    service: Service,
) -> ReferenceTrackDetailModel:
    changes = payload.model_dump(exclude_unset=True)
    try:
        track = await run_in_threadpool(service.update_metadata, track_id, changes)
    except ReferenceError as error:
        raise _to_app_error(error) from error
    return ReferenceTrackDetailModel.from_domain(track)


@router.put(
    "/{track_id}/status",
    response_model=ReferenceTrackDetailModel,
    summary="Atualiza o estado de processamento",
)
async def update_reference_status(
    track_id: str,
    payload: ReferenceStatusUpdate,
    service: Service,
) -> ReferenceTrackDetailModel:
    try:
        track = await run_in_threadpool(
            service.update_manual_processing_status, track_id, payload.status
        )
    except ReferenceError as error:
        raise _to_app_error(error) from error
    return ReferenceTrackDetailModel.from_domain(track)


@router.get(
    "/{track_id}/status",
    response_model=ReferenceStatusModel,
    summary="Consulta o estado de processamento",
)
async def get_reference_status(track_id: str, service: Service) -> ReferenceStatusModel:
    try:
        track, progress = await run_in_threadpool(service.get_status_snapshot, track_id)
    except ReferenceError as error:
        raise _to_app_error(error) from error
    return ReferenceStatusModel.from_domain(track, progress)


@router.post(
    "/{track_id}/cancel",
    response_model=ReferenceStatusModel,
    summary="Cancela cooperativamente a análise ativa da referência",
)
async def cancel_reference_processing(track_id: str, service: Service) -> ReferenceStatusModel:
    try:
        track, progress = await run_in_threadpool(service.request_cancellation, track_id)
    except ReferenceError as error:
        raise _to_app_error(error) from error
    return ReferenceStatusModel.from_domain(track, progress)


@router.get(
    "/{track_id}/notes",
    response_model=ReferenceNoteSequenceModel,
    summary="Consulta a sequência de notas esperadas",
)
async def get_reference_notes(track_id: str, service: Service) -> ReferenceNoteSequenceModel:
    try:
        sequence = await run_in_threadpool(service.get_note_sequence, track_id)
    except ReferenceError as error:
        raise _to_app_error(error) from error

    if sequence is None:
        raise AppError(
            "Esta referência ainda não possui sequência de notas.",
            code="reference_notes_not_found",
            status_code=404,
        )
    return ReferenceNoteSequenceModel.from_domain(sequence)


@router.post(
    "/{track_id}/notes/midi",
    response_model=ReferenceTrackDetailModel,
    summary="Importa um arquivo MIDI e substitui as notas esperadas",
)
async def import_reference_midi(
    track_id: str,
    midi: Annotated[UploadFile, File(description="Arquivo MIDI com as notas esperadas.")],
    service: Service,
) -> ReferenceTrackDetailModel:
    data = await midi.read(MAX_MIDI_BYTES + 1)
    try:
        track = await run_in_threadpool(service.import_midi_notes, track_id, data)
    except ReferenceError as error:
        raise _to_app_error(error) from error
    finally:
        await midi.close()
    return ReferenceTrackDetailModel.from_domain(track)


@router.post(
    "/{track_id}/notes/extract",
    response_model=ReferenceTrackDetailModel,
    summary="Extrai a melodia do áudio armazenado",
)
async def extract_reference_notes(
    track_id: str,
    service: Service,
    source: Annotated[VocalSource, Query(description="Origem do vocal analisado.")] = "track",
    vocal: Annotated[UploadFile | None, File(description="Faixa vocal alinhada à música.")] = None,
) -> ReferenceTrackDetailModel:
    try:
        data = await vocal.read(service.max_audio_bytes + 1) if vocal is not None else None
        track = await run_in_threadpool(service.extract_notes, track_id, source=source, vocal=data)
    except ReferenceError as error:
        raise _to_app_error(error) from error
    finally:
        if vocal is not None:
            await vocal.close()
    return ReferenceTrackDetailModel.from_domain(track)


@router.post(
    "/{track_id}/compare",
    response_model=ComparisonResultModel,
    summary="Compara uma execução enviada com as notas esperadas",
)
async def compare_reference_performance(
    track_id: str,
    audio: Annotated[UploadFile, File(description="Áudio da execução do usuário.")],
    service: Service,
    voice: Annotated[int | None, Query(ge=0, description="Voz da referência a comparar.")] = None,
    start_seconds: Annotated[
        float | None,
        Query(
            ge=0,
            description=(
                "Instante da referência em que a execução começa. Quando omitido, "
                "o alinhamento é estimado."
            ),
        ),
    ] = None,
) -> ComparisonResultModel:
    data = await audio.read(service.max_audio_bytes + 1)
    try:
        result = await run_in_threadpool(
            service.compare_performance,
            track_id,
            data,
            voice=voice,
            start_seconds=start_seconds,
        )
    except ReferenceError as error:
        raise _to_app_error(error) from error
    finally:
        await audio.close()
    return ComparisonResultModel.from_domain(result, service.comparison_config)


@router.patch(
    "/{track_id}/notes/{note_id}",
    response_model=ReferenceTrackDetailModel,
    summary="Atualiza uma nota esperada",
)
async def update_reference_note(
    track_id: str,
    note_id: str,
    payload: ReferenceNoteUpdate,
    service: Service,
) -> ReferenceTrackDetailModel:
    changes = payload.model_dump(exclude_unset=True, exclude_none=True)
    if "midi" in changes:
        changes["midi_note"] = changes.pop("midi")
    try:
        track = await run_in_threadpool(service.update_note, track_id, note_id, changes)
    except ReferenceError as error:
        raise _to_app_error(error) from error
    return ReferenceTrackDetailModel.from_domain(track)


@router.delete(
    "/{track_id}/notes/{note_id}",
    response_model=ReferenceTrackDetailModel,
    summary="Remove uma nota esperada",
)
async def delete_reference_note(
    track_id: str, note_id: str, service: Service
) -> ReferenceTrackDetailModel:
    try:
        track = await run_in_threadpool(service.delete_note, track_id, note_id)
    except ReferenceError as error:
        raise _to_app_error(error) from error
    return ReferenceTrackDetailModel.from_domain(track)


@router.post(
    "/{track_id}/notes/review",
    response_model=ReferenceTrackDetailModel,
    summary="Marca a sequência de notas como revisada",
)
async def review_reference_notes(track_id: str, service: Service) -> ReferenceTrackDetailModel:
    try:
        track = await run_in_threadpool(service.review_notes, track_id)
    except ReferenceError as error:
        raise _to_app_error(error) from error
    return ReferenceTrackDetailModel.from_domain(track)


@router.delete(
    "/{track_id}",
    status_code=204,
    response_class=Response,
    summary="Exclui uma referência e o áudio associado",
)
async def delete_reference(track_id: str, service: Service) -> Response:
    try:
        await run_in_threadpool(service.delete_track, track_id)
    except ReferenceError as error:
        raise _to_app_error(error) from error
    return Response(status_code=204)
