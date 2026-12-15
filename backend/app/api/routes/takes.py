"""Endpoints do histórico de execuções vocais de uma referência."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Response
from starlette.concurrency import run_in_threadpool

from app.api.dependencies import get_take_service
from app.core.errors import AppError
from app.reference.errors import ReferenceNotFound
from app.schemas.take import (
    VocalTakeCreate,
    VocalTakeDetailModel,
    VocalTakeListModel,
    VocalTakeSummaryModel,
)
from app.services.vocal_takes import VocalTakeService
from app.takes.errors import TakeError, TakeNotFound, TakeValidationError

router = APIRouter(prefix="/references/{reference_id}/takes", tags=["execuções"])
Service = Annotated[VocalTakeService, Depends(get_take_service)]


def _to_app_error(error: Exception) -> AppError:
    if isinstance(error, TakeNotFound):
        return AppError(str(error), code="take_not_found", status_code=404)
    if isinstance(error, TakeValidationError):
        return AppError(str(error), code="invalid_take", status_code=400)
    if isinstance(error, ReferenceNotFound):
        return AppError(str(error), code="reference_not_found", status_code=404)
    if isinstance(error, TakeError):
        return AppError(str(error), code="take_error", status_code=400)
    return AppError(str(error), code="take_error", status_code=400)


@router.get(
    "",
    response_model=VocalTakeListModel,
    summary="Lista o histórico de execuções da referência",
)
async def list_takes(reference_id: str, service: Service) -> VocalTakeListModel:
    try:
        takes = await run_in_threadpool(service.list_takes, reference_id)
    except TakeError as error:
        raise _to_app_error(error) from error
    except ReferenceNotFound as error:
        raise _to_app_error(error) from error
    return VocalTakeListModel(
        items=[VocalTakeSummaryModel.from_domain(take) for take in takes],
        total=len(takes),
    )


@router.post(
    "",
    response_model=VocalTakeDetailModel,
    status_code=201,
    summary="Salva uma execução finalizada no histórico",
)
async def create_take(
    reference_id: str,
    payload: VocalTakeCreate,
    service: Service,
) -> VocalTakeDetailModel:
    try:
        take = await run_in_threadpool(
            service.save_take,
            reference_id,
            passes=payload.to_domain_passes(),
            name=payload.name,
            client_token=payload.client_token,
            schema_version=payload.schema_version,
            practice_start_seconds=payload.practice_start_seconds,
            practice_end_seconds=payload.practice_end_seconds,
        )
    except TakeError as error:
        raise _to_app_error(error) from error
    except ReferenceNotFound as error:
        raise _to_app_error(error) from error
    return VocalTakeDetailModel.from_domain(take)


@router.get(
    "/{take_id}",
    response_model=VocalTakeDetailModel,
    summary="Abre uma execução completa do histórico",
)
async def get_take(reference_id: str, take_id: str, service: Service) -> VocalTakeDetailModel:
    try:
        take = await run_in_threadpool(service.get_take, reference_id, take_id)
    except TakeError as error:
        raise _to_app_error(error) from error
    except ReferenceNotFound as error:
        raise _to_app_error(error) from error
    return VocalTakeDetailModel.from_domain(take)


@router.delete(
    "/{take_id}",
    status_code=204,
    response_class=Response,
    summary="Exclui apenas uma execução do histórico",
)
async def delete_take(reference_id: str, take_id: str, service: Service) -> Response:
    try:
        await run_in_threadpool(service.delete_take, reference_id, take_id)
    except TakeError as error:
        raise _to_app_error(error) from error
    except ReferenceNotFound as error:
        raise _to_app_error(error) from error
    return Response(status_code=204)
