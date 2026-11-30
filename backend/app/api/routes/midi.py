"""Endpoint de exportação das notas analisadas para um arquivo MIDI."""

from fastapi import APIRouter, Response
from pydantic import BaseModel, ConfigDict, Field

from app.audio_engine.midi_export import MidiExportError
from app.core.errors import AppError
from app.schemas.analysis import NoteEventModel
from app.schemas.common import ErrorResponse
from app.services.midi_export import (
    MAX_MIDI_NOTES,
    MIDI_MEDIA_TYPE,
    export_analysis_midi,
)

router = APIRouter(prefix="/analysis/midi", tags=["exportação"])


class MidiExportRequest(BaseModel):
    """Notas de uma análise já realizada, sem reenviar o áudio."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    notes: list[NoteEventModel] = Field(
        min_length=1,
        max_length=MAX_MIDI_NOTES,
        description="Notas segmentadas a exportar, em ordem temporal.",
    )
    filename: str | None = Field(
        default=None,
        max_length=200,
        description="Nome do áudio original; usado para derivar o nome do .mid.",
    )


@router.post(
    "",
    summary="Exporta as notas de uma análise para um arquivo MIDI",
    response_class=Response,
    responses={
        200: {
            "description": "Arquivo MIDI gerado em memória.",
            "content": {MIDI_MEDIA_TYPE: {"schema": {"type": "string", "format": "binary"}}},
        },
        422: {"model": ErrorResponse},
    },
)
async def export_midi(payload: MidiExportRequest) -> Response:
    try:
        download = export_analysis_midi(
            [note.to_domain() for note in payload.notes],
            filename=payload.filename,
        )
    except MidiExportError as error:
        raise AppError(str(error), code="invalid_midi_export", status_code=422) from error

    return Response(
        content=download.content,
        media_type=MIDI_MEDIA_TYPE,
        headers={
            "Content-Disposition": f'attachment; filename="{download.filename}"',
            "Cache-Control": "no-store",
        },
    )
