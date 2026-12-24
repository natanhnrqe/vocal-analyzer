# 20. Processamento e importação de referências na Biblioteca (Marco 2.17)

> **Estado.** Implementado e coberto por testes automatizados. O fluxo de importação e análise de
> referências passou a expor estados explícitos, progresso real por etapa, cancelamento
> cooperativo e recuperação após falhas ou reinício, sem alterar detecção, parâmetros do pYIN,
> lock global, prática, editor, dependências ou schema SQLite. A validação manual física dos
> Marcos 2.9–2.17 continua **pendente** neste ambiente, por ausência de microfone e fones
> confiáveis.

Este documento registra o mapeamento do fluxo existente antes das alterações, o modelo de estados
e transições, o progresso e o cancelamento, a recuperação pós-reinício, as mudanças no frontend,
os testes determinísticos adicionados, os benchmarks de revalidação do Marco 2.16 e as limitações
remanescentes.

## 20.1 Objetivo e restrições

O objetivo do Marco 2.17 é auditar e aprimorar a experiência completa de importação e análise de
referências na Biblioteca existente, atuando em estados, feedback de progresso, cancelamento
seguro, tratamento de falhas, recuperação e responsividade da interface.

Restrições preservadas:

- detecção de pitch, parâmetros e resultados do pYIN/Viterbi bit a bit inalterados;
- lock global de extração e contrato `409 reference_extraction_busy` mantidos;
- prática, avaliação, editor de notas, identidade visual e componentes aprovados preservados;
- nenhuma dependência nova, nenhuma infraestrutura nova e nenhuma migração de schema;
- WAV local do Creep fora do Git e inalterado;
- alterações preexistentes dos commits `c4234e5` e `5009886` preservadas.

## 20.2 Fluxo auditado antes das mudanças

O mapeamento percorreu todo o caminho de uma referência:

1. **Seleção** do arquivo em `ReferenceImportForm`, com validação de formato, tamanho e duração no
   navegador e no backend.
2. **Upload** (`POST /references`) com criação do registro e do áudio em disco; a referência só
   existe após a conclusão do upload.
3. **Validação/decodificação** do áudio no backend (`load_audio`/`probe_audio`), sujeita a limites
   de duração, canais e taxa.
4. **Preparação** da extração (carregamento, downmix, parâmetros efetivos).
5. **pYIN** em blocos no motor de áudio (`backend/app/audio_engine/pyin.py`), incluindo a
   construção das observações e o Viterbi em streaming.
6. **Observações e segmentação** de notas em `pitch.py`.
7. **Persistência** atômica em SQLite via `ReferenceRepository`.
8. **UI** da Biblioteca (`LibraryPage`, `ReferenceDetail`, `ReferenceList`) e do estúdio
   (`SongStudio`), com disparo de extração de notas e de trajetória.
9. **Editor** de notas, que permaneceu inalterado, mas passou a ser protegido contra mutações
   concorrentes na mesma referência durante uma análise ativa.

## 20.3 Modelo de estados e transições

`ProcessingStatus` passou a cobrir:

- `pending`: estado ocioso persistido;
- `processing`: análise em andamento;
- `cancelling`: cancelamento solicitado e aguardando confirmação de encerramento;
- `cancelled`: análise encerrada cooperativamente sem conclusão;
- `completed`: análise concluída com notas/trajetória consistentes;
- `failed`: falha registrada com mensagem objetiva;
- `needs_review`: resultado residual aguardando revisão.

No frontend existem ainda dois estados de fase:

- `uploading`: ocorre apenas no frontend, antes de a referência existir no backend;
- `idle`: corresponde ao `pending` persistido;
- `queued` **não** é emitido, porque não existe fila real no backend; não foram criados estados
  artificiais para simular espera.

As transições canônicas estão em `backend/app/reference/processing.py`, onde repetir o mesmo
estado é idempotente. `pending` pode ir para `processing`, `cancelling` ou `cancelled`.
`processing` pode ir para `completed`, `failed`, `needs_review` ou `cancelling`. `cancelling` só
é confirmado como `cancelled` após o encerramento efetivo do trabalho; nunca é inferido apenas
pelo pedido. `PUT /references/{id}/status` não pode fabricar `processing`, `cancelling` nem
`cancelled` (`ensure_manual_status_update`), impedindo que a edição manual de metadados simule
uma análise em execução ou um cancelamento não ocorrido.

`cancelling` e `cancelled` foram adicionados ao domínio e usados na coluna `processing_status`,
que é `TEXT` sem `CHECK`, portanto sem migração de schema.

## 20.4 Progresso real por etapa

