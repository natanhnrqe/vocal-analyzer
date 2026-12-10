# 04 — Arquitetura

## 1. Visão geral

O Vocal Analyzer adota o conceito **Web First, Desktop Ready**: a aplicação nasce como
web app e deve poder ser empacotada como desktop (Tauri) sem reescrita da interface.

A arquitetura separa quatro responsabilidades:

1. **Interface (React/TypeScript)** — apresentação, interação e visualização musical.
2. **Camada de áudio do navegador** — captura, reprodução, decodificação e processamento
   em tempo real.
3. **API (FastAPI)** — contratos HTTP, validação, orquestração e análises pesadas.
4. **Motor de áudio (Python)** — DSP e teoria musical, independente de HTTP e de UI.

```mermaid
flowchart LR
    subgraph Cliente["Cliente (navegador ou Tauri)"]
        UI["React + TypeScript"]
        AUDIO["Camada de áudio<br/>Web Audio API + AudioWorklet"]
        UI <--> AUDIO
    end

    subgraph Servidor["Servidor"]
        API["FastAPI"]
        SVC["Serviços de aplicação"]
        ENGINE["Motor de áudio (Python)<br/>Librosa / NumPy / SciPy"]
        API --> SVC --> ENGINE
    end

    UI -- "HTTP/JSON<br/>análises, metadados" --> API
    AUDIO -. "áudio ao vivo:<br/>permanece local" .-> AUDIO
```

## 2. Princípios arquiteturais

| Princípio | Aplicação prática |
| --- | --- |
| Separação de responsabilidades | Componentes React não fazem DSP; rotas não contêm algoritmos. |
| Baixo acoplamento | Frontend conhece apenas contratos HTTP; motor de áudio não importa FastAPI. |
| Alta coesão | Cada pacote do backend tem uma responsabilidade nomeada. |
| Local-first | Captura e pré-processamento no cliente; servidor só recebe o necessário. |
| Evolução incremental | Cada marco entrega uma fatia vertical testável; sem IA ou desktop antes da hora. |
| Contratos explícitos | Schemas Pydantic e tipos TypeScript espelhados. |
| Domínio independente | Modelos de referência não importam FastAPI, Pydantic nem SQLite. |

## 3. Camadas do frontend

```
frontend/src/
├── components/   # Componentes visuais genéricos e reutilizáveis
├── features/     # Fatias verticais por funcionalidade (home, análise, treinador...)
├── audio/        # Web Audio API, AudioWorklet, gravação e reprodução (Marco 1)
├── services/     # Clientes HTTP e integrações externas
├── hooks/        # Estado reutilizável e efeitos colaterais
├── types/        # Contratos e tipos compartilhados
└── utils/        # Funções puras e leitura de ambiente
```

Regras de dependência:

- `features/` pode importar `components/`, `hooks/`, `services/`, `types/` e `utils/`.
- `components/` não importa `features/`.
- `audio/` não importa React.
- `services/` não importa componentes nem hooks.
- Nenhum componente visual implementa algoritmo de pitch.

## 4. Camadas do backend

```
backend/app/
├── api/
│   ├── dependencies.py   # Dependências de rota (settings por instância)
│   ├── router.py         # Agregador de routers
│   └── routes/           # Endpoints por domínio
├── core/                 # Settings, contrato de erros, infraestrutura
├── reference/            # Domínio puro da biblioteca de referências
│   ├── models.py         # ReferenceTrack, ReferenceAudio, notas e enums
│   ├── storage.py        # Áudio em filesystem, chaves seguras
│   └── errors.py         # Erros de domínio
├── persistence/          # SQLite, migrações e repositórios
│   ├── database.py       # Conexão e PRAGMAs
│   ├── migrations.py     # schema versionado (sem Alembic)
│   └── reference_repository.py
├── schemas/              # Modelos Pydantic de request/response
├── services/             # Casos de uso (análise e biblioteca)
├── audio_engine/         # DSP e teoria musical (sem HTTP)
│   ├── audio.py          # Decodificação, formato e probe
│   ├── comparison.py     # Alinhamento, vereditos e pontuação da execução
│   ├── contracts.py      # PitchFrame, NoteEvent, AnalysisResult (dataclasses)
│   ├── metrics.py        # Erros em Hz/cents, vozeamento, erro de oitava
│   ├── midi_export.py    # Notas segmentadas → arquivo MIDI padrão
│   ├── notes.py          # Frequência ↔ MIDI ↔ nome/cents
│   └── pitch.py          # Estimador de F0 com librosa.pyin
└── main.py               # Fábrica da aplicação
```

