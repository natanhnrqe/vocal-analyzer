# 02 — Requisitos funcionais

Os requisitos estão agrupados por marco e identificados como `RF-NN`. A numeração é
estável: novos requisitos devem ser acrescentados ao final do grupo correspondente.

**Legenda de status**

| Status | Significado |
| --- | --- |
| Planejado | Especificado, ainda não implementado. |
| Em andamento | Implementação iniciada. |
| Implementado | Implementado e verificado. |

**Legenda de prioridade**

| Prioridade | Significado |
| --- | --- |
| Essencial | Sem isso o marco não é concluído. |
| Importante | Agrega valor relevante; pode entrar em uma segunda iteração do marco. |
| Desejável | Evolução posterior, sem bloquear o marco. |

> A fase 0 entregou infraestrutura. No Marco 1, a estimativa de F0 (RF-05) e a conversão
> para nota (RF-06) foram implementadas no motor; os demais requisitos continuam
> planejados.

## Marco 1 — Analisador vocal

| ID | Requisito | Prioridade | Status |
| --- | --- | --- | --- |
| RF-01 | Solicitar permissão de microfone e permitir selecionar o dispositivo de entrada. | Essencial | Planejado |
| RF-02 | Gravar a voz do usuário e reproduzir a gravação imediatamente após o término. | Essencial | Planejado |
| RF-03 | Importar arquivos de áudio nos formatos WAV, MP3, FLAC, OGG e M4A/AAC. | Essencial | Implementado |
| RF-04 | Reproduzir arquivos importados com controles de play, pause, parada e posicionamento. | Essencial | Planejado |
| RF-05 | Detectar a frequência fundamental (F0) do sinal vocal em quadros curtos. | Essencial | Em andamento |
| RF-06 | Converter frequências detectadas em notas musicais, incluindo nome, oitava e desvio em cents. | Essencial | Implementado |
| RF-07 | Identificar corretamente a oitava, mitigando confusões entre F0 e harmônicos. | Essencial | Planejado |
| RF-08 | Segmentar as notas detectadas, determinando início, término e duração. | Essencial | Planejado |
| RF-09 | Exibir as notas em um piano roll com eixo de tempo e eixo de altura. | Essencial | Planejado |
| RF-10 | Exibir, para cada nota, nome, oitava, frequência média e duração. | Essencial | Planejado |
| RF-11 | Exportar a gravação original no formato de áudio de origem. | Importante | Implementado |
| RF-12 | Exportar a transcrição das notas detectadas em arquivo MIDI. | Importante | Implementado |
| RF-13 | Atualizar a visualização durante a gravação, como base para o acompanhamento em tempo real. | Desejável | Planejado |

### Critérios de aceitação relevantes

- **RF-05/RF-06:** para uma nota sustentada de referência (por exemplo, A4 = 440 Hz), o
  sistema deve reportar `A4` com desvio próximo de 0 cents.
- **RF-07:** em um conjunto de teste com vozes masculinas e femininas, a taxa de erro de
  oitava deve ser medida e documentada (meta numérica a validar — ver RNF-04/RNF-05).
- **RF-08:** notas com duração inferior ao limiar configurado não devem gerar eventos
  espúrios; o limiar deve ser documentado.
- **RF-11:** o áudio importado deve ser baixado com os mesmos bytes, nome e extensão; a
  gravação deve ser baixada como WAV, preservando taxa de amostragem e canais.
- **RF-12:** o MIDI exportado deve abrir em um DAW comum e conter as notas com tempo e
  duração correspondentes à análise.

## Marco 2 — Treinador vocal

