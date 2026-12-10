# 09 — Decisões arquiteturais (ADR)

Formato: contexto, decisão e consequências. Decisões aceitas só devem ser alteradas por
um novo ADR que a substitua explicitamente.

---

## ADR-001 — React + TypeScript no frontend

**Status:** Aceita
**Data:** 2026-11-28

### Contexto

A interface precisa de visualizações interativas (piano roll em Canvas), captura de áudio
e comunicação com uma API. O projeto deve evoluir por anos e ser mantido por mais de uma
pessoa.

### Decisão

Usar **React 19 + TypeScript + Vite**, com CSS puro e Canvas 2D para visualizações.

### Consequências

**Positivas**

- TypeScript torna explícitos contratos de notas, análises e respostas HTTP.
- React tem ecossistema amplo e integração estável com Canvas e Web Audio.
- Vite mantém o ciclo de desenvolvimento rápido e o build simples.
- Sem framework de UI pesado, o custo de dependências permanece baixo.

**Negativas**

- React não impõe arquitetura; a disciplina de pastas precisa ser mantida.
- Canvas exige gerenciamento manual de desenho e acessibilidade.
- TypeScript adiciona uma etapa de compilação.

### Alternativas consideradas

- Vue/Svelte: viáveis, mas com ecossistema menor para o perfil da equipe.
- Next.js: SSR e roteamento não são necessários para um app local-first.
- Bibliotecas de piano roll: poucas, pesadas e pouco flexíveis para o domínio.

---

## ADR-002 — Python + FastAPI no backend

**Status:** Aceita
**Data:** 2026-11-28

### Contexto

O produto depende de análise musical e DSP, áreas em que o ecossistema Python é mais
maduro (Librosa, SciPy, CREPE, Demucs). A API precisa ser tipada, documentada e testável.

### Decisão

Usar **Python 3.12 + FastAPI + Pydantic**, com Uvicorn como servidor ASGI e uv como
gerenciador de dependências.

### Consequências

**Positivas**

- Acesso direto às bibliotecas de áudio e futuros modelos de IA.
- OpenAPI e validação automáticos.
- Testes rápidos com `TestClient` e pytest.
- Python 3.12 tem boa compatibilidade com Librosa/Numba.

**Negativas**

- Processamento pesado exige cuidado com o event loop.
- O deploy precisa de um runtime Python separado do frontend.
- Bibliotecas nativas podem complicar instalações em alguns sistemas.

### Alternativas consideradas

- Node.js: integração com Web Audio, mas ecossistema de DSP/IA inferior.
- Rust: desempenho excelente, porém custo de desenvolvimento e ecossistema de análise
  menores para esta fase.
- Flask: mais simples, mas sem validação/OpenAPI integrados.

---

## ADR-003 — Separar o motor de áudio da interface

**Status:** Aceita
**Data:** 2026-11-28

### Contexto

Detecção de pitch, segmentação e correção vocal são algoritmos complexos, com
parâmetros e testes próprios. Misturá-los com componentes React ou rotas HTTP tornaria o
código difícil de testar e reutilizar.

### Decisão

Manter o motor de áudio em um pacote isolado (`backend/app/audio_engine`) sem dependência
de FastAPI, e uma camada de áudio no frontend (`frontend/src/audio`) sem dependência de
React.

### Consequências

**Positivas**

- Algoritmos testáveis sem servidor ou navegador.
- Possibilidade de reutilizar o motor em CLI, processamento em lote ou desktop.
- Fronteiras claras entre DSP, API e UI.

**Negativas**

- Necessidade de definir contratos de dados entre camadas.
- Pode haver duplicação de utilitários simples entre TypeScript e Python (ex.: conversão
  de nota), aceitável para manter as camadas independentes.

### Alternativas consideradas

- Tudo no frontend: limitaria o uso de Librosa/CREPE.
- Tudo no backend: impediria feedback local e aumentaria a latência.
- Monólito sem fronteiras: mais rápido no início, insustentável a médio prazo.

