"""Erros de domínio das execuções vocais persistidas."""

from __future__ import annotations


class TakeError(Exception):
    """Erro esperado ao manipular uma execução vocal."""


class TakeValidationError(TakeError, ValueError):
    """Dados inválidos em uma execução vocal."""


class TakeNotFound(TakeError):
    """A execução solicitada não existe para a referência informada."""
