"""Erros de domínio da biblioteca de referências.

As exceções não conhecem HTTP. As rotas traduzem cada uma para ``AppError``
com um código estável e o status adequado.
"""

from __future__ import annotations


class ReferenceError(Exception):
    """Erro esperado ao manipular uma referência musical."""


class ReferenceValidationError(ReferenceError, ValueError):
    """Dados de domínio inválidos (título, tempo, nota, sequência...)."""


class ReferenceNotFound(ReferenceError):
    """Referência solicitada não existe."""


class ReferenceAudioError(ReferenceError):
    """Áudio ausente, ilegível, grande demais ou acima da duração permitida."""

    def __init__(self, message: str, *, code: str = "invalid_reference_audio") -> None:
        super().__init__(message)
        self.message = message
        self.code = code


class ReferenceStorageError(ReferenceError):
    """Falha ao gravar ou remover o arquivo de áudio gerenciado."""


class ReferenceNotesNotFound(ReferenceError):
    """A referência existe, mas ainda não tem sequência de notas."""


class ReferenceNoteNotFound(ReferenceError):
    """A nota solicitada não existe na sequência da referência."""


class ReferenceMidiError(ReferenceError):
    """Arquivo MIDI vazio, inválido ou acima do limite."""

    def __init__(self, message: str, *, code: str = "invalid_midi") -> None:
        super().__init__(message)
        self.message = message
        self.code = code


class ReferenceExtractionError(ReferenceError):
    """Falha ao extrair melodia do áudio da referência."""

    def __init__(self, message: str, *, code: str = "reference_extraction_failed") -> None:
        super().__init__(message)
        self.message = message
        self.code = code


class ReferenceExtractionCancelled(ReferenceExtractionError):
    """Análise interrompida cooperativamente após pedido explícito de cancelamento."""

    def __init__(self, message: str = "A análise da referência foi cancelada.") -> None:
        super().__init__(message, code="reference_extraction_cancelled")


class ReferenceComparisonError(ReferenceError):
    """Falha ao comparar uma execução com as notas da referência."""

    def __init__(self, message: str, *, code: str = "reference_comparison_failed") -> None:
        super().__init__(message)
        self.message = message
        self.code = code