Regras de dependência:

- `api` → `services` → (`reference`, `persistence`, `audio_engine`).
- `reference` não importa `fastapi`, `api`, `services`, `pydantic` nem SQLite.
- `persistence` depende de `reference` e stdlib; não conhece HTTP.
- `audio_engine` não importa `fastapi`, `api`, `services` nem `pydantic`.
- `schemas` converte dataclasses de domínio em modelos Pydantic via `from_domain`.
- `schemas` não contém lógica de negócio.
- `core` não importa rotas.

O modelo e os detalhes da biblioteca estão em
[16-biblioteca-de-referencias.md](16-biblioteca-de-referencias.md).

### 4.1 Contratos de análise

O motor usa dataclasses imutáveis (`frozen=True, slots=True`) e valida invariantes no
construtor:

| Tipo | Papel |
| --- | --- |
| `PitchFrame` | Estimativa de F0 em uma janela, com confiança e flag de vozeamento. |
| `NoteEvent` | Nota segmentada, com MIDI, nome, oitava e cents derivados da frequência. |
| `AnalysisResult` | Áudio, frames, notas, algoritmo/parâmetros e avisos. |

Um frame sem pitch é representado por `voiced=False` e `frequency_hz=None`. Os schemas
Pydantic (`app/schemas/analysis.py`) repetem as validações na borda e não são usados pelo
motor. A segmentação vive em `app/audio_engine/segmentation.py`, é pura e preenche
`AnalysisResult.notes` sem alterar o contorno original; os parâmetros efetivos são
registrados em `algorithm.parameters` com o prefixo `segmentation_`.

A comparação entre execução e referência vive em `app/audio_engine/comparison.py`, também
pura: `ComparableNote`, `ComparisonConfig`, `NoteAssessment` e `ComparisonResult` são
dataclasses, e os schemas de `app/schemas/comparison.py` só convertem o resultado para
JSON. O alinhamento, os vereditos e os pesos da pontuação estão descritos no documento 16.

## 5. Comunicação frontend ↔ backend

### 5.1 Endereços locais

| Serviço | URL padrão |
| --- | --- |
| Frontend (dev) | `http://localhost:5173` |
| Frontend (preview) | `http://localhost:4173` |
| Backend | `http://localhost:8000` |
| Swagger UI | `http://localhost:8000/docs` |

O frontend lê `VITE_API_BASE_URL` (padrão `http://localhost:8000`). O backend lê
`VA_CORS_ORIGINS` (padrão `http://localhost:5173` e `http://127.0.0.1:5173`).

### 5.2 Organização no frontend

```
src/services/api/
├── client.ts   # fetch + timeout + tradução de erros
├── health.ts   # GET /health
├── midi.ts     # POST /analysis/midi (download binário)
├── pitch.ts    # GET /analysis/pitch/config e POST /analysis/pitch
├── references.ts # CRUD da biblioteca de referências (multipart no upload)
└── index.ts    # superfície pública do módulo
```

Toda chamada passa por `apiRequest` (JSON) ou `apiDownload` (binário), que:

- aplicam a base URL configurada;
- adicionam `Accept` adequado ao tipo da resposta;
- abortam após o timeout do serviço;
- convertem falhas de rede e timeout em `ApiError`;
- respeitam o envelope de erro do backend.
- `apiDownload` também lê o nome sugerido em `Content-Disposition`.

### 5.3 Contrato de erro

```json
{
  "error": {
    "code": "validation_error",
    "message": "campo: motivo"
  }
}
```

Códigos atuais: `http_error`, `validation_error`, `internal_error`,
`reference_not_found`, `reference_notes_not_found`, `invalid_reference`,
`empty_audio`, `invalid_reference_audio`, `audio_too_large`, `audio_too_long`,
`reference_storage_error`, `comparison_no_notes`, `comparison_no_reference_notes_in_range`
e `reference_comparison_failed`. Novos códigos devem ser estáveis e documentados.

### 5.4 Endpoints implementados

