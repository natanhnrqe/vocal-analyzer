# 19. Otimização de memória do pYIN (Marco 2.16)

> **Estado.** Implementado e coberto por testes automatizados. O processamento em blocos reduz o
> pico de memória do pYIN mantendo `f0`, `voiced_flag`, `voiced_prob`, notas e trajetória
> **bit a bit equivalentes** ao `librosa.pyin` 0.11. O nome/versão do analisador, os parâmetros,
> os contratos HTTP (incluindo `409 reference_extraction_busy`), o lock global, o schema SQLite e
> as dependências permaneceram inalterados. A validação manual física dos Marcos 2.9–2.16 continua
> **pendente** neste ambiente, por ausência de microfone e fones confiáveis.

Este documento registra o diagnóstico de memória por estágio e de crescimento com a duração, os
experimentos de blocos e equivalência, a arquitetura adotada, os benchmarks reproduzíveis nos
cenários de 10 s, 60 s, 180 s e no WAV local do Creep, as regressões automatizadas e as limitações
remanescentes. Nenhuma experiência visual, lógica de prática, detector em tempo real, arquivo do
WAV do Creep ou dependência foi alterado.

## 19.1 Objetivo e restrições

O objetivo do Marco 2.16 é reduzir o pico de memória da extração de F0 de referências longas sem
alterar o comportamento analítico do pYIN. A equivalência bit a bit com `librosa.pyin` tem
prioridade absoluta sobre economia de memória:

- não trocar o detector pYIN, seus parâmetros, a resolução ou a regra de vozeamento/desempate;
- preservar `f0`, `voiced_flag`, `voiced_prob`, silêncio, lacunas, vibrato, glissandos, oitavas,
  confiança, notas, MIDI e limites de segmentação, inclusive `NaN` e empates;
- manter `center`, `fill_na`, `frame_length`, `hop_length`, ordem dos frames e todos os contratos
  HTTP/persistência;
- manter o lock global de extração e o isolamento entre análises, sem introduzir paralelismo
  global; liberar buffers/lock e restaurar estado em falha ou interrupção;
- não alterar schema SQLite, experiência visual, prática, detector em tempo real nem dependências
  sem justificativa.

## 19.2 Diagnóstico de memória por estágio e crescimento com a duração

Antes de alterar o código, a análise foi instrumentada em dois níveis complementares:

- `tracemalloc`, com pico incremental por estágio (`framing`, `yin`, `observations`,
  `transition_plan`, `viterbi`, `output`), para identificar qual estrutura cresce com a duração;
- working set do processo, medido em processo filho próprio pelo benchmark, para capturar também
  a decodificação/carga do áudio e as alocações nativas do NumPy.

O diagnóstico mostrou que o pico **não** estava no Viterbi nem na persistência, e sim no estágio
YIN/autocorrelação. Em `librosa.pyin`, `_cumulative_mean_normalized_difference` processa todos os
frames de uma vez; a autocorrelação materializa FFTs, potência espectral e o resultado completo em
arrays proporcionais ao número de frames. O pico incremental de `yin` (diferença normalizada +
interpolação parabólica, medido com `memory_profile.py`) cresceu de forma aproximadamente linear
com a duração: 70,64 MB em 10 s, 423,49 MB em 60 s, 1.270,46 MB em 180 s e 1.708,45 MB no Creep
(242,05 s). A implementação 2.15, que ainda materializava as observações completas, mantinha picos
de YIN da mesma ordem (72,42 MB em 10 s, 434,09 MB em 60 s, 1.302,23 MB em 180 s e 1.751,17 MB no
Creep na medição anterior), além de `observation_probs`/`log_prob` proporcionais ao total de
frames/estados.

Picos incrementais por estágio em MB (medidos com `memory_profile.py`/`tracemalloc`, mesma
metodologia para baseline e produção; incluem alocações temporárias do estágio, não o áudio já
carregado antes da análise):