| ID | Requisito | Prioridade | Status |
| --- | --- | --- | --- |
| RF-14 | Listar um catálogo de músicas disponíveis para prática. | Essencial | Planejado |
| RF-15 | Selecionar uma música e uma tonalidade de execução. | Essencial | Planejado |
| RF-16 | Reproduzir a música de referência com controle de posição. | Essencial | Planejado |
| RF-17 | Disponibilizar a faixa vocal isolada da referência. | Importante | Planejado |
| RF-18 | Capturar a voz do usuário enquanto a referência é reproduzida. | Essencial | Planejado |
| RF-19 | Detectar as notas cantadas pelo usuário durante a prática. | Essencial | Planejado |
| RF-20 | Comparar notas do usuário e da referência por afinação, com tolerância em cents. | Essencial | Planejado |
| RF-21 | Detectar erros de oitava entre execução e referência. | Essencial | Planejado |
| RF-22 | Comparar duração das notas e identificar notas curtas ou longas demais. | Importante | Planejado |
| RF-23 | Avaliar sincronização/timing em relação à referência. | Importante | Planejado |
| RF-24 | Calcular pontuação consolidada da execução. | Essencial | Planejado |
| RF-25 | Gerar relatório visual destacando acertos e erros no piano roll. | Essencial | Planejado |
| RF-26 | Importar músicas com linhas vocais previamente analisadas, sem depender de separação automática. | Essencial | Planejado |

### Critérios de aceitação relevantes

- **RF-20:** a comparação deve usar a diferença em semitons/cents e uma tolerância
  configurável, não igualdade exata de frequência.
- **RF-21:** um erro de exatamente 12 semitons deve ser classificado como erro de oitava,
  e não como erro genérico de afinação.
- **RF-24:** a pontuação deve ser reproduzível: mesma entrada e mesmos parâmetros geram a
  mesma nota final.
- **RF-26:** o fluxo de referência pré-analisada deve funcionar antes de qualquer
  integração com Demucs.

## Marco 3 — Editor e corretor vocal

| ID | Requisito | Prioridade | Status |
| --- | --- | --- | --- |
| RF-27 | Corrigir automaticamente a afinação de uma gravação para a escala/tonalidade escolhida. | Essencial | Planejado |
| RF-28 | Ajustar manualmente a altura de notas individuais. | Essencial | Planejado |
| RF-29 | Alterar a tonalidade da performance preservando as relações musicais. | Importante | Planejado |
| RF-30 | Controlar a intensidade da correção (de natural a rígida). | Essencial | Planejado |
| RF-31 | Ajustar a duração de notas individuais. | Importante | Planejado |
| RF-32 | Preservar vibrato durante a correção. | Importante | Planejado |
| RF-33 | Controlar a suavidade das transições entre notas. | Importante | Planejado |
| RF-34 | Exportar o áudio corrigido em formato compatível com a origem. | Essencial | Planejado |

### Critérios de aceitação relevantes

- **RF-27/RF-30:** com intensidade 0%, o áudio de saída deve ser perceptualmente
  equivalente à entrada; com intensidade máxima, as notas devem convergir para a escala
  alvo sem artefatos audíveis grosseiros.
- **RF-32:** a correção não deve eliminar a modulação periódica do vibrato; a taxa e a
  profundidade devem ser medidas antes e depois.
- **RF-34:** a exportação deve preservar taxa de amostragem e canais do arquivo original.

## Requisitos transversais

| ID | Requisito | Prioridade | Status |
| --- | --- | --- | --- |
| RF-35 | Informar ao usuário o progresso de análises demoradas. | Importante | Planejado |
| RF-36 | Permitir cancelar uma análise em andamento. | Desejável | Planejado |
| RF-37 | Exibir mensagens de erro claras para arquivos inválidos, sem áudio ou sem voz detectável. | Essencial | Planejado |
| RF-38 | Persistir projetos de análise para reabertura posterior. | Desejável | Planejado |

> RF-38 depende da decisão de persistência (ADR-006) e não faz parte da fase atual.

## Rastreabilidade

| Marco | Requisitos | Documento de arquitetura |
| --- | --- | --- |
| 1 | RF-01 a RF-13 | Fluxos de gravação e importação (04-arquitetura). |
| 2 | RF-14 a RF-26 | Comparação e catálogo (04 e 07). |
| 3 | RF-27 a RF-34 | Pipeline de correção (08-processamento-de-audio). |
| Transversal | RF-35 a RF-38 | Tratamento de erros e persistência (04 e 07). |
