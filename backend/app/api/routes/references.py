"""Endpoints da biblioteca de músicas de referência."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, File, Form, Response, UploadFile
from starlette.concurrency import run_in_threadpool

from app.api.dependencies import get_reference_service
from app.core.errors import AppError
from app.reference.errors import (
    ReferenceAudioError,
    ReferenceError,
    ReferenceNotFound,
    ReferenceStorageError,
    ReferenceValidationError,
)
from app.schemas.reference import (
    ReferenceMetadataUpdate,
    ReferenceNoteSequenceModel,
    ReferenceStatusModel,
    ReferenceStatusUpdate,
    ReferenceTrackDetailModel,
    ReferenceTrackListModel,
    ReferenceTrackSummaryModel,
)
from app.services.reference_library import ReferenceLibraryService

router = APIRouter(prefix="/references", tags=["referências"])
Service = Annotated[ReferenceLibraryService, Depends(get_reference_service)]


def _to_app_error(error: ReferenceError) -> AppError:
    if isinstance(error, ReferenceNotFound):
        return AppError(str(error), code="reference_not_found", status_code=404)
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
        track = await run_in_threadpool(service.update_processing_status, track_id, payload.status)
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
        track = await run_in_threadpool(service.get_track, track_id)
    except ReferenceError as error:
        raise _to_app_error(error) from error
    return ReferenceStatusModel.from_domain(track)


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