| Cenário | Implementação | `framing` | `yin` | `observations` | `transition_plan` | `viterbi` | `output` |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 10 s | baseline (`librosa.pyin`) | 1,78 | 70,64 | 13,17 | 9,18 | 29,18 | 0,02 |
| 10 s | produção 2.16 | 1,78 | 20,98 | 3,70 | 23,45 | 2,44 | 0,02 |
| 60 s | baseline (`librosa.pyin`) | 10,60 | 423,49 | 78,61 | 9,18 | 102,67 | 0,10 |
| 60 s | produção 2.16 | 10,60 | 20,98 | 3,70 | 23,45 | 10,61 | 0,10 |
| 180 s | baseline (`librosa.pyin`) | 31,77 | 1.270,46 | 235,55 | 9,18 | 279,07 | 0,23 |
| 180 s | produção 2.16 | 31,77 | 20,98 | 3,70 | 23,45 | 30,23 | 0,23 |
| Creep | baseline (`librosa.pyin`) | 42,72 | 1.708,45 | 316,71 | 9,18 | 370,28 | 0,28 |
| Creep | produção 2.16 | 42,72 | 20,98 | 3,96 | 23,45 | 40,37 | 0,28 |

Após a mudança, `yin` e `observations` passam a ter pico praticamente constante com a duração
(arrays de um bloco de frames). `framing` continua crescendo com o total de frames (1,78 MB em
10 s até 42,72 MB no Creep, igual em baseline e produção) porque o padding de `center` cria uma
cópia do sinal proporcional à duração (o enquadramento em si é uma view). Ainda assim é muito menor
que o antigo pico do YIN. `transition_plan`
continua constante, pois o plano depende apenas
da configuração e já era imutável/em cache (a produção pré-calcula os logaritmos e a banda em um
plano somente leitura, o que responde pelos 23,45 MB constantes, ainda muito abaixo dos picos que
crescem com a duração). `viterbi` agora inclui os ponteiros de backtracking (`ptr`) para toda a
referência — `uint16`/`uint32` —, por isso ainda cresce com frames × estados (cerca de 2,44 MB em
10 s e 40,37 MB no Creep), mas deixou de materializar a matriz completa de
observações/log-probabilidades.

O working set do processo após a análise também caiu, como mostrado na seção 19.6. Em 2.15 o
pico do processo ainda era dominado pelo YIN/autocorrelação; em 2.16 o pico integrado do Creep
passa a ser o pico anterior à análise (carga/downmix/reamostragem, ~660,7 MB), enquanto a análise
propriamente dita tem pico amostrado de ~481,1 MB. Ou seja, o pico do processo após a análise foi
de 2.113,9 MB (2.15) para 660,7 MB (2.16), uma redução de ~68,7%.

## 19.3 Experimentos e equivalência

### 19.3.1 Independência por frame e blocos

Cada frame do pYIN é independente nos estágios YIN (diferença normalizada, interpolação
parabólica) e de observações: o resultado de um frame depende apenas dos samples da sua janela
depois do padding de `center` e dos mesmos parâmetros. Portanto, dividir os frames em blocos
contíguos não altera nenhum valor, desde que:

- cada bloco receba exatamente os mesmos frames, na mesma ordem, com o mesmo `center`/padding e
  sem sobreposição que duplique ou desloque frames;
- as fronteiras de bloco não mudem o tratamento do primeiro/último frame nem `fill_na`;
- as somas/reduções mantenham a mesma ordem numérica e os desempates do Viterbi permaneçam os
  mesmos.

Foram avaliados blocos de 1 a 10.000 frames, incluindo 2, 3, 7, 8, 11, 13, 17, 32, 64, 128, 256,
257, 512 e 1.024, além do padrão de produção 256. A validação direta contra `librosa.pyin` comparou os três
vetores de saída com `np.array_equal(..., equal_nan=True)` (sem tolerância) e confirmou igualdade
exata em tons, silêncio, ruído, vibrato + harmônicos + lacunas, glissandos, cliques, clipping,
sinais curtos e configurações variadas de `sr`, `fmin`, `fmax`, `frame_length`, `hop_length`,
`resolution`, `center=True/False` e `fill_na=np.nan/None`. Fronteiras de bloco (primeiro frame,
índices 12/13, 25/26 e último frame) foram verificadas explicitamente.

