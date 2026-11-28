"""Motor de áudio do Vocal Analyzer.

Este pacote deve conter código independente de HTTP: conversões musicais,
detecção de pitch, segmentação de notas e futura correção vocal. Manter o
motor isolado permite testá-lo sem subir a API e reutilizá-lo em outros
processos (por exemplo, uma CLI de análise em lote).
"""
