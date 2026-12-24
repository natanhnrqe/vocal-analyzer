# 06 — Roadmap

O roadmap é organizado em fases e marcos. Cada marco só é considerado concluído quando
todos os critérios verificáveis forem atendidos e registrados.

## Fase 0 — Fundação técnica (concluída)

**Objetivo:** estabelecer repositório, documentação, ambientes e contratos mínimos.

| Entregável | Verificação |
| --- | --- |
| Monorepositório com `frontend/`, `backend/`, `docs/`, `desktop/` | Estrutura de diretórios conferida. |
| Documentação técnica em português | 9 documentos com conteúdo real. |
| Frontend React + TypeScript + Vite | `pnpm build` e `pnpm typecheck` sem erros. |
| Lint e formatação do frontend | `pnpm lint` e `pnpm format:check` aprovados. |
| Backend FastAPI com `/` e `/health` | Testes automatizados aprovados. |
| CORS restrito ao frontend local | Teste de preflight e de origem desconhecida. |
| Contrato de erro padronizado | Teste de 404 no formato `{"error": {...}}`. |
| Testes automatizados | `uv run pytest` aprovado. |
| Comunicação frontend → backend | Página inicial consulta `/health` e exibe o estado. |

**Fora da fase 0:** qualquer funcionalidade de análise, banco, usuários ou desktop.

---

## Marco 1 — Analisador vocal

**Objetivo:** transformar uma gravação de voz em notas musicais visualizadas em um piano
roll, com oitava correta e exportação em MIDI.

**Pré-requisitos:** fase 0 concluída.

### Funcionalidades

- Captura de microfone com seleção de dispositivo.
- Gravação e reprodução.
- Importação de WAV/MP3 e reprodução.
- Detecção de F0 e conversão para notas.
- Mitigação de erros de oitava.
- Segmentação de notas.
- Piano roll em Canvas 2D.
- Painel com nota, oitava, frequência e duração.
- Exportação do áudio e do MIDI.
- Base para acompanhamento em tempo real.

### Tarefas técnicas

| ID | Tarefa | Depende de |
| --- | --- | --- |
| T1.1 | Definir contratos TypeScript de nota, análise e áudio (`NoteEvent`, `AnalysisResult`). | — |
| T1.2 | Implementar `AudioContext` gerenciado e permissão de microfone. | T1.1 |
| T1.3 | Implementar gravação com `AudioWorklet` e geração de WAV. | T1.2 |
| T1.4 | Implementar reprodução e navegação no áudio. | T1.2 |
| T1.5 | Implementar importação e decodificação de WAV/MP3. | T1.1 |
| T1.6 | Implementar estimador de F0 no backend (YIN/pYIN) com testes sintéticos. | — |
| T1.7 | Implementar conversão frequência → nota com cents (base já existente em `audio_engine/notes.py`). | T1.6 |
| T1.8 | Implementar estratégia contra erro de oitava e métrica de avaliação. | T1.6 |
| T1.9 | Implementar segmentação de notas com histerese e duração mínima. | T1.7, T1.8 |
| T1.10 | Criar endpoint de análise e armazenamento temporário do arquivo. | T1.6 |
| T1.11 | Implementar cliente de análise no frontend e estados de progresso/erro. | T1.10 |
| T1.12 | Implementar piano roll em Canvas 2D com zoom e scroll. | T1.9 |
| T1.13 | Implementar painel de detalhes da nota. | T1.9 |
| T1.14 | Implementar exportação de áudio e MIDI. | T1.9 |
| T1.15 | Medir precisão, latência e taxa de erro de oitava em dataset de referência. | T1.9 |
| T1.16 | Implementar pré-visualização durante a gravação (opcional). | T1.3, T1.9 |

### Estado atual das tarefas de backend

| Tarefa | Estado |
| --- | --- |
| T1.6 — estimador de F0 | **Concluída (parcial)**: pYIN implementado; avaliação reproduzível com fixtures sintéticas e fala real ([doc 10](10-avaliacao-pitch.md)). Falta voz cantada com referência. |
| T1.7 — frequência → nota | **Concluída**: `notes.py` e `NoteEvent.from_frequency`. |
| T1.8 — erro de oitava e métrica | **Parcial**: métricas e investigação da borda de `fmax` prontas; mitigação de oitava ainda não existe. |
| T1.9 — segmentação de notas | **Pendente**: `NoteEvent` existe como contrato, mas não é gerado; aguarda política de confiança validada em voz real. |
| T1.10 — endpoint de análise | **Pendente**: nenhum endpoint fictício foi criado. |
| T1.14 — exportação | **Concluída**: áudio original baixado no frontend e MIDI implementado em `POST /analysis/midi`. |
| T1.15 — avaliação em dataset | **Iniciada**: ambiente e procedimento prontos (`backend/evaluation/`); dataset anotado de canto ainda não escolhido. |

Os contratos de domínio (`PitchFrame`, `NoteEvent`, `AnalysisResult`) e os schemas
Pydantic já existem, mas o fluxo HTTP de análise só deve ser implementado junto com o
armazenamento temporário e a segmentação.

### Dependências

- Librosa/SciPy/NumPy instalados (já presentes).
- Um dataset de referência (MIR-1K, PTDB-TUG ou gravações próprias anotadas).
- Decisão sobre decodificação de MP3 no servidor ou no cliente.

### Critérios de conclusão

- [ ] Gravar, parar e reproduzir áudio no navegador sem erros.
- [ ] Importar WAV e MP3 e reproduzir com controles de posição.
- [ ] Detectar F0 de sinais sintéticos (seno, sawtooth) com erro conhecido e documentado.
- [ ] Reportar nota e oitava corretas para pelo menos 90% dos quadros voiced de um dataset de validação — **meta a confirmar após a primeira medição**.
- [ ] Medir e documentar a taxa de erro de oitava (não apenas afirmar que é baixa).
- [ ] Segmentar notas e exibir piano roll coerente com o áudio.
- [ ] Exibir nota, oitava, frequência e duração ao selecionar uma nota.
- [x] Exportar MIDI válido e abri-lo em um DAW.
- [x] Exportar o áudio original sem alteração.
- [ ] Testes automatizados do motor de áudio e dos endpoints.
- [ ] Relatório de medição de precisão e latência anexado à documentação.

### Riscos

| Risco | Probabilidade | Impacto | Mitigação |
| --- | --- | --- | --- |
| Erros de oitava em vozes graves/agudas | Alta | Alto | Comparar YIN/pYIN, usar faixa de F0 por perfil, validar com dataset. |
| Latência do acompanhamento em tempo real | Média | Médio | Começar com análise offline; medir antes de prometer tempo real. |
| Ruído e consoantes gerando notas falsas | Alta | Médio | VAD, limiar de confiança, duração mínima e histerese. |
| Vibrato dividindo uma nota em várias | Alta | Médio | Suavização de contorno e agrupamento por estabilidade. |
| MP3 no backend | Média | Médio | Decodificar no navegador ou adicionar dependência dedicada. |
| Piano roll com desempenho ruim | Média | Médio | Desenho por viewport, `requestAnimationFrame`, camadas em Canvas. |

---

## Marco 2 — Treinador vocal

**Objetivo:** praticar músicas comparando a execução do usuário com uma referência vocal.

**Pré-requisitos:** Marco 1 concluído (detecção e segmentação confiáveis).

### Funcionalidades

- Catálogo de músicas e tonalidades.
- Reprodução de referência e faixa vocal isolada.
- Captura da voz durante a prática.
- Comparação de afinação, oitava, duração e timing.
- Pontuação e relatório visual.
- Primeira versão com referências pré-analisadas.

### Marco 2.1 — Biblioteca de referências (concluído)

