# 18. Otimização da extração de pitch (Marco 2.15)

> **Estado.** Implementado e coberto por testes automatizados. O algoritmo pYIN, seus
> parâmetros, contratos e limites de precisão foram preservados; a validação manual física dos
> Marcos 2.9–2.15 continua **pendente** neste ambiente, por ausência de microfone e fones
> confiáveis.

Este documento registra a instrumentação, o baseline reproduzível, o diagnóstico, as
otimizações aplicadas no caminho quente do pYIN, as regressões de equivalência, o tratamento de
concorrência/interrupção, os resultados de tempo e memória e as limitações remanescentes. Não
foram alterados a experiência visual da Biblioteca, a lógica de prática, o schema SQLite, os
dados persistidos, nem adicionadas dependências.

## 18.1 Objetivo e restrições

O objetivo é reduzir o tempo de extração de F0 das referências mantendo resultados
**bit a bit equivalentes** ao `librosa.pyin` 0.11 já fixado no projeto:

- não trocar o detector pYIN nem seus parâmetros para acelerar;
- preservar frequência, silêncio, lacunas, confiança, vozeamento, transições, vibrato, notas,
  trajetória contínua, frequências baixas/altas e ausência de correção de oitava;
- manter os contratos HTTP, os metadados (`librosa.pyin` e versão do Librosa) e a persistência
  exatamente como estavam;
- não compartilhar buffers mutáveis entre análises simultâneas;
- tratar falha, interrupção e cancelamento sem prender o lock nem deixar a referência em
  `PROCESSING`.

## 18.2 Instrumentação e baseline reproduzível

Antes de integrar a implementação otimizada, a pipeline foi medida nas seguintes etapas:
`probe` (leitura de cabeçalho), `load` (decodificação, downmix mono e reamostragem para
22.050 Hz), pYIN (subdividido em `framing`, `yin`, `observations`, `transition_plan`,
`viterbi` e `output`), montagem de `PitchFrame`, segmentação de notas, persistência/leitura em
SQLite e pico de memória do processo.

O benchmark reproduzível está em `backend/evaluation/extraction_benchmark.py`:

```bash
cd backend
uv run python -m evaluation.extraction_benchmark --out "$env:TEMP/bench.json"
```

- Gera WAVs sintéticos determinísticos (22.050 Hz, senoide de 220 Hz, PCM_16) de 10 s, 60 s e
  180 s e inclui automaticamente `test/Radiohead - Creep (Vocals Only).wav` quando presente
  (o WAV local não é versionado nem alterado).
- `--impl baseline|production|both`; o baseline chama `librosa.pyin` diretamente com os mesmos
  parâmetros de `PitchConfig`, e `production` chama `analyze_pitch`.
- Mede tempos totais e medianas (múltiplas repetições), tempos por etapa, contagem de frames e
  notas, escrita/leitura SQLite e pico de memória em um processo filho por cenário e
  implementação (`--memory-worker`).
- Quando as duas implementações rodam juntas, `compare_analytical` reporta diferenças exatas de
  frames, frequência, cents, confiança, vozeamento, notas, MIDI e limites.

O baseline do Marco 2.14 foi reproduzido no mesmo ambiente (Python 3.12, Librosa 0.11.x, NumPy
2.x, Windows) antes da integração. Tempos em segundos:

| Referência | Duração | WAV | probe | load | analyze original (mediana) | analyze/duração | frames | notas | gravar SQLite | ler SQLite |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| curta sintética | 10 s | 441 KB | 0,0002 s | 0,0009 s | 5,144 s (5,104–5,161) | 0,514 | 862 | 1 | 0,014 s | 0,064 s |
| média sintética | 60 s | 2,65 MB | 0,0002 s | 0,0069 s | 30,948 s (30,581–35,092) | 0,516 | 5.168 | 1 | 0,045 s | 0,036 s |
| longa sintética | 180 s | 7,94 MB | 0,0001 s | 0,0209 s | 94,784 s (94,454–95,114) | 0,527 | 15.504 | 1 | 0,107 s | 0,118 s |
| Creep (vocal isolado) | 242,045 s | 42,7 MB | 0,0004 s | 0,4727 s | 131,370 s (131,109–131,631) | 0,543 | 20.849 | 241 | 0,230 s | 0,149 s |

