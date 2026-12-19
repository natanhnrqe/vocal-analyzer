# 17. Auditoria técnica e funcional integrada (Marco 2.14)

> **Estado.** Implementado e coberto por testes automatizados. A validação manual física dos
> Marcos 2.9–2.14 continua **pendente** neste ambiente, por ausência de microfone e fones
> confiáveis; o marco não substitui essa verificação nem altera a detecção de pitch.

Este documento registra a auditoria do fluxo completo do Vocal Analyzer, os problemas reais
encontrados, as correções aplicadas, o que permanece conhecido ou não corrigido, os testes, as
medições de desempenho e o roteiro manual pendente. Não foram adicionadas funcionalidades,
páginas, editores, dependências ou autenticação; o SQLite, o algoritmo de pitch e a precisão
foram preservados.

## 17.1 Escopo e método

Fluxo auditado ponta a ponta:

1. importar referência (upload, validação de conteúdo, nome e limites);
2. extrair notas e trajetória vocal, revisar/editar notas e metadados;
3. navegar/selecionar, reproduzir, mover playhead, fazer scrub e buscar (seek);
4. cantar junto, capturar microfone, pausar/retomar, repetir trecho e encerrar;
5. revisar a execução, diagnosticar ocorrências e praticar seleção/ocorrência;
6. salvar explicitamente e de forma idempotente, listar, abrir, comparar e excluir execuções;
7. excluir referência e verificar cascata em SQLite e no diretório gerenciado de áudio;
8. trocar de referência, desmontar a sessão e repetir execuções.

Também foram revisados: validação e contratos HTTP, limites de upload, caminhos/interno de
armazenamento, migrações SQLite, transações, concorrência, tratamento de erros sem exposição de
caminhos locais/stack traces, ciclo de vida de `MediaStream`/`AudioContext`/`AudioWorklet`/worker,
listeners, timers, subscriptions, estados de carregamento e preservação de dados temporários.
A auditoria foi feita por leitura do código, diff revisado, linha de base e suíte completa
existentes, novos testes de regressão/integrados e medições locais reproduzíveis.

### Arquitetura dos fluxos

- **Frontend**: `SongStudio.tsx` mantém a sessão de áudio em `songSession.ts` (`createSongSession`),
  a captura em memória em `songTake.ts` (`createSongTake`), a serialização em `takeTransfer.ts` e o
  histórico remoto em `useTakeHistory.ts`. A prática usa `practiceModel.ts`,
  `practiceNavigation.ts`, `musicalEvaluation.ts` e `practiceEvolution.ts` sem segundo motor de
  avaliação. A sincronização usa `sessionTiming.ts` (relógio de saída audível, latência de
  entrada, passagens de loop e seek).
- **Captura**: `audio/live/capture.ts` e `audio/microphone.ts` abrem o `MediaStream` não
  processado, conectam `AudioWorklet`/worker e liberam trilhas, nós, portas e contexto em todos os
  caminhos de encerramento, erro, permissão negada, perda de dispositivo e aborto.
- **Backend**: rotas `app/api/routes/*` → serviços `ReferenceLibraryService` e
  `VocalTakeService` → repositórios SQLite (`SqliteReferenceRepository`,
  `SqliteTakeRepository`) e `LocalReferenceAudioStorage`. O banco guarda metadados/notas/
  trajetórias/execuções; o áudio fica em diretório gerenciado com chave interna e nome original
  apenas como rótulo. `apply_migrations` evolui o schema até a versão 4.
- **Persistência de trajetória**: amostras são gravadas com posição, tempo, frequência nula ou
  positiva e confiança, sem arredondar, decimar ou corrigir oitava. Execuções guardam passagens,
  eventos (`observation`/`gap`) e trecho praticado opcional.

## 17.2 Problemas encontrados e corrigidos

Nenhum problema **crítico** (perda de dados irreversível, execução arbitrária, exposição de
arquivos locais ou corrupção silenciosa de áudio) foi confirmado. Os problemas reais encontrados
foram:

### Gravidade alta