O primeiro recorte do Marco 2 entrega a base de dados e a interface da biblioteca, sem
extração de melodia, reprodução sincronizada ou comparação.

| Entregue | Verificação |
| --- | --- |
| Domínio puro de `ReferenceTrack`, `ReferenceAudio`, `ReferenceNote` e `ReferenceNoteSequence` | Testes de invariantes, notas repetidas e polifonia. |
| SQLite local com migrações versionadas e repositório | Testes de CRUD, cascata e reabertura do banco. |
| Áudio em diretório gerenciado, fora do banco | Testes de chave segura, gravação atômica e remoção. |
| API de criar, listar, consultar, editar, excluir, notas e estado | Testes HTTP de fluxo completo, limites e erros. |
| Tela `#library` com importação, edição e exclusão | `pnpm typecheck`, `lint`, `build` e testes de helpers/serviço. |

Detalhes em [16-biblioteca-de-referencias.md](16-biblioteca-de-referencias.md). As notas
esperadas ficam `null` até a importação de MIDI ou a extração automática.

### Marco 2.2 — Importação de MIDI (concluído)

- `POST /references/{id}/notes/midi` lê o arquivo com `mido`, respeita mudanças de
  andamento, separa canais em vozes, ignora percussão e preserva notas repetidas.
- Preenche BPM, tonalidade e compasso quando a referência ainda não os tem.
- Substitui a sequência anterior e deixa a referência em `needs_review` para revisão.

### Marco 2.3 — Extração, reprodução e revisão de notas (concluído)

- `POST /references/{id}/notes/extract` reutiliza o pYIN e a segmentação do laboratório
  sobre o áudio armazenado, marcando a sequência como `needs_review`.
- `GET /references/{id}/audio` serve o arquivo original com suporte a range; o detalhe
  ganhou player.
- Notas podem ser editadas (`PATCH`), removidas (`DELETE`) e a sequência marcada como
  revisada (`POST .../notes/review`), concluindo o processamento.
- A extração continua síncrona: músicas longas podem demorar e ocupam uma thread do
  servidor. O fluxo assíncrono com fila fica para a comparação em tempo real.

Critérios verificados nesta etapa:

- [x] Importar MIDI e visualizar as notas esperadas.
- [x] Extrair melodia do áudio armazenado.
- [x] Reproduzir o áudio armazenado na interface.
- [x] Editar, remover e revisar notas antes do treino.

### Marco 2.4 — Piano roll da referência com reprodução sincronizada (concluído)

- `ReferencePianoRoll.tsx` desenha as notas esperadas em Canvas 2D com teclado lateral,
  linhas de oitava, marcas de tempo e cores por origem (`pianoRollModel.ts` concentra a
  geometria pura).
- O playhead segue `audio.currentTime` por `requestAnimationFrame`; a janela recentraliza
  quando a reprodução se aproxima da borda, sem tremer a cada frame.
- Zoom de 4 s a “Tudo”, controle deslizante de posição e clique no gráfico para posicionar o
  áudio. Redimensionamento por `ResizeObserver` e desenho em `devicePixelRatio`.

### Marco 2.5 — Comparação e pontuação da execução (concluído)

- `app/audio_engine/comparison.py` é puro: estima um deslocamento global, parea notas de
  forma monofônica, classifica `correct`, `sharp`, `flat`, `octave`, `wrong_note`, `missed`
  e `extra`, e calcula escores de afinação (60%), tempo (20%) e duração (20%).
- `POST /references/{id}/compare` recebe a execução (multipart, até 120 s), reutiliza o
  pYIN + segmentação e devolve notas alinhadas, avaliações, resumo, tolerâncias usadas e
  avisos. Nada é persistido.
- `ReferenceComparison.tsx` grava ou importa a voz, chama a comparação e mostra pontuação,
  contagens por veredito, avisos, tabela por nota e o mapa com referência ao fundo e
  execução colorida pelo veredito.
- O alinhamento é um **deslocamento global simples**, não DTW: mudanças de andamento do
  cantor ainda degradam o resultado (limitação documentada no documento 16).

Critérios verificados nesta etapa:

- [x] Piano roll da referência com playhead sincronizado ao áudio.
- [x] Comparação identifica acertos, desafinações e erros de oitava.
- [x] Erro de 12 semitons é classificado como oitava, não como desafinação genérica.
- [x] Relatório mostra acertos e erros no piano roll.
- [x] Pontuação determinística e documentada.
- [x] Testes cobrem comparação, pontuação e classificação de erros.

### Marco 2.6 — Trajetória vocal contínua no piano roll (concluído)

- A extração passou a persistir o contorno completo de F0 em
  `reference_pitch_trajectories`/`reference_pitch_samples` (migração 2), com tempo,
  frequência real, confiança e lacunas explícitas. Nada é arredondado para MIDI.
- `GET /references/{id}/pitch-trajectory` devolve o contorno separado do detalhe; a
  edição de notas não reescreve nem apaga a trajetória.
- `ReferencePianoRoll.tsx` desenha a trajetória contínua e os blocos das notas
  identificadas como camadas independentes. A terceira camada (notas de referência da
  comparação) reutiliza `PianoRollNote` e a mesma geometria, mas ainda não recebe dados
  neste marco. O eixo vertical usa Hz→MIDI contínuo; lacunas não são conectadas; baixa
  confiança fica tracejada/atenuada com legenda.
- O readout acompanha o playhead (`G4 · 392,0 Hz · +8 cents` + confiança) e mostra
  “Sem pitch detectado” em silêncio. `pianoRollModel.ts` concentra conversão, recorte,
  decimação e leitura, sem recalcular a geometria a cada frame.
- Detecção, `pitchTracker.ts`, correção de oitava e parâmetros de segmentação **não**
  foram alterados: a mudança é de representação.

Critérios verificados nesta etapa:

- [x] Trajetória persistida e recuperada após reinício, com migração não destrutiva.
- [x] Referências antigas continuam funcionando sem trajetória.
- [x] Exclusão em cascata remove trajetória e amostras sem órfãos.
- [x] Curva e blocos compartilham a mesma geometria e o mesmo eixo logarítmico.
- [x] Testes cobrem Hz→pitch, recorte, lacunas, baixa confiança, readout e redimensionamento.
- [x] Validação manual com “Creep (Vocals Only)” preserva a descida 400→380→396 Hz.

### Marco 2.7 — Piano roll comparativo com três camadas e zoom vertical (concluído)

- A comparação passou a devolver `user_pitch_trajectory`: os frames de F0 da execução já
  projetados na linha do tempo da referência, com lacunas explícitas (`frequency_hz: null`).
  O contrato anterior só devolvia as notas segmentadas; a mudança é de representação, sem
  alterar o detector, o pitch tracker, a correção de oitava, a segmentação ou os vereditos.
- O piano roll da comparação passou a mostrar **três camadas independentes**: notas
  esperadas em roxo (contorno tracejado quando faltantes), notas identificadas coloridas
  pelo veredito real e a trajetória contínua do usuário em ciano. A legenda distingue
  referência, identificadas, trajetória e baixa confiança.
- `comparisonFormat.ts` separa as camadas e mantém índices por ID para notas,
  avaliações e seleção. O frontend **não recalcula** vereditos nem pontuação; uma nota sem
  avaliação permanece sem veredito, em vez de virar `extra` por inferência.
- O roll ganhou zoom vertical (`Tudo`, 4, 3, 2 e 1 oitava), enquadramento robusto contra
  saltos isolados de oitava, navegação vertical por slider e botão **Enquadrar**. O foco do
  zoom usa a nota selecionada ou o pitch do playhead; a reprodução não reposiciona a janela
  vertical depois de um ajuste manual.