As etapas medidas no mesmo período (segundos; uma execução por cenário) confirmam o
diagnóstico:

| Referência | pYIN total | montar frames | segmentação |
| --- | --- | --- | --- |
| 10 s | 5,127 | 0,004 | 0,011 |
| 60 s | 30,403 | 0,027 | 0,111 |
| 180 s | 89,718 | 0,120 | 0,200 |
| Creep | 123,870 | 0,144 | 0,259 |

No cenário de 10 s, a subdivisão interna do pYIN original foi `framing` 0,0005 s, `yin`
0,176 s, `observations` 0,281 s, `transition_plan` 0,058 s e `viterbi` 4,502 s (total 5,018 s):
o Viterbi original respondia por quase 90% do custo, materializando a matriz densa de transição
e o vetor de valores por passo. A versão otimizada reduz esse Viterbi para 0,399 s no mesmo
cenário, mantendo bit a bit o resultado.

O diagnóstico confirmou que o custo dominante era o Viterbi do pYIN. O código original do
Librosa materializava uma matriz densa de transição/estado por passo e executava a
probabilidade de Boltzmann do SciPy por frame na construção das observações. A decodificação,
o carregamento, a montagem de frames, a segmentação e o SQLite eram ordens de grandeza menores.

## 18.3 Mudanças aplicadas

- `backend/app/audio_engine/pyin.py`: implementação do mesmo pYIN com estágios vetorizados.
  - Probabilidade de observação com a mesma fórmula de Boltzmann, sem o despacho/validação do
    `scipy.stats` por frame; limiares e massas da Beta(2, 18) calculados uma vez em cache
    somente leitura.
  - Viterbi bandado orientado à estrutura local da matriz de transição, com os mesmos
    `log_prob`, `p_init`, pesos de troca de vozeamento, desempates por menor índice de estado e
    tratamento de transições de probabilidade zero. O plano de transição é imutável, marcado
    como somente leitura e indexado apenas por parâmetros determinísticos.
  - `log_prob` calculado no lugar e ponteiros de backtracking em `uint16` (ou `uint32` para
    muitos estados), reduzindo a alocação do Viterbi sem alterar valores ou escolhas.
  - `stage_timings` opcional apenas para diagnóstico/benchmark; não participa de nenhum cálculo.
- `backend/app/audio_engine/pitch.py`: `_estimate_frames` chama o pYIN otimizado; nome e versão
  do analisador, validações e montagem de frames permanecem iguais.
- `backend/app/services/reference_library.py`: interrupções (`BaseException`, incluindo
  `KeyboardInterrupt`/`SystemExit`) também restauram o estado anterior da referência; o lock já
  é liberado pelo contexto de extração e a exceção continua propagando. Falhas comuns mantêm o
  comportamento existente.
- `backend/evaluation/extraction_benchmark.py`: benchmark reproduzível e comparação analítica.
- `backend/tests/test_pitch_optimization.py`: regressões novas do marco.

Nenhum buffer mutável é compartilhado: cada chamada aloca seus próprios `observation_probs`,
`log_prob`, `ptr`, `scores` e vetores de saída; os caches contêm apenas objetos imutáveis
protegidos pelo próprio `lru_cache` do CPython.

## 18.4 Equivalência analítica e regressões

A validação exaustiva comparou `app.audio_engine.pyin.pyin` com `librosa.pyin` em 103 cenários
bit a bit (valores exatos, inclusive `NaN`, `voiced_flag` e `voiced_prob`), cobrindo:

- tons de 65 Hz a 1046,5 Hz, incluindo B5 com `fmax=1000` (comportamento de um tom abaixo) e
  `fmax=1200` para cobrir C6;
- silêncio, ruído branco, ruído com voz, vibrato com harmônicos, glides, cliques, clipping,
  lacunas e trecho de transição entre notas;
- referências curtas e longas, `center=True/False`, resoluções de 0,05 a 1,0 semitons,
  `hop_length` variados, taxas de amostragem de 8 a 44,1 kHz, `fill_na=None` e sinais de 1 a
  2048 amostras;