| # | Problema | Correção |
| --- | --- | --- |
| A1 | `apply_migrations` lia as versões aplicadas fora de transação/lock e aplicava cada migração sem rollback único; duas inicializações concorrentes podiam disputar o schema e uma falha parcial deixava objetos/registros pela metade. | `backend/app/persistence/migrations.py`: `BEGIN IMMEDIATE`, releitura das versões sob o bloqueio, aplicação na mesma transação e `rollback()` total em qualquer erro. |
| A2 | A persistência de sequência de notas (`_persist_sequence`) gravava notas/trajetória em uma transação e metadados em outra (`update_metadata`); uma falha intermediária podia deixar notas novas com metadados antigos (ou estado de processamento divergente). | `backend/app/persistence/reference_repository.py` + `backend/app/services/reference_library.py`: `replace_note_sequence` aceita metadados permitidos (`title`, `artist`, `bpm`, `key_signature`, `time_signature`), valida o domínio antes e atualiza metadados, status, origem, notas e trajetória em uma única transação `BEGIN IMMEDIATE`. |
| A3 | O salvamento idempotente de execução verificava a existência do `client_token` fora do bloqueio de escrita; chamadas concorrentes com o mesmo token podiam colidir na restrição única em vez de retornar a mesma execução. | `backend/app/persistence/take_repository.py`: `BEGIN IMMEDIATE` antes da verificação da referência, busca do token e inserção na mesma transação. |
| A4 | A captura em memória (`createSongTake`) descartava silenciosamente eventos fora de ordem e aceitava lacunas inválidas/sobrepostas; `load` substituía parcialmente o conteúdo antes de validar tudo, contrariando a regra de nunca alterar a trajetória silenciosamente. | `frontend/src/features/studio/songTake.ts`: validação de timestamps/gaps/ordem/sobreposição; `append` lança erro em vez de descartar; `load` valida todas as passagens antes de substituir o conteúdo atual. |

### Gravidade média

| # | Problema | Correção |
| --- | --- | --- |
| M1 | `TakePass` (backend) aceitava observação ou outra lacuna começando dentro de uma `TakeGap` já existente, gerando trajetórias sobrepostas persistidas. | `backend/app/takes/models.py`: rejeita eventos posteriores sobrepostos ao fim da lacuna anterior. O frontend ganhou a mesma regra em `songTake.ts`. |
| M2 | `loadTake` parava reprodução, microfone e captura antes de carregar a execução salva; um take persistido inválido derrubava a sessão atual em vez de preservá-la. | `frontend/src/features/studio/songSession.ts`: `take.load` valida antes de `stopPlayback`/`disconnectMicrophone`; em erro, o take e a reprodução atuais permanecem. |
| M3 | Exceção de validação vinda de `alignCapturePasses`/`take.append` dentro de `onEvents` não era tratada no callback do microfone, podendo escapar como erro não capturado e deixar captura ativa. | `songSession.ts`: o callback captura a falha e chama `fail`, pausa a reprodução, desconecta o microfone e publica `microphone: 'failed'` com mensagem explícita. |
| M4 | Abrir ou comparar execuções salvas com dados inválidos em `SongStudio.tsx` podia lançar exceção não tratada na UI. | `SongStudio.tsx` + `useTakeHistory.ts`: `reportOpenError`/`reportComparisonError` exibem o erro e preservam a seleção/sessão anterior. |
| M5 | Respostas atrasadas de salvar/abrir/excluir/comparar podiam atualizar o estado da referência anterior ou após desmontagem; a troca de referência não limpava imediatamente todos os estados do histórico. | `useTakeHistory.ts`: guardas de montagem, referência atual e número de operação em cada ação; limpeza imediata de todos os estados ao trocar `referenceId`; listagem já cancelava por efeito. |
| M6 | `initialize_database` podia falhar com `database is locked` ao ativar `PRAGMA journal_mode = WAL` concorrentemente, pois esse pragma não respeita o `busy_timeout` durante a disputa inicial. | `backend/app/persistence/database.py`: `_enable_wal` repete a ativação dentro do mesmo prazo de espera configurado para escritas. |
| M7 | Em `captureMicrophone`, chamadas repetidas de `release()`/`stop()` podiam limpar listeners, fechar contexto, encerrar trilhas ou agendar timers de timeout mais de uma vez. | `frontend/src/audio/microphone.ts`: flags `released`/`stopping` tornam `release` e `stop` idempotentes, limpam o timer e não repetem efeitos. |