- Selecionar uma nota abre um painel compacto com referência, execução, desvio de afinação,
  erro de tempo, duração e contribuição. O readout mostra a execução (nota, Hz, cents e
  confiança) e, quando há correspondência, a nota de referência e o veredito; em silêncio
  mostra “Sem pitch detectado” sem reter o pitch anterior.
- A comparação usa o áudio da própria execução como fonte de playhead, mantendo o offset de
  alinhamento global. Play, seek, zoom horizontal, scroll e redimensionamento continuam
  funcionando; não há segunda fonte de tempo.

Critérios verificados nesta etapa:

- [x] Zoom vertical funcional com retorno ao enquadramento e navegação vertical.
- [x] Auto-fit robusto: outliers isolados não comprimem a faixa útil.
- [x] Três camadas visualmente distintas, sem comunicar estado apenas por cor.
- [x] Associação de notas e vereditos por IDs reais, sem duplicar o algoritmo de comparação.
- [x] Seleção de nota com painel compacto e readout de execução + referência.
- [x] Testes de geometria, zoom, outliers, camadas, associação, seleção e readout.
- [x] Validação manual com “Creep (Vocals Only)” nos dois Runs, preservando a inflexão
      400→380,66→396 Hz e mostrando as três camadas.

### Marco 2.8 — Canto junto com a referência em tempo real (concluído)

- A Biblioteca passou a reproduzir a referência e capturar o microfone no mesmo
  `AudioContext`, reutilizando o detector YIN, o `pitchTracker` e o Worker do Marco 1 sem
  alterar thresholds, correção de oitava, filtros ou segmentação. Playhead, voz, grade,
  zoom e navegação usam a mesma linha do tempo e o mesmo sistema de coordenadas.
- O botão **Cantar junto** ativa o microfone; **Reproduzir** inicia a referência. A voz
  aparece como trajetória contínua verde-água/ciano sobre o piano roll existente, com pitch
  e oitava absolutos. Silêncio, pausas e trechos separados interrompem o traço; o frontend
  não liga passagens distintas.
- O readout mostra nota, Hz, oitava, cents em relação à nota mais próxima, confiança e
  estado de silêncio. Pausar interrompe o envio de amostras; retomar, buscar ou repetir abre
  uma nova passagem. **Limpar sua voz** descarta a captura.
- A trajetória existe apenas em memória: áudio, gravações, histórico e pontuação não são
  persistidos neste marco (o Marco 2.10 adiciona o salvamento voluntário da execução). Trocar
  de referência desmonta a sessão e libera microfone, contexto e buffers. A atualização é
  incremental e o desenho decima por coluna de pixel preservando os extremos.
- O alinhamento desconta a latência de saída e a latência de entrada reportada, com
  compensação manual em **Ajustes do microfone**. A precisão depende do navegador e do
  dispositivo.

Critérios verificados nesta etapa:

- [x] Referência e microfone compartilham grade, escala vertical, playhead, zoom e navegação.
- [x] Voz contínua com altura absoluta; silêncio e passagens separadas não são ligados.
- [x] Pausa/retomada, seek, repetição e encerramento mantêm os timestamps sem deslocar o traço.
- [x] Readout com nota, Hz, oitava, cents, confiança e silêncio, sem pontuação.
- [x] Captura temporária, sem persistir áudio, histórico ou pontuação.
- [x] Testes cobrem incrementalidade, Hz→Y, timestamps, silêncio, baixa confiança,
      descontinuidades, pausa/retomada, seek, troca de referência, encerramento, descarte
      e decimação.
- [ ] Validação manual com “Creep (Vocals Only)”, fones e microfone real, incluindo oitava
      diferente, vibrato e pausas — procedimento em
      [16-biblioteca-de-referencias.md](16-biblioteca-de-referencias.md).

### Marco 2.9 — Revisão da execução cantada (implementado; validação manual pendente)

- A execução cantada pode ser **finalizada** sem sair do editor: o microfone é desconectado,
  a reprodução é interrompida, a posição é preservada e as amostras continuam em memória
  enquanto a referência estiver aberta. A interface distingue preparação da captura, captura,
  pausa, execução finalizada e revisão.
- Depois de finalizar, é possível navegar, reproduzir a referência e selecionar trechos sem
  capturar. **Nova execução** descarta a anterior antes de abrir o microfone; **Descartar
  execução** limpa a captura; trocar de referência desmonta a sessão como no Marco 2.8.
- A trajetória da execução e a referência têm **camadas independentes** de exibição. Grade,
  eixos, playhead, zoom horizontal/vertical e navegação continuam compartilhados; ocultar
  uma camada não altera os dados nem as métricas.
- Arrastar sobre a grade seleciona um trecho. O painel mostra nota predominante, oitava, Hz
  mediano, cents em relação à nota mais próxima, Hz mínimo/máximo, estabilidade (desvio-padrão
  em cents), duração analisável, proporção de pitch válido e lacunas classificadas como
  captura indisponível, baixa confiança ou ausência de pitch. Regiões sem dados suficientes
  são explícitas e não recebem valores estimados.
- Quando existe contorno de referência nos mesmos instantes, o painel mostra nota e frequência
  de referência, frequência capturada, diferença bruta em cents e diferença de oitava. Cents
  em relação à nota mais próxima e cents em relação à referência são rótulos distintos; não
  há correção automática de oitava. Amostras só são emparelhadas dentro da tolerância
  temporal, respeitando pausas, lacunas, buscas e passagens.
- A análise usa o recorte bruto da captura (`take.region`) e não reconstrói a trajetória
  inteira a cada seleção ou playhead. A decimação continua restrita ao desenho. Não há
  alinhamento elástico/DTW: desalinhamentos permanecem visíveis e limitam a comparação.
- Não há nota final, porcentagem de acerto, ranking, medalha, aprovado/reprovado nem
  classificação automática de qualidade vocal. No Marco 2.9, áudio, execução e histórico
  continuam sem persistência; o Marco 2.10 adiciona apenas o salvamento explícito dos dados
  de análise.

Critérios verificados nesta etapa:

- [x] Finalização explícita, liberação do microfone, preservação em memória e navegação.
- [x] Descarte, nova execução isolada e descarte ao trocar de referência.
- [x] Camadas independentes de referência e execução com eixos, playhead, zoom e navegação
      compartilhados.
- [x] Seleção de trechos com métricas objetivas, lacunas e indicação de dados insuficientes.
- [x] Comparação temporal correspondente, Hz→cents, diferença de oitava e distinção entre as
      duas referências de cents.
- [x] Nenhuma pontuação, classificação automática ou persistência; decimação apenas visual.
- [x] Testes de ciclo de vida, isolamento, correspondência temporal, oitava, lacunas,
      passagens por seek, estabilidade e ausência de pontuação/persistência.