Um experimento importante foi a soma de `voiced_prob`: `np.sum(observation_probs[:n_pitch_bins, :],
axis=0)` usa uma ordem de soma diferente (pairwise) quando o bloco contém um único frame, gerando
diferença de 1 ULP em `voiced_prob` nesse caso de diagnóstico. Para garantir equivalência em
qualquer `block_frames`, a soma passou a ser sequencial na ordem dos bins com
`np.add.accumulate(..., axis=0)[-1:, :]`, reproduzindo a ordem do caso integral; a regressão com
ruído de baixa confiança em bloco de 1 frame confirma igualdade bit a bit. Também foi considerada a
alternativa de blocos com sobreposição/contexto; ela foi descartada porque a independência por
frame já garante equivalência e a sobreposição só duplicaria trabalho e memória.

### 19.3.2 Streaming do Viterbi

O Viterbi foi dividido em um decodificador de estado (`_ViterbiBlockDecoder`) que consome as
observações do bloco corrente, na ordem original dos frames, mantendo `ptr` e o vetor de estado
como buffers da análise. Cada passo executa exatamente as mesmas operações do Viterbi integral:
`log(prob + epsilon)`, soma dos pesos locais, escolha `argmax`, desempate pelo menor índice de
estado e transições fora da banda com `zero_log_prob`. O `finish()` faz o backtracking na mesma
ordem. `_viterbi_states` continua existindo com o mesmo contrato (inclusive `inplace=False` por
padrão) e foi reimplementado sobre o mesmo decodificador; `pyin` usa o modo em blocos.

Foram descartadas alternativas que alterariam o resultado ou arriscariam empates: mudar a
resolução/parâmetros, podar estados, trocar a regra de desempate ou usar blocos independentes no
Viterbi (sem propagar o estado). O processamento em blocos é uma mudança de alocação/streaming,
não de algoritmo.

### 19.3.3 Validação final de equivalência

- 103 cenários sintéticos/paramétricos do script exaustivo: `librosa.pyin` × `pyin` com
  `f0`, `voiced_flag` e `voiced_prob` iguais bit a bit (`TOTAL OK 103`), incluindo `NaN`,
  `fill_na=None`, silêncio, ruído, sinais de 1 a 2048 amostras, configurações `center` e
  resoluções/taxas variadas.
- WAV real do Creep (20.849 frames, 14.531 vozeados, 241 notas): `f0`, `voiced_flag` e
  `voiced_prob` iguais bit a bit; `analyze_pitch` produziu exatamente os mesmos `PitchFrame`s
  (20.849/20.849), notas (241/241), MIDI e limites (diferença analítica zero em frequência, cents,
  confiança, vozeamento e fronteiras de nota).
- Testes de regressão: blocos variados (1, 2, 3, 13, 17, 128, 256, 257, 10.000),
  fronteiras, `center`/`fill_na`, ruído de baixa confiança, configurações de SR/resolução,
  estruturas derivadas (`baseline_analyze` × `analyze_pitch`), Viterbi com empates em blocos
  (1/2/5/10.000 passos), `inplace` versus cópia, diagnósticos de tempo/memória sem efeito no
  resultado, interrupção e análises concorrentes isoladas.

## 19.4 Arquitetura e mudanças aplicadas

- `backend/app/audio_engine/pyin.py`
  - `_FRAME_BLOCK_SIZE = 256` como tamanho padrão de frames por bloco;
  - laço fundido por bloco em `pyin`: YIN, interpolação parabólica, `_observation_probabilities`
    e consumo do decodificador Viterbi no mesmo bloco;
  - `_observation_probabilities` com soma sequencial de `voiced_prob` compatível com qualquer
    tamanho de bloco;
  - `_ViterbiBlockDecoder` para streaming do Viterbi, mantendo `_viterbi_states` compatível;
  - `stage_timings`, `stage_memory` e `block_frames` opcionais apenas de diagnóstico; não
    participam de contas, cache ou resultados;
  - eliminação de `observation_probs`/`log_prob` de tamanho total e liberação dos arrays de bloco
    a cada iteração (`del` explícito antes de seguir), sem buffers mutáveis globais. O plano de
    transição e os limiares continuam em cache somente leitura.