### Gravidade baixa

| # | Problema | Correção |
| --- | --- | --- |
| B1 | `TakeObservation.analysis_hz` retornava `raw_hz` antes do frame suavizado, apesar do contrato documentado de usar o frame suavizado (o valor não tinha uso atual no backend e não foi alterado para exibição). | `backend/app/takes/models.py`: retorna `smoothed_hz`; `display_hz` permanece separado para apresentação. Teste de regressão adicionado. |
| B2 | Comentário/estado de erro de abertura de take e de comparação não tinha caminho dedicado na UI. | `useTakeHistory.ts` expõe `reportOpenError` e `reportComparisonError`, usados por `SongStudio.tsx`. |

Nenhuma detecção de pitch foi modificada, nenhum valor foi arredondado/decimado na persistência,
nenhuma oitava foi corrigida e nenhum áudio de microfone passou a ser armazenado.

## 17.3 Problemas não corrigidos e justificativa

| Item | Situação / justificativa |
| --- | --- |
| Desempenho da extração de pitch (pYIN/librosa) | Medido: ~11,4 s para 10 s sintéticos, ~93,6 s para 180 s e ~129,3 s para o Creep de 242 s. O gargalo é o próprio estimador de F0, síncrono na requisição e serializado por um lock global de extração. Não foi otimizado nem trocado porque o escopo proíbe sacrificar precisão/alterar o algoritmo sem evidência concreta; está documentado como limitação conhecida. |
| `captureMicrophone` idempotente em teste automatizado Node | Depende de `MediaStream`, `AudioContext`, `AudioWorklet` e do import `?url` do Vite; o ambiente de testes atual é Node sem DOM/Web Audio. A correção foi revisada e compilada; o comportamento físico permanece no roteiro manual pendente. |
| Guardas de respostas atrasadas de `useTakeHistory` em teste de DOM dedicado | Não há jsdom/testing-library no projeto (e não foram adicionadas dependências). A lógica segue coberta por typecheck/lint, revisão e testes de transporte/sessão/histórico existentes. |
| Medição de decodificação/carregamento do Creep no navegador | O ambiente automatizado mediu carga/extração no backend; o decode de um WAV de 42,7 MB no navegador não tem automação de browser neste projeto e fica no roteiro manual. |
| Validação manual física dos Marcos 2.9–2.14 | Pendente por falta de microfone e fones confiáveis. O Marco 2.14 não altera captura/pitch e não pode ser declarado fisicamente validado sem esse roteiro. |
| Autenticação/autorização e serviços externos | Fora do escopo; a API segue local e sem autenticação por decisão do produto. |
| Testes de referência longa com áudio real no CI | O teste automatizado cobre trajetória longa (12.000 amostras e 600 notas) sem depender do WAV local; o Creep é usado apenas em medição manual/local e não é versionado. |

## 17.4 Testes automatizados e cobertura dos cenários

### Novos testes desta auditoria

- `backend/tests/test_auditoria_integrada.py`:
  - fluxo HTTP integrado: importar WAV com nome `../../creep.wav`, extrair notas e trajetória,
    verificar bytes originais e armazenamento gerenciado, salvar duas execuções com trecho,
    reenviar o mesmo `client_token`, reiniciar a aplicação, reabrir notas/trajetória/execução,
    excluir execução e excluir referência com cascata em SQLite e arquivos físicos;
  - rejeição de lacuna sobreposta, eventos fora de ordem e timestamp inválido sem persistir;
  - atomicidade/rollback de migração com falha e inicialização concorrente (8 threads);
  - rollback de notas+metadados+trajetória em falha no meio da transação;
  - salvamento concorrente com mesmo `client_token` (8 threads) sem duplicar passagens/eventos;
  - referência de banco legado na versão 2 (com áudio e notas) atualizada até a versão 4,
    abrindo pela API com notas, sem trajetória, editando nota e mantendo compatibilidade;
  - trajetória longa (12.000 amostras, 600 notas) com persistência/leitura sem perda de precisão e
    exclusão em cascata.
