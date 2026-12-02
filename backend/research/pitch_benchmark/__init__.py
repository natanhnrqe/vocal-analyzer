"""PoC de benchmark de detectores de F0.

Este pacote é isolado do runtime do produto: não é importado por ``app`` nem
pela API. Ele gera sinais sintéticos reproduzíveis, executa detectores Python
sobre exatamente os mesmos quadros e calcula métricas com referência conhecida.
"""

from __future__ import annotations

__all__ = ["__version__"]

__version__ = "0.1.0"
