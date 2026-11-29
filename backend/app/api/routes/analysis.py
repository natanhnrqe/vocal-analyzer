"""Endpoints do laboratório de pitch."""

from io import BytesIO
from typing import Annotated

from fastapi import APIRouter, Query, Request
from starlette.concurrency import run_in_threadpool

from app.core.errors import AppError
from app.schemas.analysis import AnalysisResultModel, PitchAnalysisConfigModel
from app.schemas.common import ErrorResponse
from app.services.pitch_analysis import (
    DEFAULT_PITCH_CONFIG,
    FMAX_OPTIONS_HZ,
    MAX_AUDIO_BYTES,
    MAX_DURATION_SECONDS,
    analyze_wav,
)

router = APIRouter(prefix="/analysis/pitch", tags=["análise"])
FrequencyQuery = Annotated[float | None, Query(gt=0, allow_inf_nan=False)]


@router.get("/config", summary="Retorna os padrões e limites do laboratório de pitch")
async def pitch_analysis_config() -> PitchAnalysisConfigModel:
    return PitchAnalysisConfigModel(
        fmin_hz=DEFAULT_PITCH_CONFIG.fmin_hz,
        fmax_hz=DEFAULT_PITCH_CONFIG.fmax_hz,
        fmax_options_hz=FMAX_OPTIONS_HZ,
        max_audio_bytes=MAX_AUDIO_BYTES,
        max_duration_seconds=MAX_DURATION_SECONDS,
    )


@router.post(
    "",
    summary="Estima a frequência fundamental de um WAV com pYIN",
    responses={status: {"model": ErrorResponse} for status in (400, 413, 422, 500)},
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {"audio/wav": {"schema": {"type": "string", "format": "binary"}}},
        },
    },
)
async def pitch_analysis(
    request: Request,
    fmin_hz: FrequencyQuery = None,
    fmax_hz: FrequencyQuery = None,
) -> AnalysisResultModel:
    with BytesIO() as audio:
        async for chunk in request.stream():
            if audio.tell() + len(chunk) > MAX_AUDIO_BYTES:
                raise AppError(
                    "O WAV ultrapassa o tamanho máximo permitido.",
                    code="audio_too_large",
                    status_code=413,
                )
            audio.write(chunk)
        if audio.tell() == 0:
            raise AppError("Envie um arquivo WAV com áudio.", code="empty_audio")
        audio.seek(0)
        result = await run_in_threadpool(analyze_wav, audio, fmin_hz=fmin_hz, fmax_hz=fmax_hz)
    return AnalysisResultModel.from_domain(result)