`ProcessingProgress` é imutável e contém `stage`, `started_at`, `updated_at`, `completed_frames`,
`total_frames` e `cancel_requested`. As etapas expostas são:

1. `decoding`;
2. `preparing`;
3. `yin`;
4. `observations`;
5. `viterbi`;
6. `segmenting`;
7. `persisting`;
8. `finalizing`.

O backend emite progresso a partir do trabalho real: quadros processados no pYIN, etapa corrente
e marcos de persistência/finalização. Não há percentuais inventados nem avanço simulado. Para
evitar atualizações excessivas, atualizações de quadros da mesma etapa são limitadas a 0,1 s;
mudanças de etapa e a conclusão (`completed_frames == total_frames`) são sempre publicadas.

O progresso é entregue por `GET /references/{id}/status` no campo opcional `progress`. O frontend
separa claramente upload, análise, etapa atual, quadros e tempo decorrido, usando o relógio local
apenas para exibir o tempo desde o início (`started_at`), sem derivar percentual a partir do
tempo.

## 20.5 Cancelamento cooperativo e seguro

O cancelamento é explícito via `POST /references/{id}/cancel`, que retorna o snapshot de status
(incluindo `progress`). O backend usa `request_cancellation`, idempotente e restrito ao `job`
ativo da referência solicitada; não é possível cancelar a análise de outra referência.

No motor de áudio, `cancel_check` e `progress` são callbacks opcionais em `pyin` e `pitch`. Os
callbacks verificam o evento de cancelamento entre blocos, no setup, na segmentação e no
backtracking final (`finish`), sem alterar contas, desempates ou resultados quando não há
cancelamento. Não há encerramento forçado de threads: o trabalho termina de forma cooperativa e
libera buffers e o lock global.

O serviço combina:

- `_job_lock` (`RLock`) para proteger estado do job, transições e finalização;
- `_active_job` em memória para identificar o job em execução da referência;
- `_extraction_lock` global não bloqueante, que preserva `409 reference_extraction_busy`;
- finalização e commit do repositório linearizados contra cancelamento sob `_job_lock`.

Consequências desse desenho:

- um cancelamento solicitado antes do commit vence e nenhuma gravação parcial ocorre;
- um cancelamento que chega depois da conclusão não reclassifica uma análise concluída como
  `cancelled`;
- ao reprocessar uma referência, os dados anteriores são preservados em caso de falha ou
  cancelamento até o commit atômico;
- `cancelled` só é persistido após a confirmação de encerramento do trabalho;
- se um job ainda não começou ou já terminou, `PROCESSING`/`CANCELLING` órfão persistido é
  encerrado como `CANCELLED` sem afetar outras referências;
- cancelamento de uma extração isolada de trajetória não altera o `processing_status` persistido
  das notas, mas aparece no progresso ativo.

Durante um job ativo, mutações na mesma referência (importar/editar/apagar/revisar notas,
substituir sequência, metadados, status manual e exclusão) são rejeitadas por
`_mutation_guard(track_id)` com `reference_extraction_busy` (HTTP `409` para `PUT /status`).
Mutações em outras referências continuam permitidas. Isso impede que o editor altere notas no
meio de um commit.

## 20.6 Recuperação, falhas e respostas atrasadas

A recuperação é lazy: ocorre na primeira operação do serviço após um reinício, sem infraestrutura
nova. `_recover_stale_tracks` / `recover_interrupted_processes` usam
`repository.list_ids_by_status` para não materializar todas as referências. As regras são:

- `CANCELLING` órfão → `CANCELLED`;
- `PROCESSING` órfão com notas não vazias → `COMPLETED` se já estava em `REVIEWED`, senão
  `NEEDS_REVIEW`;
- `PROCESSING` órfão sem notas → `FAILED`.

Falhas em decodificação, preparação, YIN, Viterbi, segmentação, persistência e SQLite são
tratadas sem marcar conclusão artificial. O `ReferenceRepository` suporta `cancel_check` em
transações e mantém rollback atômico. Se a gravação da confirmação de cancelamento/restauração
no SQLite falhar, a exceção é capturada, `_recovered` é limpo e uma recuperação lazy posterior
é tentada novamente. Exceções durante a extração (`BaseException`, `ReferenceError`,
`AudioLoadError`, `ValueError`) não sobrescrevem um job já concluído.

Respostas HTTP repetidas ou atrasadas são seguras: o status é idempotente, a conclusão de um job
antigo não sobrescreve uma referência nova, e o frontend descarta respostas fora de ordem.

## 20.7 Frontend

- `processingState.ts` concentra a lógica pura de fases, descrição de progresso sem percentual
  inventado, tempo decorrido e descarte de respostas fora de ordem (`ResponseOrder` e
  `applyStatusResponse`).