- o WAV real do Creep (20.849 frames, 241 notas), com igualdade bit a bit de F0, vozeamento e
  confiança, e igualdade de todos os frames/notas produzidos por `analyze_pitch`.

Os testes em `backend/tests/test_pitch_optimization.py` cobrem equivalência direta e via
`analyze_pitch`, faixas baixas/altas, silêncio, baixa confiança, vibrato, transições, lacunas,
resoluções/segmentação customizadas, referências curtas/longas, empates do Viterbi em
transições sintéticas, cache imutável, análises simultâneas isoladas, interrupção do pYIN e da
extração, falha de extração, liberação do lock, restauração de status/notas/trajetória e
persistência. Os testes anteriores de contratos, API, persistência e auditoria integrada foram
mantidos sem enfraquecimento.

## 18.5 Desempenho e memória

Tempos em segundos; `analyze` inclui pYIN, montagem de frames e segmentação; a memória é o pico
de working set do processo filho após carga e análise, e `analisar/duração` é a razão entre o
tempo mediano de `analyze` e a duração do áudio:

| Referência | Duração | analyze original | analyze otimizado | ganho | analisar/duração (orig. → otim.) | frames / notas | pico memória original | pico memória otimizado | gravar/ler SQLite (otim.) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| curta sintética | 10 s | 5,144 s | 0,702 s | 7,33× | 0,514 → 0,070 | 862 / 1 | 267,0 MB | 266,6 MB | 0,013 / 0,013 s |
| média sintética | 60 s | 30,948 s | 4,217 s | 7,34× | 0,516 → 0,070 | 5.168 / 1 | 638,9 MB | 640,0 MB | 0,043 / 0,049 s |
| longa sintética | 180 s | 94,784 s | 13,332 s | 7,11× | 0,527 → 0,074 | 15.504 / 1 | 1.534,3 MB | 1.534,6 MB | 0,170 / 0,095 s |
| Creep (vocal isolado) | 242,045 s | 131,370 s | 19,949 s | 6,59× | 0,543 → 0,082 | 20.849 / 241 | 2.114,0 MB | 2.113,9 MB | 0,168 / 0,165 s |

Memória em MB decimais (10^6 bytes), pico de working set do processo filho após carga e
análise; a variação entre original e otimizado ficou dentro do ruído (≤ 0,2%). A eliminação da
matriz densa `value` e o uso de ponteiros compactos no Viterbi reduziram a alocação dessa
etapa, mas o pico global é dominado pelo estágio YIN/autocorrelação, comum às duas
implementações e proporcional à duração/estados. O benchmark também registra o working set
antes da análise e os tempos por etapa para reprodução local.

As repetições cronometradas do cenário otimizado no benchmark do repositório foram: curta
0,698/0,727/0,702 s; média 4,207/4,313/4,217 s; longa 13,295/13,368 s; Creep 19,893/20,006 s.
O baseline foi medido com o mesmo protocolo (WAVs, parâmetros, carga e repetições) antes da
integração. A diferença analítica entre baseline e produção é zero: mesmos frames, mesmas
frequências exatas (0 diferença em Hz e em cents), mesma confiança (0 diferença), mesmo
vozeamento, mesmas notas/MIDI e mesmos limites; a validação bit a bit independente confirmou
também os vetores brutos do Creep.

Distribuição do tempo otimizado por etapa (segundos; uma execução isolada por cenário):

| Referência | framing | yin | observations | transition_plan | viterbi | pYIN total | montar frames (estimate_pitch − pYIN) | segmentação/resultado (analyze − estimate_pitch) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10 s | 0,001 | 0,180 | 0,096 | 0,00003 | 0,399 | 0,676 | 0,004 | 0,021 |
| 60 s | 0,003 | 1,141 | 0,578 | 0,00004 | 2,378 | 4,100 | 0,043 | 0,074 |
| 180 s | 0,009 | 3,950 | 1,745 | 0,00006 | 7,155 | 12,858 | 0,132 | 0,342 |
| Creep | 0,011 | 5,562 | 4,110 | 0,00006 | 9,653 | 19,336 | 0,208 | 0,405 |