| Método | Rota | Descrição |
| --- | --- | --- |
| GET | `/` | Metadados do serviço e links de documentação. |
| GET | `/health` | Estado do serviço, versão, ambiente e timestamp UTC. |
| GET | `/docs` | Swagger UI. |
| GET | `/redoc` | ReDoc. |
| GET | `/openapi.json` | Especificação OpenAPI. |
| GET | `/analysis/pitch/config` | Padrões do pYIN e limites do laboratório. |
| POST | `/analysis/pitch` | Analisa um áudio e devolve frames, notas e parâmetros. |
| POST | `/analysis/midi` | Recebe as notas já analisadas e devolve um arquivo `.mid`. |
| GET | `/references` | Lista as músicas de referência da biblioteca. |
| POST | `/references` | Importa um áudio e cria uma referência (multipart). |
| GET | `/references/{id}` | Detalhe com áudio, metadados e notas esperadas. |
| PATCH | `/references/{id}` | Atualiza os metadados editáveis. |
| GET | `/references/{id}/status` | Consulta o estado de processamento. |
| PUT | `/references/{id}/status` | Atualiza o estado de processamento. |
| GET | `/references/{id}/notes` | Consulta a sequência de notas esperadas. |
| POST | `/references/{id}/notes/midi` | Importa um MIDI e substitui as notas (multipart). |
| POST | `/references/{id}/notes/extract` | Extrai a melodia do áudio armazenado. |
| PATCH | `/references/{id}/notes/{note_id}` | Atualiza uma nota esperada. |
| DELETE | `/references/{id}/notes/{note_id}` | Remove uma nota esperada. |
| POST | `/references/{id}/notes/review` | Marca a sequência como revisada. |
| POST | `/references/{id}/compare` | Compara uma execução com as notas e devolve a pontuação. |
| GET | `/references/{id}/audio` | Reproduz o áudio armazenado (com suporte a range). |
| DELETE | `/references/{id}` | Exclui a referência e o áudio associado. |

### 5.5 Endpoints futuros (não implementados)

Planejados, **ainda inexistentes**:

| Método | Rota (proposta) | Uso |
| --- | --- | --- |
| POST | `/api/analyses` | Enviar áudio e iniciar uma análise persistida. |
| GET | `/api/analyses/{id}` | Consultar status e resultado. |

Esses contratos só devem ser implementados junto com o fluxo assíncrono. A exportação MIDI
atual é síncrona e parte das notas já presentes no frontend; a biblioteca já importa MIDI,
extrai melodia do áudio armazenado, permite revisar as notas e compara uma execução de
forma síncrona e não persistida.

## 6. Fluxo de gravação ao vivo

```mermaid
sequenceDiagram
    autonumber
    actor U as Usuário
    participant UI as React
    participant AU as Camada de áudio
    participant AC as AudioContext / AudioWorklet
    participant API as FastAPI

    U->>UI: Clica em "Gravar" e autoriza o microfone
    UI->>AU: startRecording()
    AU->>AC: getUserMedia({ audio: true })
    AC-->>AU: stream PCM
    AU-->>UI: nível de entrada (feedback visual)
    Note over AU,AC: Pré-análise pode ocorrer localmente
    U->>UI: Clica em "Parar"
    AU-->>UI: Blob de áudio + duração
    UI-->>U: Reprodução local da gravação
    opt Análise detalhada no servidor
        UI->>API: POST /api/analyses (futuro)
        API-->>UI: id + status (futuro)
    end
```

Decisão central: o fluxo de áudio ao vivo **não** envia amostras continuamente ao
servidor. O servidor só recebe um arquivo fechado quando uma análise mais pesada for
solicitada.

O monitor de pitch ao vivo tem um fluxo próprio dentro do navegador
(`AudioWorklet → Worker YIN → tracker → histórico → segmentação → Canvas`). As camadas
de pitch bruto, rastreado, apresentado e de eventos musicais são separadas; o
detalhamento e as métricas temporais estão em
[15-representacao-notas-ao-vivo.md](15-representacao-notas-ao-vivo.md).

## 7. Fluxo de importação de arquivos

```mermaid
sequenceDiagram
    autonumber
    actor U as Usuário
    participant UI as React
    participant AU as Camada de áudio
    participant API as FastAPI
    participant ENG as Motor de áudio

    U->>UI: Seleciona WAV/MP3
    UI->>UI: Valida extensão, tamanho e tipo
    UI->>AU: decodeAudioData()
    AU-->>UI: AudioBuffer
    alt Análise local
        UI->>AU: Estima F0 e segmenta notas
        AU-->>UI: eventos de nota
    else Análise no servidor (futuro)
        UI->>API: Upload do arquivo
        API->>ENG: Pipeline de análise
        ENG-->>API: notas + metadados
        API-->>UI: resultado estruturado
    end
    UI->>UI: Renderiza piano roll em Canvas 2D
    U->>UI: Exporta áudio ou MIDI
```

## 8. Onde cada processamento acontece

