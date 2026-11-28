"""Erros de domínio e handlers que padronizam as respostas de erro da API.

O contrato de erro é sempre::

    {"error": {"code": "codigo_estavel", "message": "Mensagem legível"}}

Isso permite que o frontend trate falhas de forma previsível, sem depender de
textos específicos.
"""

import logging

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger(__name__)


class AppError(Exception):
    """Erro esperado da aplicação, com status HTTP e código estável."""

    def __init__(
        self,
        message: str,
        *,
        code: str = "application_error",
        status_code: int = 400,
    ) -> None:
        super().__init__(message)
        self.message = message
        self.code = code
        self.status_code = status_code


def error_response(status_code: int, code: str, message: str) -> JSONResponse:
    """Monta uma resposta JSON no formato de erro padronizado."""
    return JSONResponse(
        status_code=status_code,
        content={"error": {"code": code, "message": message}},
    )


async def app_error_handler(_request: Request, exc: AppError) -> JSONResponse:
    """Converte :class:`AppError` em resposta HTTP padronizada."""
    return error_response(exc.status_code, exc.code, exc.message)


async def validation_error_handler(
    _request: Request,
    exc: RequestValidationError,
) -> JSONResponse:
    """Resume erros de validação de request em uma mensagem única."""
    problems = "; ".join(
        f"{'.'.join(str(part) for part in error['loc'])}: {error['msg']}" for error in exc.errors()
    )
    return error_response(422, "validation_error", problems or "Dados inválidos.")


async def http_error_handler(_request: Request, exc: StarletteHTTPException) -> JSONResponse:
    """Mantém o contrato de erro também para 404, 405 etc."""
    message = exc.detail if isinstance(exc.detail, str) else "Erro HTTP."
    return error_response(exc.status_code, "http_error", message)


async def unhandled_error_handler(_request: Request, exc: Exception) -> JSONResponse:
    """Evita vazar stack traces e detalhes internos para o cliente."""
    logger.exception("Erro não tratado na API", exc_info=exc)
    return error_response(
        500,
        "internal_error",
        "Erro interno inesperado. Consulte os logs do servidor.",
    )


def register_exception_handlers(app: FastAPI) -> None:
    """Registra todos os handlers de exceção da aplicação."""
    app.add_exception_handler(AppError, app_error_handler)
    app.add_exception_handler(RequestValidationError, validation_error_handler)
    app.add_exception_handler(StarletteHTTPException, http_error_handler)
    app.add_exception_handler(Exception, unhandled_error_handler)