- `backend/tests/test_vocal_takes.py`: rejeição de evento/lacuna sobreposta e contrato de
  `analysis_hz` usando `smoothed_hz`.
- `frontend/tests/auditoriaIntegrada.test.mjs`: validação de `createSongTake` sem descartar dados
  válidos, `load` atômico, rejeição de take persistido com sobreposição, `loadTake` inválido sem
  interromper reprodução/microfone e falha explícita de `onEvents` malformado com limpeza do
  microfone.

### Mapa dos cenários auditados

| # | Cenário | Cobertura automatizada principal |
| --- | --- | --- |
| 1 | Importação/validação de referência e extração de notas/trajetória | `test_auditoria_integrada.py`, `test_reference_api.py`, `test_reference_notes_api.py`, `test_reference_pitch_trajectory.py`, `test_audio_import.py` |
| 2 | Persistência e recuperação fiel da trajetória | `test_auditoria_integrada.py`, `test_reference_pitch_trajectory.py` |
| 3 | Referência antiga sem trajetória | `test_auditoria_integrada.py`, `test_vocal_takes.py`, `test_reference_pitch_trajectory.py` |
| 4 | Captura, encerramento e revisão | `songReview.test.mjs`, `songTransport.test.mjs` |
| 5 | Revisão, diagnóstico e ocorrência | `musicalEvaluation.test.mjs`, `practiceNavigation.test.mjs`, `executionAnalysis.test.mjs` |
| 6 | Prática por seleção/ocorrência | `practice.test.mjs`, `practiceNavigation.test.mjs`, `songTransport.test.mjs` |
| 7 | Repetição independente e passagens separadas | `songTransport.test.mjs`, `studioSession.test.mjs`, `practice.test.mjs` |
| 8 | Pausa, retomada, scrub e seek | `songTransport.test.mjs`, `studioSession.test.mjs` |
| 9 | Salvamento explícito e idempotente | `test_vocal_takes.py`, `test_auditoria_integrada.py`, `takeHistory.test.mjs` |
| 10 | Recuperação persistida após reinício | `test_auditoria_integrada.py`, `test_vocal_takes.py` |
| 11 | Comparação de execuções | `takeHistory.test.mjs`, `takeComparisonModel.ts` via testes, `test_reference_compare_api.py` |
| 12 | Exclusão de execução e de referência com cascata | `test_vocal_takes.py`, `test_auditoria_integrada.py`, `test_reference_repository.py` |
| 13 | Falha de permissão/inicialização de captura | `songTransport.test.mjs` |
| 14 | Troca de referência durante/depois da sessão | `songReview.test.mjs`, `songTransport.test.mjs` |
| 15 | Limpeza de microfone, contexto, worker, listeners e timers | `songTransport.test.mjs`, `songReview.test.mjs`, revisão de `microphone.ts`/`live/capture.ts` |
| 16 | Referências/trajetórias longas | `test_auditoria_integrada.py` (trajetória longa); medições de Creep/180 s registradas em 17.5 |
| 17 | Dados anteriores às migrations recentes | `test_vocal_takes.py`, `test_reference_pitch_trajectory.py`, `test_auditoria_integrada.py` |
| 18 | Segurança de upload, conteúdo real, limites e nome original | `test_audio_import.py`, `test_reference_api.py`, `test_reference_notes_api.py`, `test_reference_storage.py` |
| 19 | Path traversal/chaves de armazenamento e exclusão segura | `test_reference_storage.py`, `test_reference_api.py`, `test_auditoria_integrada.py` |
| 20 | Erros da API sem caminho local/stack trace e consistência transacional | `test_auditoria_integrada.py`, `test_reference_api.py`, `test_vocal_takes.py`, `test_auditoria_integrada.py` (concorrência/rollback) |

Os testes existentes dos Marcos 1–2.13 foram preservados e executados sem enfraquecimento.
Validação final (frontend e backend) deve ser executada novamente após qualquer edição.

## 17.5 Desempenho medido

Medições locais no backend (Windows, Python do `.venv`, sem alteração do algoritmo), com WAVs
sintéticos de 22.050 Hz (tom senoidal de 220 Hz) e o WAV local não versionado
`test/Radiohead - Creep (Vocals Only).wav` (242,04 s, 44.100 Hz, estéreo PCM_16, 42.696.912 bytes).
Tempos em segundos; `analyze` inclui pYIN/segmentação; persistência inclui notas+trajetória em
SQLite e leitura de volta.