- [ ] Validação manual com “Creep (Vocals Only)”, microfone e fones nos 10 cenários
      descritos em [16-biblioteca-de-referencias.md](16-biblioteca-de-referencias.md#12-verificação-manual-do-marco-29).
      Não executada neste ambiente físico; o marco não é declarado concluído sem ela.

### Marco 2.10 — Histórico de execuções vocais (implementado; validação manual pendente)

- O histórico é **voluntário**: depois de finalizar uma captura, **Salvar execução** grava a
  trajetória, as passagens, as lacunas e a confiança no mesmo SQLite da Biblioteca. O áudio do
  microfone nunca é enviado nem armazenado; não há salvamento automático.
- A migration 3 cria `vocal_takes`, `vocal_take_passes` e `vocal_take_events` com FK para a
  referência, cascata, índices por referência/data e `UNIQUE(reference_id, client_token)`.
  Bancos existentes são atualizados sem recriar nem apagar referências. A gravação de uma
  execução inteira acontece em uma transação.
- O contrato preserva `raw_hz` e `smoothed_hz`, `confidence`, `voiced`, `state` e os limites de
  passagem/lacuna. Timestamps usam a linha do tempo da referência; o nome vazio recebe
  `Execução AAAA-MM-DD HH:MM UTC` no servidor. Estruturas inválidas retornam `400 invalid_take`
  de forma explícita, e não são decimadas nem truncadas.
- `GET /references/{id}/takes` devolve só resumos e ordena por data; passagens e amostras são
  buscadas em `GET /references/{id}/takes/{take_id}` apenas ao abrir ou comparar. Excluir uma
  execução remove só ela; excluir a referência remove o histórico por cascata.
- O painel discreto no editor lista nome, data/hora, duração e resumo, com estados de
  carregando/vazio/falha e ações de abrir, excluir e comparar. **Abrir** reconstrói a captura no
  mesmo piano roll, em revisão e sem microfone, preservando seleção, zoom, navegação, playhead
  e comparação temporal. Uma nova captura não sobrescreve o que está salvo.
- **Comparar** duas execuções desenha as duas trajetórias na mesma grade da referência, com
  cores distintas, visibilidade independente, frequências/oitavas reais e lacunas sem conexão.
  As métricas são calculadas por execução só na região temporal comum, com aviso quando a
  correspondência não é confiável. Não há ranking, melhor execução, nota final, porcentagem de
  acerto, veredito, classificação de qualidade nem DTW/alinhamento elástico.
- A decimação continua restrita ao desenho; o detalhe persistido mantém a resolução original.
  Limites documentados: 64 passagens, 200 mil eventos e timestamps de até 3.600 s.

Critérios verificados nesta etapa:

- [x] Salvar, listar, abrir, excluir e comparar execuções sem criar outra página ou piano roll.
- [x] Migration compatível, transacional, com FK, cascata e índices por referência/data.
- [x] Validação explícita de referência, estrutura, timestamps, frequências e passagens.
- [x] Listagem só com resumos; detalhe completo buscado sob demanda; nenhuma duplicação por
      reenvio idempotente.
- [x] Histórico discreto com nome opcional, estados de carregamento/salvamento/abertura/exclusão
      e exclusão individual.
- [x] Abertura em revisão sem microfone, com trajetória, passagens, lacunas e confiança
      restauradas no mesmo piano roll.
- [x] Comparação de duas execuções com eixos/referência comuns, cores distintas, visibilidade
      independente, lacunas sem conexão e métricas por região.
- [x] Nenhum ranking, nota final, porcentagem de acerto, veredito, qualidade ou DTW.
- [x] Testes backend e frontend do ciclo completo, integridade, limites, reconstrução,
      comparação e ausência de persistência automática.
- [ ] Validação manual com “Creep (Vocals Only)”, microfone e fones nos 13 passos de
      [16-biblioteca-de-referencias.md](16-biblioteca-de-referencias.md#13-verificação-manual-do-marco-210).
      Não executada neste ambiente físico; o marco não é declarado concluído sem ela.

### Marco 2.11 — Avaliação musical explicável da execução (implementado; validação manual pendente)

- A estratégia está documentada em
  [16-biblioteca-de-referencias.md](16-biblioteca-de-referencias.md#14-avaliação-musical-do-marco-211)
  e foi a base do módulo. Ela parte dos dados já existentes — notas e trajetória da referência,
  execução persistida, passagens, lacunas e confiança — sem duplicar a segmentação do backend nem
  alterar o detector de pitch. Não há DTW, alinhamento elástico, correção de oitava ou
  dependência nova.
- `executionAnalysis.ts` foi refatorado para expor `collectExecutionData`, a mesma leitura
  determinística usada pela revisão de região e pela avaliação por nota: amostras válidas,
  intervalos de captura/silêncio/baixa confiança e recorte estrito da janela. Nenhum cálculo é
  refeito a cada playhead; a avaliação roda sob demanda, quando há seleção, e não é persistida.
- `musicalEvaluation.ts` é um módulo puro que casa cada nota de referência com o pitch capturado
  dentro do próprio intervalo da nota. A correspondência considera tempo, frequência esperada,
  duração, cobertura, confiança, sobreposição de notas e descontinuidades; notas próximas no
  tempo **não** são assumidas como a mesma nota musical.
- **Afinação**: cents por `1200 × log2(frequência capturada / frequência esperada)`, com
  frequência mediana capturada, distribuição p10–p90, tendência acima/abaixo e diferença de
  oitava só quando consistente. A frequência capturada nunca é corrigida ou deslocada; erro de
  cents dentro da oitava e diferença de uma ou mais oitavas são estados distintos.
- **Ritmo**: início antecipado/atrasado e duração menor/maior em ms, com conversão para batidas
  apenas quando o BPM da referência está disponível. A compensação de latência do Marco 2.8
  continua aplicada na captura; a avaliação não reajusta o alinhamento. Notas sustentadas e
  interrompidas são descritas separadamente.
- **Estabilidade**: desvio-padrão em cents, desvio mediano, dispersão p10–p90, vibrato (taxa e
  extensão), mudanças bruscas e proporção de baixa confiança. Vibrato natural não vira erro
  automaticamente; oscilação extrema ou relação de oitava inconsistente gera estado **ambíguo**.
- **Omitidas, adicionais e não avaliáveis**: uma nota só é **sem pitch capturado** quando a
  lacuna de silêncio cobre a maior parte do intervalo. Silêncio, baixa confiança, lacuna de
  captura, referência sobreposta e cobertura parcial geram **não avaliável** com justificativa;
  nunca são convertidos automaticamente em erro do usuário. Notas adicionais exigem pitch
  sustentado entre notas de referência, com duração e amostras mínimas.
- **Evolução**: a comparação de duas execuções do histórico reutiliza as mesmas métricas e só
  calcula diferenças quando as duas foram avaliadas na mesma região temporal. A tentativa mais
  recente não é assumida como melhor; regiões diferentes não são comparadas como se fossem o
  mesmo trecho.
- **Visualização**: uma camada discreta de diagnóstico no piano roll existente marca cada nota
  com um traço curto na cor do estado, exibível/ocultável ao lado de **Referência** e
  **Execução**. Notas, curva âmbar da referência, trajetória ciano/verde-água, eixos, zoom,
  playhead, navegação e seleção permanecem intactos. Ao selecionar uma nota/região, o painel de
  revisão mostra correspondência, afinação, início/duração, estabilidade, confiança e a
  justificativa de cada estado.
- O resultado é independente da interface e não contém nota final, ranking, medalha,
  classificação de usuários ou porcentagem sem base explicada. A única porcentagem exibida é a
  cobertura de notas com correspondência confiável, sempre acompanhada das contagens.

Critérios verificados nesta etapa:

- [x] Estratégia, correspondência, métricas e limitações documentadas antes da implementação.
- [x] Coleta determinística compartilhada, sem recálculo por playhead nem persistência nova.
- [x] Correspondência por nota com tempo, frequência, duração, cobertura, confiança, passagens,
      lacunas, sobreposição e descontinuidades; sem DTW.
- [x] Afinação em cents, frequências esperada/capturada, distribuição, tendência e oitava sem
      correção automática.
- [x] Ritmo em ms e, quando há BPM, em batidas; duração, sustentação e interrupção.
- [x] Estabilidade com dispersão, vibrato, mudanças bruscas e baixa confiança; vibrato não é
      erro por padrão.
- [x] Omitidas, adicionais, ambíguas e não avaliáveis só com dados suficientes e justificativa.
- [x] Camada de diagnóstico exibível/ocultável no piano roll existente, sem redesenhar a
      Biblioteca nem alterar as camadas anteriores.
- [x] Painel por nota/região com correspondência, afinação, início/duração, estabilidade,
      confiança e justificativa.
- [x] Evolução entre execuções do histórico sem eleger a mais recente nem comparar regiões
      diferentes.
- [x] Testes de afinação, ritmo, estabilidade, correspondência, evolução, determinismo e
      ausência de diagnósticos definitivos.
- [ ] Validação manual com “Creep (Vocals Only)”, microfone e fones nos 13 cenários de
      [16-biblioteca-de-referencias.md](16-biblioteca-de-referencias.md#14-avaliação-musical-do-marco-211).
      Não executada neste ambiente físico; o marco não é declarado concluído sem ela.

### Marco 2.12 — Treinamento vocal orientado pelos diagnósticos (implementado; validação manual pendente)

- A estratégia, o ciclo de vida, a associação ao trecho, o feedback, a evolução, as limitações e o
  roteiro manual dos 13 cenários estão em
  [16-biblioteca-de-referencias.md](16-biblioteca-de-referencias.md#15-treinamento-vocal-orientado-pelos-diagnósticos-do-marco-212).
- `practiceModel.ts` concentra a seleção e a configuração do trecho: nota, várias notas
  consecutivas (`Shift+clique`/`Shift+setas`), seleção existente na grade, diagnóstico e ajuste
  manual de limites (mínimo de 0,12 s), sem duplicar a seleção temporal do editor.
- A prática estende `songSession.ts` e reutiliza o transporte, o relógio audível, a compensação de
  latência e a captura dos marcos anteriores. `startPractice(excerpt)` limita a reprodução ao
  trecho; pausa/retomada preservam a prática; `endPractice` encerra, limpa o trecho ativo e libera
  o microfone sem descartar a execução. Parar/seek/troca de referência encerram a prática e
  descartar/nova execução limpam os trechos praticados.
- **Repetição**: manual (“Reiniciar trecho”) e automática (`loopStart`/`loopEnd` no mesmo
  `AudioBufferSourceNode`). `alignCapturePasses`/`take.breakPass()` mantêm cada volta como
  passagem separada, sem ligar fim ao início nem misturar timestamps.
- **Feedback contextual**: painel discreto na coluna do editor reaproveita
  `evaluateExecutionRegion` (Marco 2.11), mostra cobertura e métricas resumidas, até três pontos a
  observar e não emite diagnóstico definitivo com dados insuficientes. Vibrato não é penalizado e
  oitavas não são corrigidas. Nada é recalculado a cada playhead.
- **Velocidade omitida**: `playbackRate` desloca frequências ao resamplear o áudio e tornaria a
  avaliação de afinação inconsistente; a reprodução permanece em 1,0× e a limitação está
  documentada.
- **Persistência**: migration 4 adiciona `practice_start_seconds`/`practice_end_seconds` a
  `vocal_takes` (compatível com takes antigos; `SCHEMA_VERSION` dos eventos inalterado). A
  tentativa só é associada a um trecho quando todos os trechos praticados são equivalentes; trechos
  misturados ou captura fora do trecho ficam sem associação. Salvar continua manual e idempotente.
- **Evolução por trecho**: `practiceEvolution.ts` considera apenas tentativas salvas com trecho
  equivalente, avalia cada uma na região do trecho e exibe faixas descritivas e contagens. Cobertura
  insuficiente é sinalizada e excluída do agregado; não há ranking, medalha, pontuação, percentual
  único ou suposição de que a tentativa mais recente é melhor.
- Editor, piano roll, notas/curva âmbar, trajetória ciano/verde-água, diagnósticos do Marco 2.11,
  histórico do Marco 2.10, zoom, playhead, navegação, seleção e identidade visual foram preservados,
  sem nova página, painel duplicado ou transporte paralelo.

Critérios verificados nesta etapa:

- [x] Seleção por nota, notas consecutivas, região manual, seleção existente e diagnóstico, com
      limites ajustáveis e ação discreta de prática.
- [x] Prática integrada ao editor/transporte atuais, com reprodução limitada, pausa/retomada,
      encerramento, microfone opcional e repetição manual/automática.
- [x] Repetição automática recria a passagem sem conectar o fim ao início nem contaminar
      tentativas.
- [x] Configuração do trecho, estado da sessão, reprodução, captura, passagens, diagnósticos e
      histórico/evolução separados; detector e avaliação reutilizados sem recálculo por playhead.
- [x] Velocidade omitida por inviabilidade técnica de preservar as frequências avaliadas,
      documentada como limitação.
- [x] Persistência do trecho via migration 4 compatível, associação apenas para trecho único
      equivalente, sem sobrescrita nem salvamento automático.
- [x] Feedback contextual priorizado, sem diagnóstico definitivo com dados insuficientes, sem
      penalizar vibrato e sem corrigir oitava.
- [x] Evolução apenas em trechos equivalentes, com distribuição, desvio, início, duração,
      estabilidade, oitavas, omitidas/adicionais e cobertura; cobertura insuficiente explícita e
      sem ranking/pontuação.
- [x] Encerramento, pausa, troca de referência e liberação de recursos tratados.
- [x] Testes de seleção, reprodução, captura, associação, feedback, evolução e histórico; suíte
      completa backend/frontend, lint, typecheck, formatação e build aprovados.
- [ ] Validação manual com “Creep (Vocals Only)”, microfone e fones nos 13 cenários de
      [16-biblioteca-de-referencias.md](16-biblioteca-de-referencias.md#15-treinamento-vocal-orientado-pelos-diagnósticos-do-marco-212).
      Não executada neste ambiente físico; o marco não é declarado concluído sem ela.

### Marco 2.13 — Refinamento da experiência de prática (implementado; validação manual pendente)

- A estratégia, a navegação, os atalhos, os estados, o feedback ao vivo, a transição para
  revisão/salvamento e o roteiro manual estão em
  [16-biblioteca-de-referencias.md](16-biblioteca-de-referencias.md#16-refinamento-da-prática-vocal-do-marco-213).
- `practiceNavigation.ts` deriva ocorrências cronológicas dos estados já produzidos por
  `evaluateExecutionRegion`: afinação, oitava, ritmo, duração, estabilidade, baixa confiança,
  cobertura e nota adicional. Notas correspondentes apenas acima/abaixo do centro e vibrato não
  viram ocorrência; não há novo motor nem ranking.
- A navegação `[`/`]`/botões posiciona e destaca a região no piano roll, move o viewport, seleciona
  a nota e permite iniciar a prática exatamente no intervalo da ocorrência. Seleção manual, arraste,
  limpeza ou revisão inteira descartam a ocorrência diagnóstica ativa; a associação ao trecho é
  preservada no salvamento.
- `practiceShortcuts.ts` concentra `P` (iniciar/reiniciar), `Espaço` (pausar/retomar), `R`
  (reiniciar), `E` (encerrar), `[`/`]` (ocorrências) e `A` (repetição), exibidos como `<kbd>` junto
  aos controles. Atalhos são ignorados em campos editáveis, com `Ctrl`/`Alt`/`Meta`, em repetição e
  quando `Espaço` acionaria um controle nativo.
- `practiceStatus.ts`/`PracticeStatusBar.tsx` mostram visualização, prática configurada,
  reprodução, captura, pausa, passagem concluída, revisão, diagnóstico disponível ou dados
  insuficientes, mantendo paleta e trajetória ciano/turquesa.
- O feedback ao vivo usa uma versão amostrada da captura (~700 ms) durante a reprodução e a versão
  exata ao pausar/encerrar; a navegação não recalcula ocorrências durante a reprodução. A avaliação,
  a captura, a reprodução e a apresentação continuam separadas, sem recalcular a cada playhead.
- A transição encerra a prática mantendo a execução e o trecho em memória para revisão e salvamento
  explícito; descartar, nova execução ou limpar captura removem também a associação e o estado de
  revisão. Execuções antigas e trechos misturados permanecem compatíveis; nenhuma persistência foi
  alterada neste marco.

Critérios verificados nesta etapa:

- [x] Ocorrências derivadas da avaliação do Marco 2.11, priorizadas pelo trecho, sem transformar
      toda diferença de afinação em erro e sem penalizar vibrato.
- [x] Navegação circular com posicionamento/destaque no piano roll e prática a partir da ocorrência.
- [x] Atalhos sem conflito com campos editáveis, controles nativos e modificadores; mesmas funções
      dos controles visuais e dicas `<kbd>`.
- [x] Estados visuais distintos para visualização, configuração, reprodução, captura, pausa,
      passagem, revisão e suficiência do diagnóstico.
- [x] Feedback ao vivo amostrado, dados insuficientes explícitos e ausência de pontuação/ranking.
- [x] Transição clara para revisão, salvamento explícito, descarte, troca de referência e limpeza de
      recursos, preservando a associação ao trecho.
- [x] Compatibilidade com execuções antigas e persistência inalterada.
- [x] Testes de navegação, posicionamento, atalhos, estados, feedback, ciclo de vida, descarte,
      troca de referência e compatibilidade; suíte completa backend/frontend, lint, typecheck,
      formatação e build aprovados.
- [ ] Validação manual com “Creep (Vocals Only)”, microfone e fones nos 13 cenários de
      [16-biblioteca-de-referencias.md](16-biblioteca-de-referencias.md#169-verificação-manual-do-marco-213).
      Não executada neste ambiente físico; o marco não é declarado concluído sem ela.

### Marco 2.14 — Auditoria técnica e funcional integrada (implementado; validação manual pendente)

- A auditoria de integridade, sincronização, ciclo de vida de recursos, desempenho, erros/estados,
  API/backend e segurança está em
  [17-auditoria-integrada.md](17-auditoria-integrada.md).
- Correções de robustez aplicadas sem ampliar o produto: migrações atômicas e serializadas
  (`BEGIN IMMEDIATE`, rollback total, retry de WAL concorrente); notas+metadados+trajetória em uma
  única transação; salvamento idempotente de execução sob bloqueio de escrita; validação estrita de
  eventos/lacunas/ordem na captura em memória e no backend; `loadTake` que valida antes de interromper
  reprodução/microfone; falha explícita em `onEvents`; guardas de respostas atrasadas e limpeza na
  troca de referência no histórico; `release`/`stop` idempotentes na captura de microfone;
  `analysis_hz` usando o frame suavizado.
- Testes integrados e de regressão adicionados em `backend/tests/test_auditoria_integrada.py`,
  `backend/tests/test_vocal_takes.py` e `frontend/tests/auditoriaIntegrada.test.mjs`, cobrindo os
  20 cenários auditados, migrações legadas (v1/v2 → v4), concorrência, rollback, trajetória longa e
  erros sem vazamento de caminhos locais.
- Desempenho medido sem alterar o algoritmo de pitch: 10 s sintéticos ~11,4 s de análise; 180 s
  ~93,6 s; Creep local (242,04 s, 42,7 MB) ~129,3 s de análise, 0,475 s de carga e persistência/
  leitura da trajetória+notas abaixo de 0,25 s. O gargalo de F0 permanece documentado e não foi
  sacrificado por otimização.

Critérios verificados nesta etapa:

- [x] Fluxo completo auditado da importação à exclusão em cascata, incluindo prática, salvamento
      explícito, histórico, comparação e troca de referência.
- [x] Integridade de notas/trajetórias, timestamps, lacunas, IDs, metadados e migrações preservada
      sem decimação, arredondamento, correção de oitava ou alteração do pitch.
- [x] Transações, rollback, concorrência, idempotência, cascata e compatibilidade com bancos legados
      cobertos por testes.
- [x] Ciclo de vida de microfone, contexto, captura, listeners, timers e sessões revisado e
      corrigido nos caminhos de erro, descarte, troca de referência e desmontagem.
- [x] Estados e erros explícitos, sem prender carregamentos, sem resultados inventados e sem expor
      caminhos locais/stack traces.
- [x] Segurança de upload/conteúdo/caminhos e consistência SQLite/arquivos verificadas.
- [x] Testes completos, lint, typecheck, formatação e build aprovados; WAV local fora do Git e
      alterações fora do escopo preservadas.
- [ ] Validação manual física dos Marcos 2.9–2.14 com referência curta, longa/Creep, microfone e
      fones, conforme roteiro em
      [17-auditoria-integrada.md](17-auditoria-integrada.md#176-roteiro-manual-pendente-físico).
      Não executada neste ambiente; o marco não substitui a validação física.

### Marco 2.15 — Otimização da extração de pitch (implementado)

- Relatório completo em [18-otimizacao-extracao-pitch.md](18-otimizacao-extracao-pitch.md).
- `backend/app/audio_engine/pyin.py` substitui apenas os laços quentes do pYIN (observações e
  Viterbi em banda) por operações vetorizadas numericamente equivalentes, com plano de
  transição/limiares em cache somente leitura e ponteiros de backtracking compactos.
  `backend/app/audio_engine/pitch.py` passa a usar essa implementação mantendo o nome/versão
  `librosa.pyin`, parâmetros, validações e contratos.
- Equivalência bit a bit com `librosa.pyin` validada em 103 cenários (65 Hz–1046,5 Hz,
  silêncio, ruído, baixa confiança, vibrato, transições, lacunas, resoluções, taxas de
  amostragem, `center` e `fill_na` variados) e no WAV local do Creep (20.849 frames, 241 notas),
  sem trocar o detector, reduzir precisão ou corrigir oitavas.
- Interrupções (`BaseException`) durante a extração restauram o estado anterior da referência e
  liberam o lock sem perder notas/trajetória; análises simultâneas do motor são isoladas. O
  lock global de extração foi mantido para preservar o contrato `409 reference_extraction_busy`
  e evitar multiplicação do pico de memória.
- Benchmark reproduzível em `backend/evaluation/extraction_benchmark.py` (WAVs sintéticos de
  10/60/180 s e Creep local, baseline × produção, tempos totais/por etapa, diferenças
  analíticas, SQLite e pico de memória). Medições: 10 s 5,144 → 0,702 s (7,33×); 60 s
  30,948 → 4,217 s (7,34×); 180 s 94,784 → 13,332 s (7,11×); Creep 131,370 → 19,949 s (6,59×),
  com diferença analítica zero e pico de memória do processo praticamente inalterado (dominado
  pelo YIN/autocorrelação comum).
- Regressões novas em `backend/tests/test_pitch_optimization.py`; testes existentes, lint,
  formatação, typecheck e build preservados.

Critérios verificados nesta etapa:

- [x] Tempo total/por etapa e memória medidos antes/depois no mesmo ambiente, com repetições e
      medianas.
- [x] Resultados analíticos bit a bit equivalentes ao baseline, sem trocar pYIN nem reduzir
      precisão.
- [x] Isolamento em análises simultâneas, caches imutáveis, lock e liberação/restauração em
      falha ou interrupção cobertos por testes.
- [x] Persistência SQLite, contratos HTTP, experiência visual da Biblioteca, lógica de prática e
      dependências inalterados.
- [x] Suíte completa, lint, formatação, typecheck e build aprovados; WAV do Creep fora do Git e
      inalterado.
- [ ] Validação manual física dos Marcos 2.9–2.15 permanece pendente por ausência de microfone
      e fones confiáveis.

### Marco 2.16 — Otimização de memória do pYIN (implementado; validação manual pendente)

- Relatório completo em [19-otimizacao-memoria-yin.md](19-otimizacao-memoria-yin.md).
- Diagnóstico por estágio (`tracemalloc` + working set) mostrou que YIN/autocorrelação dominava o
  pico e crescia com a duração: 70,64 MB em 10 s, 423,49 MB em 60 s, 1.270,46 MB em 180 s e
  1.708,45 MB no Creep no baseline (`librosa.pyin`), ordem que a produção 2.15 ainda mantinha.
- `backend/app/audio_engine/pyin.py` passou a processar YIN, interpolação e observações em blocos
  de 256 frames e a consumir o Viterbi em streaming pelo mesmo bloco (`_ViterbiBlockDecoder`),
  preservando ordem dos frames, `center`, `fill_na`, desempates e o contrato de `_viterbi_states`.
  A soma de `voiced_prob` usa ordem sequencial (`np.add.accumulate`) para equivalência bit a bit em
  qualquer tamanho de bloco; os arrays temporários são liberados a cada iteração. O plano de
  transição/limiares continua em cache imutável; nenhum buffer mutável é compartilhado.
- Lock global de extração, contrato `409 reference_extraction_busy`, restauração de estado em
  falha/interrupção, schema SQLite, contratos HTTP, experiência visual, prática, detector em tempo
  real, dependências e WAV local do Creep não foram alterados.
- Equivalência bit a bit revalidada em 103 cenários sintéticos/paramétricos e no Creep completo
  (20.849 frames, 241 notas), além de testes de blocos variados, fronteiras, baixa confiança,
  estruturas derivadas, empates, interrupção e concorrência isolada.
- Benchmark reproduzível em `backend/evaluation/extraction_benchmark.py` e perfil por estágio em
  `backend/evaluation/memory_profile.py`: 2.16 manteve diferença analítica zero e reduziu tempo e
  pico de memória do processo — 10 s: 0,702 → 0,626 s e 266,6 → 220,0 MB; 60 s: 4,217 → 3,822 s e
  640,0 → 252,0 MB; 180 s: 13,332 → 11,587 s e 1.534,6 → 322,7 MB; Creep: 19,949 → 17,280 s e
  2.113,9 → 660,7 MB (no Creep o pico de análise amostrado foi ~481,1 MB e o pico pós-análise de
  660,7 MB coincide com o pico de carga/downmix anterior à análise).
- Regressões novas em `backend/tests/test_pitch_block_optimization.py` e ajuste do teste de
  interrupção do Viterbi em `backend/tests/test_pitch_optimization.py`.

Critérios verificados nesta etapa:

- [x] Diagnóstico de memória por estágio e crescimento com a duração documentados antes/depois.
- [x] Blocos, fronteiras, `center`/`fill_na`, resoluções, taxas, empates e baixa confiança
      validados bit a bit contra `librosa.pyin`, sem tolerâncias arbitrárias.
- [x] Viterbi em streaming equivalente, `inplace`/`_viterbi_states` preservados e resultados
      derivados (`analyze_pitch`, notas, MIDI, limites) iguais.
- [x] Lock global, isolamento, liberação de buffers/estado e interrupção cobertos por testes.
- [x] Benchmarks reproduzíveis com medianas, tempos totais/por estágio, memória, frames, carga e
      SQLite; documentação e roadmap atualizados.
- [x] Suíte completa, lint, formatação, typecheck e build aprovados; WAV do Creep fora do Git e
      inalterado.
- [ ] Validação manual física dos Marcos 2.9–2.16 permanece pendente por ausência de microfone e
      fones confiáveis.

### Marco 2.17 — Processamento e importação na Biblioteca (implementado; validação manual pendente)

- Relatório completo em [20-processamento-biblioteca.md](20-processamento-biblioteca.md).
- Fluxo de importação/análise auditado de ponta a ponta (seleção, upload, validação,
  decodificação, preparação, pYIN/observações/Viterbi, segmentação, persistência, UI e editor).
- Estados explícitos e coerentes: `pending` ocioso persistido, `uploading` apenas no frontend,
  `processing`, `cancelling`, `cancelled`, `completed`, `failed` e `needs_review`; `queued` não é
  emitido por não existir fila real. Tabela de transições em
  `backend/app/reference/processing.py`, com repetição idempotente e bloqueio de fabricação de
  estados de análise via `PUT /status`.
- Progresso real por etapas (`decoding`, `preparing`, `yin`, `observations`, `viterbi`,
  `segmenting`, `persisting`, `finalizing`) com quadros, tempo decorrido, throttling de 0,1 s e
  sem percentuais inventados; exposto em `GET /references/{id}/status`.
- Cancelamento explícito e idempotente em `POST /references/{id}/cancel`, cooperativo entre
  blocos do pYIN e no encerramento, sem encerramento forçado de threads, sem gravação parcial,
  restrito à referência solicitada e protegido contra mutações concorrentes na mesma referência
  (`409 reference_extraction_busy`). Lock global mantido.
- Recuperação lazy pós-reinício a partir do estado persistido (`CANCELLING` órfão → `CANCELLED`;
  `PROCESSING` com notas → `COMPLETED`/`NEEDS_REVIEW`; sem notas → `FAILED`), rollback atômico e
  tratamento de falhas em todas as etapas e no SQLite.
- Frontend com módulo puro de fases/progresso/respostas fora de ordem, polling de 1 s com descarte
  de respostas antigas, `AbortController` ao trocar de referência/desmontar, cancelamento de
  upload, botão de cancelar com estado e tempo, e comunicação discreta preservando a identidade
  visual.
- Testes novos em `backend/tests/test_reference_processing.py` (66 testes) e
  `frontend/tests/processingState.test.mjs`, `referenceApi.test.mjs` e `referenceFormat.test.mjs`.
- Benchmarks do Marco 2.16 reexecutados nos cenários de 10/60/180 s e Creep, com equivalência
  analítica bit a bit e sem regressão material (10 s 0,645 s/220,4 MB; 60 s 3,878 s/251,5 MB;
  180 s 12,034 s/322,7 MB; Creep 17,631 s/661,2 MB, ~480,4 MB na análise).

Critérios verificados nesta etapa:

- [x] Fluxo completo mapeado antes das alterações e estados coerentes entre backend e frontend.
- [x] Progresso real por etapa, sem percentuais inventados e com atualizações controladas.
- [x] Cancelamento seguro, idempotente, isolado por referência e sem gravação parcial, incluindo
      cancelamento por etapa e próximo da conclusão.
- [x] Recuperação pós-reinício e consistência sob falhas de decodificação, análise, segmentação e
      SQLite, com respostas repetidas/atrasadas tratadas.
- [x] Interface responsiva com descarte de respostas antigas, limpeza ao desmontar/trocar de
      referência e preservação visual.
- [x] Testes determinísticos de transições, progresso, cancelamento, falhas, recuperação,
      duplicidade, isolamento, HTTP e UI; equivalência bit a bit dos benchmarks do Marco 2.16
      revalidada.
- [x] Backend e frontend completos, lint, formatação, typecheck e build aprovados; WAV do Creep
      fora do Git e inalterado.
- [ ] Validação manual física dos Marcos 2.9–2.17 permanece pendente por ausência de microfone e
      fones confiáveis.

### Tarefas técnicas

| ID | Tarefa | Depende de |
| --- | --- | --- |
| T2.1 | Modelar `Song`, `VocalTrack` e metadados de referência. | Marco 1 |
| T2.2 | Definir formato de referência pré-analisada (JSON + áudio). | T2.1 |
| T2.3 | Implementar catálogo e seleção de música/tonalidade. | T2.1 |
| T2.4 | Implementar reprodução sincronizada com captura. | T2.2 |
| T2.5 | Implementar alinhamento temporal entre execução e referência. | T2.4 |
| T2.6 | Implementar comparação de pitch com tolerância em cents. | T2.5 |
| T2.7 | Implementar classificação de erro de oitava. | T2.6 |
| T2.8 | Implementar comparação de duração e timing. | T2.5 |
| T2.9 | Implementar algoritmo de pontuação reproduzível. | T2.6–T2.8 |
| T2.10 | Implementar relatório visual no piano roll. | T2.9 |
| T2.11 | Avaliar Demucs para separação de vocais. | T2.2 |
| T2.12 | Integrar separação automática, se aprovada. | T2.11 |

**Estado:** T2.1–T2.4 e T2.6–T2.10 concluídas nos Marcos 2.1–2.5; o Marco 2.6 adicionou a
trajetória vocal contínua, o Marco 2.7 estendeu a comparação, o Marco 2.8 entregou a
reprodução sincronizada com a captura ao vivo (T2.4) na Biblioteca e os Marcos 2.9, 2.10 e 2.11
entregaram a revisão da execução, o histórico voluntário e a avaliação musical explicável no
mesmo editor. O Marco 2.12 adicionou a prática por trecho com feedback e evolução, e o Marco 2.13
refinou navegação de ocorrências, atalhos, estados e transição para revisão/salvamento. O Marco
2.14 auditou e corrigiu integridade, sincronização, recursos, desempenho, erros e segurança sem
ampliar o produto nem alterar o pitch. O Marco 2.15 otimizou exatamente os laços quentes do
pYIN (observações e Viterbi), mantendo resultados bit a bit equivalentes e os contratos de
persistência/concorrência. O Marco 2.16 reduziu o pico de memória do pYIN com processamento em
blocos e Viterbi em streaming, revalidando equivalência bit a bit e os contratos existentes; o
Marco 2.17 auditou e aprimorou o fluxo de importação/análise de referências com estados
explícitos, progresso real, cancelamento cooperativo e recuperação pós-reinício. T2.5
continua parcial: o alinhamento é um deslocamento global estimado, ainda sem onsets/DTW. T2.11 e
T2.12 continuam pendentes por decisão de escopo (sem Demucs nesta fase).

### Dependências

- Marco 1 estável.
- Catálogo inicial de músicas com referências analisadas e direitos de uso.
- Definição de tolerâncias e pesos da pontuação.

### Critérios de conclusão

- [x] Biblioteca local permite importar, editar e excluir referências com áudio.
- [ ] Catálogo lista músicas e permite escolher tonalidade.
- [x] Referência toca sincronizada com a captura: a voz do microfone é exibida em tempo real
  sobre a linha do tempo da referência (Marco 2.8).
- [x] Comparação identifica acertos, desafinações e erros de oitava.
- [x] Erro de 12 semitons é classificado como oitava, não como desafinação genérica.
- [x] Relatório mostra acertos e erros no piano roll.
- [x] Pontuação é determinística e documentada.
- [x] Fluxo funciona com referências pré-analisadas, sem Demucs.
- [x] Testes cobrem comparação, pontuação e classificação de erros.

### Riscos

| Risco | Probabilidade | Impacto | Mitigação |
| --- | --- | --- | --- |
| Desalinhamento temporal entre referência e usuário | Alta | Alto | Alinhamento por onsets e janela de tolerância. |
| Latência de reprodução + captura | Alta | Alto | Medir latência do dispositivo; compensar offset. |
| Direitos autorais das músicas | Média | Alto | Usar obras livres ou licenciadas; documentar. |
| Demucs lento/pesado | Alta | Médio | Manter referências pré-analisadas como caminho padrão. |
| Pontuação injusta ou opaca | Média | Médio | Pesos documentados e testes com casos conhecidos. |

---

## Marco 3 — Editor e corretor vocal

**Objetivo:** corrigir e editar a afinação de gravações preservando expressividade.

**Pré-requisitos:** Marco 1 concluído; modelo de notas estável.

### Funcionalidades

- Correção automática e manual de pitch.
- Mudança de tonalidade.
- Intensidade de correção configurável.
- Ajuste de duração.
- Preservação de vibrato.
- Controle de transições.
- Exportação do áudio corrigido.

### Tarefas técnicas

| ID | Tarefa | Depende de |
| --- | --- | --- |
| T3.1 | Definir modelo de edição por nota (pitch alvo, intensidade, duração). | Marco 1 |
| T3.2 | Implementar resíntese/phase vocoder para deslocamento de pitch. | T3.1 |
| T3.3 | Implementar correção automática para escala/tonalidade. | T3.2 |
| T3.4 | Implementar edição manual de notas. | T3.2 |
| T3.5 | Implementar controle de intensidade da correção. | T3.3 |
| T3.6 | Implementar mudança de tonalidade. | T3.3 |
| T3.7 | Implementar preservação de vibrato. | T3.2 |
| T3.8 | Implementar controle de transições entre notas. | T3.2 |
| T3.9 | Implementar ajuste de duração. | T3.2 |
| T3.10 | Implementar exportação do áudio corrigido. | T3.9 |
| T3.11 | Avaliar qualidade com métricas objetivas e escuta crítica. | T3.10 |

### Dependências

- Técnica de manipulação de pitch escolhida e validada (phase vocoder, PSOLA ou modelo neural).
- Formato de projeto/edição definido (mesmo sem banco, pode ser serializado em JSON).

### Critérios de conclusão

- [ ] Correção automática aproxima notas da escala alvo.
- [ ] Edição manual altera apenas a nota selecionada.
- [ ] Intensidade 0% preserva o áudio original de forma perceptualmente equivalente.
- [ ] Vibrato é preservado e mensurável antes/depois.
- [ ] Transições podem ser suavizadas ou mantidas.
- [ ] Exportação preserva taxa de amostragem e canais.
- [ ] Artefatos audíveis são documentados e limitados.
- [ ] Testes comparam entrada/saída em cenários controlados.

### Riscos

| Risco | Probabilidade | Impacto | Mitigação |
| --- | --- | --- | --- |
| Artefatos de resíntese | Alta | Alto | Prototipar algoritmos, medir e limitar faixa de correção. |
| Perda de vibrato | Alta | Alto | Separar contorno lento (nota) de modulação rápida (vibrato). |
| Expectativa de Auto-Tune em tempo real | Média | Médio | Comunicar claramente que a edição é offline por nota. |
| Complexidade de UI de edição | Alta | Médio | Começar por correção automática e um único controle de intensidade. |

---

## Sequenciamento e qualidade

```mermaid
gantt
    title Roadmap macro (ordem, não datas)
    dateFormat  YYYY-MM-DD
    axisFormat  %b
    section Fundação
    Fase 0 - estrutura e documentação :done, f0, 2026-01-01, 14d
    section Marco 1
    Captura e importação               :m1a, after f0, 21d
    Pitch e oitavas                    :m1b, after m1a, 30d
    Segmentação e piano roll           :m1c, after m1b, 21d
    Exportação e medição               :m1d, after m1c, 14d
    section Marco 2
    Catálogo e referência              :m2a, after m1d, 21d
    Comparação e pontuação             :m2b, after m2a, 30d
    section Marco 3
    Edição e correção                  :m3a, after m2b, 45d
```

> O diagrama representa **ordem de dependência**, não compromisso de prazo.

### Definition of Done (todos os marcos)

- Funcionalidade implementada e revisada.
- Testes automatizados cobrindo o comportamento principal.
- Lint, formatação e typecheck aprovados.
- Documentação atualizada (requisitos, arquitetura e limitações).
- Métricas relevantes medidas e registradas.
- Nenhum dado sensível em logs.
- Critérios de conclusão do marco verificados um a um.