O carregamento inclui decodificação, downmix mono e reamostragem: 0,001 s (10 s), 0,006 s
(60 s), 0,021 s (180 s) e 0,477 s (Creep, 42,7 MB/44,1 kHz estéreo → 22,05 kHz mono); o probe
fica em 0,0001–0,0002 s. A persistência/leitura SQLite permanece abaixo de 0,2 s mesmo no
Creep. O Viterbi, agora sem materializar a matriz densa de transição a cada passo, e o YIN continuam
dominando o tempo do pYIN; não foi alterado nenhum parâmetro para obter o ganho.

## 18.6 Concorrência, lock e interrupção

- **Caches e buffers:** `_transition_plan` e `_threshold_prior` retornam apenas arrays
  marcados como somente leitura, sem estado mutável compartilhado. O `lru_cache` é seguro para
  chamadas concorrentes; cada análise usa buffers locais próprios. Teste com seis análises
  simultâneas em threads confirma resultados idênticos e isolados.
- **Lock global de extração:** `_extraction_lock` foi mantido intencionalmente. Ele preserva o
  contrato existente de retornar `409 reference_extraction_busy` quando outra referência está em
  análise, evita corrida no ciclo de status/notas/trajetória e impede múltiplas extrações
  pesadas simultâneas multiplicando o pico de memória (centenas de MB por análise longa).
  O escopo do lock é liberado em `finally`, inclusive em falha ou interrupção.
- **Interrupção/cancelamento:** além de liberar o lock, a extração restaura o estado anterior
  da referência em `BaseException` (por exemplo `KeyboardInterrupt`) sem sobrescrever notas ou
  trajetória já persistidas. O pYIN otimizado não mantém estado global mutável que possa ficar
  inconsistente após uma interrupção; o cache é determinístico e reutilizável.

## 18.7 Limitações e o que não foi alterado

- O detector continua sendo exatamente o pYIN do Librosa 0.11; nenhum modelo alternativo foi
  introduzido. A complexidade continua crescendo com o número de frames e de estados, e a
  extração longa continua sendo síncrona na requisição e serializada pelo lock global.
- A implementação ainda materializa `observation_probs`/`log_prob` e os ponteiros de
  backtracking para toda a referência; o pico de memória do processo permaneceu praticamente
  igual ao baseline (variação ≤ 0,2%), pois é dominado pela etapa YIN/autocorrelação comum às
  duas implementações e cresce com a duração. A matriz densa `value` e ponteiros compactos
  reduzem a alocação do Viterbi, mas não o pico global. Processamento em blocos do Viterbi não
  foi adotado para não alterar desempates/estado.
- O WAV do Creep é local e não versionado; o benchmark o inclui apenas quando presente. A
  validação manual física dos Marcos 2.9–2.15 permanece pendente por falta de microfone e fones
  confiáveis e não foi alterada por este marco.
- Não foram alterados schema/transações SQLite, experiência visual, prática, persistência de
  takes ou dependências.

## 18.8 Validação final

- Validação exaustiva de equivalência: 103 cenários sintéticos/paramétricos comparados bit a
  bit com `librosa.pyin` (todos iguais) e Creep completo (F0, `voiced_flag` e `voiced_prob`
  iguais; 20.849 frames e 241 notas).
- Benchmark reproduzível: `uv run python -m evaluation.extraction_benchmark --impl production
  --out ...` (com workers de memória) e medições baseline equivalentes no mesmo ambiente;
  resultados nas tabelas acima.
- Backend: `uv run pytest` → 483 passed, 6 xfailed (54 s); `uv run ruff check .` → aprovado;
  `uv run ruff format --check .` → 106 arquivos formatados.
- Frontend: `pnpm test` → 232 passed (0 falhas); `pnpm lint`, `pnpm typecheck`,
  `pnpm format:check` e `pnpm build` → aprovados.
- O WAV local do Creep não foi alterado nem versionado; nenhum arquivo fora do escopo foi
  modificado.

A validação manual física dos Marcos 2.9–2.15 continua pendente por falta de microfone e fones
confiáveis; este marco não alterou captura, interface ou reprodução e não substitui esse
roteiro.