| Referência | Duração | Tam. WAV | probe | load p/ 22050 Hz | analyze | gravar SQLite | ler SQLite | frames | notas |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| curta sintética | 10 s | 441 KB | 0,000 | 0,001 | 11,421 | 0,013 | 0,013 | 862 | 1 |
| média sintética | 60 s | 2,65 MB | 0,000 | 0,007 | 34,094 | 0,039 | 0,050 | 5.168 | 1 |
| longa sintética | 180 s | 7,94 MB | 0,000 | 0,018 | 93,647 | 0,104 | 0,151 | 15.504 | 1 |
| Creep (vocal isolado) | 242,04 s | 42,7 MB | 0,000 | 0,475 | 129,345 | 0,212 | 0,159 | 20.849 | 241 |

Conclusões: o custo dominante é a extração de F0 (aprox. 0,5–1,1× a duração do áudio, conforme
conteúdo); persistência/leitura de trajetória e notas é sublinear e abaixo de 0,25 s mesmo no
Creep, com 20.849 amostras e 241 notas. O carregamento do WAV de 42,7 MB para análise levou
0,475 s. Não foi feita otimização do estimador para não sacrificar precisão.

## 17.6 Roteiro manual pendente (físico)

> **Não executado.** Requer microfone e fones confiáveis, backend e frontend em execução.
> Distinto da validação automatizada acima: os itens abaixo são a verificação física pendente dos
> Marcos 2.9–2.14.

Pré-requisitos: referência curta (ex.: tom/WAV de até ~15 s), referência longa (Creep com notas
analisadas) e microfone/fones conectados; conferir que `test/Radiohead - Creep (Vocals Only).wav`
permanece fora do Git.

1. Importar a referência curta e a longa; confirmar áudio tocando, notas/trajetória exibidas e
   reprodução responsiva no Creep.
2. Cantar junto à referência curta: iniciar captura, observar pitch ao vivo, pausar/retomar, mover
   playhead/seek e encerrar; confirmar que a execução permanece em memória para revisão.
3. Revisar a execução: confirmar diagnóstico coerente, ocorrências navegáveis e ausência de
   resultados inventados com dados insuficientes.
4. Praticar por seleção de notas e por ocorrência; confirmar reprodução limitada ao trecho,
   repetição automática com passagens separadas e limpeza ao encerrar a prática.
5. Salvar explicitamente a tentativa, recarregar a página e abrir a execução salva; confirmar
   trecho praticado, notas, lacunas e timestamps preservados, sem áudio do microfone armazenado.
6. Comparar duas execuções e excluir uma execução; excluir a referência e confirmar cascata no
   histórico e ausência de arquivos residuais em `backend/data`.
7. Trocar de referência durante/depois da captura e repetir o ciclo; confirmar que microfone,
   contexto de áudio, worker/listeners, loop e seleção foram liberados e que a nova referência
   começa limpa.
8. No Creep, repetir captura, pausa/retomada, seek/loop, revisão, salvamento e comparação; medir
   percepção de latência e responsividade do editor durante a reprodução.
9. Negar permissão do microfone e simular desconexão do dispositivo; confirmar mensagens claras,
   preservação da reprodução/take quando aplicável e liberação ao final.
10. Conferir visualmente que não há sobreposição de voz sobre notas/lacunas, que o playhead e o
    áudio permanecem sincronizados e que a interface não bloqueia durante carregamentos/erros.

## 17.7 Resultado da auditoria

- Correções aplicadas sem ampliar o produto e sem alterar schema além da auditoria (migrações
  1–4 permanecem compatíveis).
- Segurança de arquivos preservada: nome original é rótulo, chave interna é gerada pelo servidor
  com validação de path traversal, uploads são validados por conteúdo real/limites e erros HTTP
  não expõem caminhos locais ou stack traces.
- Suíte completa, lint, typecheck, formatação e build foram aprovados após as correções (ver
  relatório final da entrega/commit).
- A validação física dos Marcos 2.9–2.14 permanece explicitamente pendente.