| Tarefa | Cliente | Servidor | Observação |
| --- | --- | --- | --- |
| Permissão e captura de microfone | Sim | Não | Exclusivo do dispositivo. |
| Reprodução e navegação no áudio | Sim | Não | Web Audio API. |
| Medidor de nível em tempo real | Sim | Não | AudioWorklet. |
| Detecção de pitch em tempo real | Sim (experimental) | Não | AudioWorklet → Web Worker (YIN) → gráfico Canvas. |
| Análise detalhada de arquivo | — | Sim | pYIN com Librosa/SciPy no Python. |
| Separação de vocais (Demucs) | Não | Sim (futuro) | Pesado; Marco 2. |
| Correção de pitch | Não | Sim (futuro) | Marco 3. |
| Persistência de projetos | — | Futuro | SQLite local para a biblioteca de referências; PostgreSQL apenas se houver multiusuário. |

## 9. Empacotamento desktop (futuro)

```mermaid
flowchart TB
    TAURI["Tauri (Rust)"] --> WEBVIEW["WebView do sistema"]
    WEBVIEW --> REACT["Frontend React reutilizado"]
    TAURI --> FS["Acesso a arquivos locais"]
    TAURI --> MIC["Captura de microfone"]
    REACT --> API["Backend local ou remoto"]
```

Diretrizes para não inviabilizar o desktop:

- não depender de `window.location` para localizar recursos;
- isolar acesso a arquivos e microfone atrás de módulos;
- não usar APIs exclusivas de navegador na camada de domínio;
- manter a API acessível por HTTP local, permitindo embarcar o backend no futuro.

O diretório `desktop/` contém apenas a documentação dessa etapa futura.

## 10. Configuração e ambientes

### Backend

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `VA_APP_NAME` | `Vocal Analyzer API` | Nome do serviço. |
| `VA_APP_VERSION` | `0.1.0` | Versão reportada. |
| `VA_ENVIRONMENT` | `development` | Ambiente. |
| `VA_CORS_ORIGINS` | `["http://localhost:5173","http://127.0.0.1:5173"]` | Origens permitidas (JSON). |
| `VA_DATABASE_PATH` | `data/vocal_analyzer.sqlite3` | Banco SQLite da biblioteca. |
| `VA_REFERENCE_AUDIO_DIR` | `data/reference_audio` | Diretório gerenciado dos áudios. |
| `VA_REFERENCE_MAX_AUDIO_BYTES` | `67108864` | Tamanho máximo do upload. |
| `VA_REFERENCE_MAX_DURATION_SECONDS` | `600` | Duração máxima do áudio. |
| `VA_REFERENCE_COMPARISON_MAX_DURATION_SECONDS` | `120` | Duração máxima da execução comparada. |

As configurações são carregadas por `pydantic-settings` e armazenadas em
`app.state.settings`, garantindo isolamento entre instâncias e testes.

### Frontend

| Variável | Padrão | Efeito |
| --- | --- | --- |
| `VITE_API_BASE_URL` | `http://localhost:8000` | Base de todas as chamadas HTTP. |

## 11. Tratamento de erros

- Erros esperados usam `AppError` com `code`, `message` e `status_code`.
- Erros de validação são resumidos em uma mensagem legível.
- Erros HTTP (404, 405) mantêm o mesmo envelope.
- Exceções inesperadas são registradas em log e retornam `internal_error` sem stack trace.
- No frontend, `ApiError` distingue `timeout`, `network_error` e erros HTTP.

## 12. Estrutura do repositório

```
vocal-analyzer/
├── frontend/            # React + TypeScript + Vite
├── backend/             # FastAPI + motor de áudio em Python
│   ├── app/             # API, motor de áudio e schemas
│   └── evaluation/      # Avaliação de pitch (CLI, manifesto, fixtures)
├── desktop/             # Documentação do empacotamento futuro (Tauri)
├── docs/                # Documentação técnica
├── .editorconfig
├── .gitignore
└── README.md
```

`backend/evaluation` é uma ferramenta de linha de comando, fora do pacote `app`: não
entra na API e os áudios que avalia ficam fora do controle de versão.

## 13. O que ainda não existe

- Usuários e autenticação (a biblioteca é local e sem contas).
- Fluxo assíncrono de análise e armazenamento temporário de uploads de análise.
- Avaliação em dataset anotado de canto (o ambiente atual usa fixtures e fala real).
- Comparação, alinhamento e pontuação da execução do usuário.
- Correção vocal e separação de fontes.
- Empacotamento desktop.