- `SongStudio` faz polling de status a cada 1 s, mantém token/sequência por referência, ignora
  respostas antigas, aborta requisições ao desmontar ou trocar de referência, exibe etapa,
  quadros, tempo decorrido e botão de cancelar, e trata `reference_extraction_cancelled`.
- O componente é remontado com `key={detail.id}` ao trocar de referência, evitando herdar
  progresso incorreto.
- `ReferenceImportForm` suporta cancelamento do upload via `AbortController` e mostra estado e
  tempo de upload.
- `LibraryPage` limpa requisições pendentes ao desmontar/trocar de seleção e integra o fluxo de
  criação sem alterar a identidade visual aprovada.
- O cliente HTTP distingue abort externo, timeout e falha de rede, e preserva status/código de
  erros da API.

A comunicação de processamento é discreta e objetiva; detalhes técnicos ficam separados, sem
expor caminhos locais ou stack traces.

## 20.8 Testes

### Backend

- `backend/tests/test_reference_processing.py`: 66 testes cobrindo domínio e transições,
  idempotência, progresso e throttling, equivalência bit a bit dos callbacks do pYIN,
  cancelamento cooperativo por etapa e próximo da persistência, cancelamento isolado de
  trajetória, falhas em cada etapa e no SQLite, rollback atômico, recuperação pós-reinício/lazy,
  contrato HTTP, duplicidade, isolamento entre referências e guarda de mutação (serviço e HTTP).
- `backend/tests/test_singing_benchmark.py` recebeu apenas correção de formatação/imports exigida
  pelo Ruff; nenhuma lógica de benchmark foi alterada.

### Frontend

- `frontend/tests/processingState.test.mjs`: fases, progresso, tempo, `ResponseOrder` e descarte
  de respostas fora de ordem.
- `frontend/tests/referenceApi.test.mjs`: contrato dos endpoints de status/cancelamento, erros
  HTTP preservando status/código, timeout real distinto de abort externo e cancelamento de
  upload.
- `frontend/tests/referenceFormat.test.mjs`: rótulos e tons de status incluindo `cancelling` e
  `cancelled`.

## 20.9 Revalidação dos benchmarks do Marco 2.16

O benchmark reproduzível `uv run python -m evaluation.extraction_benchmark --impl production`
foi reexecutado no mesmo ambiente e comparado ao baseline registrado no Marco 2.16. A equivalência
analítica foi verificada bit a bit contra `librosa.pyin` nos quatro cenários (10 s, 60 s, 180 s e
Creep completo, 20.849 frames e 241 notas): zero divergências de frames, `voiced`, frequência,
cents, confiança, notas, MIDI, limites e confiança das notas.

| Cenário | Mediana 2.16 | Mediana 2.17 | Pico 2.16 | Pico 2.17 |
| --- | ---: | ---: | ---: | ---: |
| 10 s | 0,626 s | 0,645 s | 220,0 MB | 220,4 MB |
| 60 s | 3,822 s | 3,878 s | 252,0 MB | 251,5 MB |
| 180 s | 11,587 s | 12,034 s | 322,7 MB | 322,7 MB |
| Creep | 17,280 s | 17,631 s | 660,7 MB (~481,1 MB na análise) | 661,2 MB (~480,4 MB na análise) |

As pequenas variações de tempo e memória estão dentro do ruído de medição do ambiente; não há
regressão material de velocidade ou memória, e os resultados analíticos permanecem bit a bit
idênticos.

## 20.10 Validações executadas

- Backend: `uv run pytest -q`, `uv run ruff check .` e `uv run ruff format --check .` aprovados.
- Frontend: `pnpm test` (242 testes), `pnpm lint`, `pnpm typecheck`, `pnpm format:check` e
  `pnpm build` aprovados.
- `git diff --check` sem problemas; WAV local do Creep continua ignorado pelo Git.

## 20.11 Limitações e pendências

- A validação manual física dos Marcos 2.9–2.17 permanece pendente por ausência de microfone e
  fones confiáveis; a auditoria automatizada não substitui essa verificação.
- O cancelamento é cooperativo: o tempo de resposta depende do bloco em execução (pYIN/Viterbi),
  que verifica o pedido entre blocos e no encerramento, sem interromper threads à força.
- Não há fila real de análises; consequentemente `queued` não é usado e análises simultâneas de
  referências diferentes continuam limitadas pelo lock global ao contrato
  `409 reference_extraction_busy`.
- A recuperação pós-reinício é lazy (primeira operação do serviço) e baseada no estado persistido,
  sem processo supervisor ou infraestrutura adicional.