---

## ADR-004 — Web First, Desktop Ready

**Status:** Aceita
**Data:** 2026-11-28

### Contexto

O produto deve funcionar na web, mas há valor em oferecer uma versão desktop (acesso a
arquivos, microfone, distribuição). O empacotamento desktop não é necessário para
validar o produto.

### Decisão

Desenvolver primeiro como aplicação web, mantendo a interface reutilizável e preparada
para **Tauri** no futuro. Nenhuma funcionalidade desktop será implementada agora.

### Consequências

**Positivas**

- Entrega mais rápida e sem custo de distribuição inicial.
- A mesma interface poderá ser embarcada no desktop.
- Desenvolvimento e testes mais simples.

**Negativas**

- Algumas APIs de navegador precisam de abstração para não virarem dependência oculta.
- O acesso a arquivos e microfone pode exigir adaptações no empacotamento.
- Tauri ainda não foi validado no projeto.

### Alternativas consideradas

- Electron: mais pesado e com maior consumo de memória.
- Desktop primeiro: atrasaria a validação do produto e o feedback de usuários.
- PWA: útil, mas não substitui acesso nativo a arquivos e distribuição desktop.

---

## ADR-005 — Processamento local para áudio ao vivo

**Status:** Aceita
**Data:** 2026-11-28

### Contexto

Enviar amostras de áudio continuamente ao servidor aumentaria latência, custo e exposição
de dados sensíveis. O navegador já oferece captura e processamento de áudio em tempo real.

### Decisão

Manter captura, reprodução e pré-processamento no cliente. O servidor recebe áudio apenas
quando uma análise mais pesada for solicitada, preferencialmente como arquivo fechado.

### Consequências

**Positivas**

- Menor latência e menor consumo de banda.
- Privacidade: a voz não sai do dispositivo sem ação explícita.
- Backend mais simples e escalável.

**Negativas**

- O navegador precisa executar DSP em tempo real.
- Comportamento varia entre navegadores e dispositivos.
- Análises pesadas continuam dependendo do servidor.

### Alternativas consideradas

- Streaming contínuo para o backend: latência e custo altos.
- Processamento totalmente local: limitaria o uso de Librosa/CREPE/Demucs.
- Híbrido sem critério: geraria complexidade e decisões inconsistentes.

---

## ADR-006 — PostgreSQL somente quando a persistência for necessária