- `backend/evaluation/extraction_benchmark.py`
  - memória por working set e amostragem do pico durante a análise (`analysis_peak_working_set_bytes`),
    além de tempos por etapa, frames, notas, carga e SQLite; o sampler é encerrado em `finally`.
- `backend/evaluation/memory_profile.py`
  - perfil reproduzível por estágio com `tracemalloc` + working set para baseline e produção
    (`--case`, `--impl`, `--block-frames`, `--out`).
- `backend/tests/test_pitch_block_optimization.py`
  - regressões específicas do Marco 2.16 (blocos, fronteiras, `center`/`fill_na`, baixa confiança,
    estruturas derivadas, diagnósticos, interrupção e concorrência); o teste de interrupção do
    Viterbi em `test_pitch_optimization.py` foi ajustado para o novo decodificador, preservando o
    objetivo de restaurar o estado após interrupção.
- Lock global, `backend/app/services/reference_library.py`, SQLite, frontend, prática e detector em
  tempo real não foram alterados.

## 19.5 Concorrência, lock e interrupção

O lock global de extração foi mantido intencionalmente: preserva o contrato
`409 reference_extraction_busy`, evita corrida no ciclo de status/notas/trajetória e impede
múltiplas extrações longas simultâneas multiplicando memória. Seu escopo continua sendo liberado
em `finally`, inclusive em falha ou interrupção.

Os blocos são locais a cada chamada e não existe cache mutável compartilhado no pYIN; o
decodificador, `ptr`, `state` e buffers de trabalho são alocados por análise. Testes cobrem
interrupção durante a construção das observações e durante o consumo do decodificador, com
recuperação e resultados posteriores idênticos, além de análises concorrentes com saídas que não
compartilham memória. O decodificador é criado e consumido de forma síncrona no mesmo thread da
análise; não há paralelismo global adicionado.

## 19.6 Benchmarks reproduzíveis

Ambiente: Python 3.12.13, Librosa 0.11.0, NumPy 2.5.5, Windows 10 (mesmo ambiente dos Marcos
2.15/2.14). O benchmark de produção foi executado com:

```bash
cd backend
uv run python -m evaluation.extraction_benchmark --impl production --out "$env:TEMP/va_production_216.json"
```

O baseline de tempo/working set é o baseline reproduzido no mesmo ambiente no Marco 2.15 (mesmos
WAVs, parâmetros e protocolo); a implementação baseline (`librosa.pyin`) não foi alterada por este
marco. Tempos em segundos; `analyze` é a mediana de 3 repetições (10/60 s), 2 (180 s) e 2 (Creep);
a memória é o pico de working set do processo filho após carga+análise (MB decimais, 10^6 bytes):

| Cenário | Duração | analyze baseline | analyze 2.15 | analyze 2.16 | ganho vs baseline | frames / notas | pico memória 2.15 | pico memória 2.16 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| curta sintética | 10 s | 5,144 s | 0,702 s | 0,626 s | 8,22× | 862 / 1 | 266,6 MB | 220,0 MB |
| média sintética | 60 s | 30,948 s | 4,217 s | 3,822 s | 8,10× | 5.168 / 1 | 640,0 MB | 252,0 MB |
| longa sintética | 180 s | 94,784 s | 13,332 s | 11,587 s | 8,18× | 15.504 / 1 | 1.534,6 MB | 322,7 MB |
| Creep (vocal isolado) | 242,045 s | 131,370 s | 19,949 s | 17,280 s | 7,60× | 20.849 / 241 | 2.113,9 MB | 660,7 MB |

As repetições cronometradas de 2.16 foram: 10 s 0,628/0,625/0,626 s; 60 s 3,819/3,846/3,822 s;
180 s 11,644/11,530 s; Creep 17,332/17,229 s. O pico de working set do baseline foi 267,0, 638,9,
1.534,3 e 2.114,0 MB, respectivamente. O ganho adicional sobre 2.15 é de ~10,8% (10 s),
~9,4% (60 s), ~13,1% (180 s) e ~13,4% (Creep), sem alterar o resultado. A redução do pico de
working set integrado é de ~17,6% (10 s), ~60,6% (60 s), ~79,0% (180 s) e ~68,7% (Creep); no
Creep, o pico amostrado durante a análise é ~481,1 MB e o pico pós-análise de 660,7 MB coincide
com o pico de carga/downmix anterior à análise (660,7 MB medido antes de analisar).