**Status:** Substituída por [ADR-012](#adr-012--sqlite-local-para-a-biblioteca-de-referências)
**Data:** 2026-11-28

### Contexto

A fase atual não precisa salvar projetos, usuários ou catálogo. Introduzir banco agora
adicionaria infraestrutura, migrações e complexidade sem benefício imediato.

### Decisão

Adiar a implementação de banco. Quando a persistência for necessária, adotar
**PostgreSQL** com SQLAlchemy e Alembic. Nenhum banco é dependência obrigatória do
protótipo.

### Consequências

**Positivas**

- Ambiente inicial leve e fácil de executar.
- O modelo de dados pode ser validado antes de virar schema.
- Evita decisões prematuras sobre entidades e relacionamentos.

**Negativas**

- Projetos não sobrevivem ao reinício do processo.
- Funcionalidades de catálogo e usuários ficam bloqueadas até a decisão.
- A primeira migração exigirá trabalho de modelagem e testes.

### Alternativas consideradas

- SQLite desde o início: simples, mas pode criar divergências com produção.
- MongoDB: menos adequado a relações e consultas musicais estruturadas.
- PostgreSQL agora: infraestrutura desnecessária para a fase 0.

---

## ADR-007 — pnpm como gerenciador de pacotes

**Status:** Aceita
**Data:** 2026-11-28

### Contexto

O projeto precisa de instalações reproduzíveis, lockfile estável e bom desempenho em
desenvolvimento e CI.

### Decisão

Usar **pnpm**, com a versão fixada no campo `packageManager` do `package.json`.

### Consequências

**Positivas**

- Instalação rápida e uso eficiente de disco.
- Lockfile determinístico.
- Facilita um futuro workspace de monorepo.

**Negativas**

- Exige pnpm instalado no ambiente (ou Corepack).
- Alguns scripts que assumem npm podem precisar de ajuste.

### Alternativas consideradas

- npm: onipresente, porém mais lento e com árvore de dependências maior.
- Yarn: viável, mas sem vantagem clara para este projeto.
- Bun: promissor, mas menos maduro para todas as ferramentas usadas.

---

## ADR-008 — Monorepositório com frontend, backend e desktop

**Status:** Aceita
**Data:** 2026-11-28

### Contexto

Frontend, backend e futuro empacotamento desktop evoluem juntos e compartilham
documentação e contratos. Repositórios separados aumentariam a coordenação em uma equipe
pequena.

### Decisão

Adotar um **monorepositório** com `frontend/`, `backend/`, `desktop/` e `docs/`, sem
workspace formal nesta fase.

### Consequências

**Positivas**

- Uma única revisão para mudanças que atravessam camadas.
- Documentação e contratos versionados juntos.
- Onboarding simplificado.

**Negativas**

- O CI precisará detectar quais partes mudaram.
- Ferramentas com configurações diferentes convivem no mesmo repositório.
- Um workspace formal pode ser necessário se surgirem pacotes compartilhados.

### Alternativas consideradas

- Repositórios separados: mais isolamento, mais overhead de coordenação.
- Monorepo com workspace completo agora: complexidade prematura.

---

## ADR-009 — pYIN como baseline e contratos de domínio próprios

**Status:** Aceita
**Data:** 2026-11-28

### Contexto

O Marco 1 precisa de uma estimativa de F0 confiável o suficiente para validar contratos,
métricas e o futuro pipeline. Ao mesmo tempo, a escolha do algoritmo não deve vazar para
a API nem para a UI, e a avaliação precisa ser possível sem depender de um modelo neural.

### Decisão

1. Usar `librosa.pyin` como **baseline substituível**, encapsulado em
   `audio_engine/pitch.py`.
2. Manter os contratos de análise como dataclasses imutáveis no motor e converter para
   Pydantic apenas na borda HTTP.
3. Preservar frames sem pitch (`voiced=False`, `frequency_hz=None`) em vez de descartá-los
   ou convertê-los em notas.
4. Medir o comportamento real antes de fixar tolerâncias; não afrouxar testes para
   esconder falhas.

### Consequências

**Positivas**

- Trocar o estimador (YIN, CREPE, modelo próprio) não altera os contratos.
- Testes rodam sem servidor, sem banco e sem GPU.
- Métricas são reutilizáveis com qualquer estimador.

**Negativas / riscos**

- O YIN inicia a busca em `sr / fmax`; com `fmax=1000` Hz, notas acima de ~975 Hz
  (987,77 Hz = B5) saem uma oitava abaixo. Cobrir C6 exige `fmax_hz=1200`
  explicitamente, o que também aumenta falsos vozeados em ruído.
- pYIN é mais lento que YIN puro e não foi avaliado em tempo real.
- A confiança do pYIN não é probabilidade calibrada de acerto; em fala real, o flag
  `voiced` marca ~75% dos frames com confiança mediana ~0,01.

### Alternativas consideradas

- CREPE/PyTorch: melhor robustez esperada, mas adiciona modelo, GPU e peso ao backend.
- YIN puro: mais simples, porém sem probabilidade de vozeamento nem suavização por HMM.
- Implementar pitch do zero: custo alto e risco de erros sutis sem ganho nesta fase.

### Próximos passos

- Segmentação de notas e mitigação de oitava (T1.8/T1.9).
- Avaliação em dataset anotado (T1.15) antes de prometer precisão ao usuário.
- Reavaliar CREPE se o baseline não atingir as metas em vozes reais.

---

## ADR-010 — Avaliação de pitch com manifesto, fixtures e fala real

**Status:** Aceita
**Data:** 2026-11-28

### Contexto

O estimador precisa ser validado contra referências conhecidas antes da segmentação, mas:
gravações de voz são dados pessoais; datasets anotados de canto (MIR-1K, PTDB-TUG)
exigem escolha de licença e download pesado; e os números precisam ser reproduzíveis por
qualquer pessoa que clone o repositório.

### Decisão

Criar `backend/evaluation/`, fora do pacote `app`:

1. **Manifesto JSON versionado** com gravações e referências (notas sustentadas,
   vibrato, transições). Áudios ficam em `evaluation/recordings/`, fora do controle de
   versão.
2. **Fixtures sintéticas "voz-like"** (empilhamento harmônico) geradas por script, com
   referências exatas — cobrem E2–C6, vibrato de 50 cents e glissando.
3. **Fala humana real** (LibriSpeech via Librosa, CC BY 4.0) apenas para checagem
   qualitativa: vozeamento, saltos de oitava e confiança, sem métrica de erro.
4. **CLI com saída JSON/Markdown** para consolidar os números.

### Consequências

**Positivas**

- Resultados reproduzíveis sem versionar voz pessoal nem arquivos grandes.
- O mesmo manifesto aceita gravações reais do usuário quando existirem.
- Métricas, limitações e trade-offs ficam documentados com evidência.

**Negativas / riscos**

- Fixtures sintéticas não representam voz humana (formantes, respiração, creak).
- Fala ≠ canto sustentado; não valida precisão de pitch em voz cantada.
- Exige disciplina do usuário para gravar e anotar amostras com referência confiável.

### Alternativas consideradas

- Baixar MIR-1K/PTDB-TUG agora: licença e tamanho ainda não avaliados; adiado para T1.15.
- Versionar gravações pessoais: viola privacidade e infla o repositório.
- Avaliar só no CI com senoides: esconderia os problemas de voz real (confiança, oitava).

---

## ADR-011 — YIN no navegador para o monitor de pitch

**Status:** Experimental até a validação com canto e a medição acústica em dispositivos.
**Data:** 2026-11-28

### Contexto e decisão

No protótipo de planejamento desta máquina, o pYIN levou 68 ms no p95 para
calcular um frame e 98 ms para cinco frames com sobreposição, sem transporte.
O primeiro número já excede o orçamento de 100 ms quando somado aos 46 ms
necessários para completar a janela após seu centro. Processar localmente
também evita enviar áudio contínuo ao servidor (RNF-22).

O monitor captura PCM mono em blocos de aproximadamente 10 ms e executa o YIN
em um Web Worker, com janela de 48 ms e passo de 12 ms. A comunicação devolve
cada buffer ao AudioWorklet após o consumo do resultado. Quatro buffers limitam
o trabalho acumulado. O índice de amostra e a origem vêm do relógio de áudio.
Acima de 32 kHz, um FIR passa-baixas antecede a decimação, que preserva a
referência temporal no centro do filtro. Um salto no índice reinicia o filtro
e o rastreador.

O marcador de silêncio usa RMS na janela central de 12 ms, inicialmente em
−65 dBFS. A periodicidade mínima do YIN é 0,84. O rastreador exige confirmação
de um salto de oitava dentro de 80 cents e concordância de até 60 cents entre
os dois candidatos. Uma mediana de três frames reduz oscilações no gráfico.
Esses valores são provisórios. A periodicidade descreve o candidato do YIN,
enquanto a análise de WAV usa a confiança de vozeamento do pYIN.

### Validação e próximos passos

`pnpm test` cobre sinais de referência, silêncio, ruído, vibrato, glissando,
saltos de oitava, posicionamento de frames, falhas de captura e um histórico
de 30 minutos simulado.

Na captura simulada de 44,1 kHz no Windows, o p95 no Worker foi de **0,8 ms**
no Chrome e **0,9 ms** no Edge. O p95 entre o centro do frame e o callback de
animação foi de **50,2 ms** e **50,9 ms**, respectivamente, pelo relógio do
navegador. Ambos recuperaram a curva após uma pausa de 320 ms na thread
principal, com uma lacuna de 284 ms no gráfico.

Em reprodução no ritmo de captura das amostras de avaliação, o p95 de CPU
ficou entre 0,6 e 0,9 ms. Nos trechos sustentados de E2 a C6 com faixa de
1.200 Hz, houve 100% de cobertura vozeada, erro absoluto mediano de 0,14 cent
e zero erros de oitava. O vibrato sintético de ±50 cents teve percentis
5 e 95 em aproximadamente −45 e +45 cents. O trecho LibriSpeech resultou
em 431 de 1.231 frames vozeados. Como a fala não tem referência de F0, esse
trecho serve como checagem qualitativa.

Para validar a latência física, emitir tons graves,
médios e agudos com início conhecido e filmar ou medir a resposta visual com
um sensor. Registrar p50 e p95 entre cada início e a primeira indicação correta
e estável, separando o tempo de permissão. Validar canto gravado, Firefox,
Safari e um telefone físico antes de promover o monitor.

Reavaliar pYIN incremental no Worker se os testes em canto mostrarem que o
YIN perde cobertura ou estabilidade. Uma API WebSocket com pYIN seria uma
alternativa para diagnóstico local com atualização mais lenta.

---

## ADR-012 — SQLite local para a biblioteca de referências

**Status:** Aceita (substitui a ADR-006)
**Data:** 2026-12-09

### Contexto

O Marco 2.1 precisa persistir músicas de referência, áudio e notas esperadas. A ADR-006
adiava qualquer banco e previa PostgreSQL com SQLAlchemy/Alembic quando a persistência
fosse necessária. Porém o produto continua **local-first**, para um único usuário, sem
autenticação e sem servidor remoto; não há requisito de concorrência multiusuário.

### Decisão

Usar **SQLite** local, por meio do módulo `sqlite3` da biblioteca padrão, sem ORM:

1. Banco em `backend/data/vocal_analyzer.sqlite3` (configurável). Dados locais ficam
   fora do controle de versão.
2. Migrações próprias e versionadas na tabela `schema_migrations`, aplicadas em
   transação no primeiro uso.
3. Separação entre domínio puro (`app/reference`), persistência
   (`app/persistence`) e casos de uso (`app/services`).
4. Áudio fora do banco, em diretório gerenciado com chave gerada pela aplicação.
5. Chaves estrangeiras ativas (`PRAGMA foreign_keys = ON`) e cascata na exclusão.
6. PostgreSQL/SQLAlchemy/Alembic continuam possíveis se surgir multiusuário ou
   processamento remoto, mas não são dependências desta fase.

### Consequências

**Positivas**

- Zero infraestrutura: o app funciona sem servidor de banco, coerente com Web First.
- Transações ACID, integridade referencial e consultas SQL suficientes para o catálogo.
- Testes isolados com `tmp_path`, sem efeitos colaterais no repositório.
- Migrações pequenas e explícitas, sem dependência nova.
- O domínio permanece independente da tecnologia de persistência.

**Negativas / riscos**

- SQLite não é adequado a múltiplos escritores concorrentes ou acesso remoto.
- SQL manual exige disciplina e testes de migração.
- Se houver migração para PostgreSQL, o repositório e as migrações precisarão de
  adaptação; o domínio e a API não devem mudar.
- Arquivos de áudio e banco podem divergir em falhas (órfãos são logados, não
  reconciliados automaticamente).

### Alternativas consideradas

- **Continuar sem persistência:** impediria o treinador e perderia a biblioteca ao
  reiniciar.
- **PostgreSQL + SQLAlchemy + Alembic agora:** infraestrutura e dependências
  desnecessárias para um app local de usuário único.
- **Arquivos JSON/JSONL:** simples, mas sem integridade referencial, transações ou
  consultas por metadados.
- **Banco embutido com ORM (ex.: SQLModel):** adicionaria dependência e acoplamento sem
  ganho proporcional nesta escala.