Carga, persistência e tempos por etapa de 2.16 (segundos; mediana ou execução isolada do
benchmark):

| Cenário | probe | load | `estimate_pitch` | gravar SQLite | ler SQLite | framing | yin | observations | transition_plan | viterbi | output |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10 s | 0,00015 | 0,00106 | 0,6210 | 0,0154 | 0,0128 | 0,00069 | 0,15724 | 0,08336 | 0,00002 | 0,38264 | 0,00010 |
| 60 s | 0,00015 | 0,00552 | 3,7958 | 0,0462 | 0,0474 | 0,00340 | 0,93070 | 0,53387 | 0,00003 | 2,27919 | 0,00012 |
| 180 s | 0,00018 | 0,01866 | 11,3486 | 0,1765 | 0,1314 | 0,00860 | 2,77622 | 1,61492 | 0,00003 | 6,81870 | 0,00021 |
| Creep | 0,00016 | 0,47277 | 17,2637 | 0,1953 | 0,1543 | 0,01177 | 4,10435 | 3,98878 | 0,00007 | 9,51466 | 0,00037 |

A diferença analítica entre baseline e produção continua zero (`compare_analytical`): mesmos
frames, frequências exatas, cents, confiança, vozeamento, notas, MIDI e limites. O perfil por
estágio de 2.16 (arredondado; valores em MB da seção 19.2) foi medido com `memory_profile.py`; o
working set sob `tracemalloc` é apenas ilustrativo porque o próprio rastreador adiciona overhead
e desacelera os laços Python por frame — por isso o benchmark de processo usa o worker sem
`tracemalloc`.

## 19.7 Limitações e o que não foi alterado

- O detector continua sendo exatamente o pYIN do Librosa 0.11; não houve troca de algoritmo,
  redução de precisão, correção de oitava ou mudança de parâmetros.
- Ainda existem estruturas lineares no total de frames: `ptr`/`state` do backtracking Viterbi
  (uint16/uint32, ~40 MB no Creep), saída e o áudio mono/padded. O bloco de 256 frames limita o
  pico transitório de YIN/observações, mas não elimina o custo O(frames × estados) do Viterbi nem
  o pico de carga/reamostragem do áudio. A extração longa continua síncrona na requisição e
  serializada pelo lock global.
- A validação manual física dos Marcos 2.9–2.16 (referência curta, longa/Creep, microfone e
  fones) permanece pendente por ausência de equipamento confiável neste ambiente e não foi
  substituída por testes automatizados.
- O WAV do Creep é local, não versionado e não foi alterado. Não foram alterados schema/transações
  SQLite, dados persistidos, experiência visual, lógica de prática, detector em tempo real,
  contratos HTTP ou dependências.

## 19.8 Validação final

- Equivalência: 103 cenários sintéticos/paramétricos e Creep completo (F0, `voiced_flag`,
  `voiced_prob` e estruturas derivadas: 20.849 frames, 241 notas, 0 divergências) bit a bit;
  testes de blocos e regressões de 2.16 aprovados.
- Benchmark reproduzível com `extraction_benchmark.py` (produção + workers de memória) e perfil
  `memory_profile.py` (produção e baseline para comparação de estágios); resultados nas tabelas
  acima.
- Backend: `uv run pytest -o addopts="" -q --junitxml="$env:TEMP/va_pytest_216.xml"` →
  **516 passed, 6 xfailed** (69,13 s); `uv run ruff check .` → aprovado;
  `uv run ruff format --check .` → 108 arquivos formatados.
- Frontend: `pnpm test` → **232 passed** (0 falhas); `pnpm lint`, `pnpm typecheck`,
  `pnpm format:check` e `pnpm build` → aprovados.
- O WAV local do Creep não foi alterado nem versionado; nenhum arquivo fora do escopo do Marco
  2.16 foi modificado.

A validação manual física dos Marcos 2.9–2.16 permanece pendente por falta de microfone e fones
confiáveis; este marco não alterou captura, interface, reprodução ou o roteiro físico.
